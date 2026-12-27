/**
 * Live printer command and pressure-advance HTTP endpoints.
 *
 * Validates input and access before dispatch, then records successful mutations
 * in the request audit log. The parent router registers this pair before active
 * print objects and printer media endpoints.
 */
import type { Router } from 'express'
import { z } from 'zod'
import {
  amsBackupObstaclesResponseSchema,
  extractErrorMessage,
  getAmsBackupEditAvailability,
  hasBambuRfidTag,
  hasDirectFeedRack,
  printerCommandSchema,
  printerPressureAdvanceProfilesResponseSchema,
  PRINTERS_MANAGE_AMS_SCOPE,
  text,
  type PrinterCommand,
  type PrinterStatus
} from '@printstream/shared'
import { saveSlotMaterial } from '../lib/slot-materials.js'
import { validateSlotMaterialCommand } from '../lib/slot-material-command.js'
import { slotFilamentResolvers } from '../lib/slot-filament-registry.js'
import { annotateRequestAuditLog } from '../lib/audit-logs.js'
import { prisma } from '../lib/prisma.js'
import { parseStoredPrinterNozzleDiameters, toPrinterDto } from '../lib/printer-record.js'
import { printerManager } from '../lib/printer-manager.js'
import { reconnectPrinter } from '../lib/printer-reconnect.js'
import { resolveRelevantPrintJobId } from '../lib/print-job-recorder.js'
import { badRequest, conflict, notFound } from '../lib/http-error.js'
import { assertAnyRequestPermission, requireRequestPermission } from '../lib/authorization.js'
import { printDispatcher } from '../lib/print-dispatcher.js'
import { printGuards } from '../lib/print-guards.js'
import { isRackCommand, pendingRackCommandRefusal, rackCommandLatch } from '../lib/rack-command-gate.js'
import { calibrationOption } from '../lib/printer-calibration.js'
import { commandToMqttPayloads, resolvePressureAdvanceCommandContext } from '../lib/printer-command-payloads.js'
import { observePrinterSettingConfirmation } from '../lib/printer-setting-confirmation.js'
import { startCalibrationJob } from '../lib/calibration-jobs.js'
import { requireRouteParam } from '../lib/request-helpers.js'
import { describePrinterCommandAudit, describePrinterCommandAuditMetadata, getPrinterCommandPermissions } from '../lib/printer-command-audit.js'
import { requireLiveControlConnection, validateCalibrationCommand, validatePrinterControlCommand } from '../lib/printer-command-policy.js'
import { invalidRequest } from '../lib/validation-error.js'

const pressureAdvanceProfilesQuerySchema = z.object({
  amsId: z.coerce.number().int().min(0),
  slotId: z.coerce.number().int().min(0).max(15),
  filamentId: z.string().max(32).default('')
})

/** The spool the backup goes behind; left out to ask which spools may head a chain. */
const amsBackupObstaclesQuerySchema = z.object({
  amsId: z.coerce.number().int().min(0).max(255).optional(),
  slotId: z.coerce.number().int().min(0).max(15).optional()
})

/**
 * Last look before a command that moves or feeds a nozzle rack goes out: it is judged again on the
 * newest report, and refused while a print is on its way to the printer or the last rack command is
 * unanswered. Returns whether the rack is now held for this command.
 *
 * Every other command passes untouched, Stop above all. The H2C's rack is kept clear of a print start
 * but not held between commands, since its reports have never been compared with a real printer.
 */
function claimRackForCommand(
  printer: { id: string; model: string },
  status: PrinterStatus | undefined,
  command: PrinterCommand
): boolean {
  if (!isRackCommand(command, status)) return false
  validatePrinterControlCommand(printer.model, status, command)
  if (printDispatcher.hasActiveDispatchForPrinter(printer.id)) throw conflict(text('error.printer-commands.print-being-sent'))
  if (!hasDirectFeedRack(status)) return false

  const pending = pendingRackCommandRefusal(printer.id)
  if (pending) throw conflict(pending)
  rackCommandLatch.hold(printer.id)
  return true
}

/** Commands whose refusal is told: the printer's own reply is the only sign that nothing will happen. */
const REFUSAL_IS_TOLD: readonly PrinterCommand['type'][] = [
  'loadAmsFilament', 'unloadAmsFilament', 'loadExternalSpool', 'unloadExternalSpool', 'changeAmsSpools',
  'stopAmsFilamentChange', 'retryAmsFilamentChange'
]

/** Send a command's messages, and for a spool change also hear whether the printer turned it down. */
async function publishPayloads(printerId: string, command: PrinterCommand, payloads: Array<Record<string, unknown>>): Promise<'undelivered' | 'refused' | 'accepted'> {
  const [only] = payloads
  const print = only?.print as ({ command: string } & Record<string, unknown>) | undefined
  if (REFUSAL_IS_TOLD.includes(command.type) && payloads.length === 1 && print) {
    return await printerManager.publishCommandHearingRefusal(printerId, print)
  }

  let anySent = false
  for (const payload of payloads) {
    if (printerManager.publishCommand(printerId, payload)) anySent = true
  }
  return anySent ? 'accepted' : 'undelivered'
}

/** Register command routes at their original printer-router position. */
export function registerPrinterCommandRoutes(router: Router): void {
  router.post('/:id/command', async (request, response) => {
    const parsed = printerCommandSchema.safeParse(request.body)
    if (!parsed.success) {
      throw invalidRequest(parsed.error)
    }
    assertAnyRequestPermission(request, getPrinterCommandPermissions(parsed.data))
    const printerId = requireRouteParam(request.params.id, 'Printer id')
    const existing = await prisma.printer.findUnique({ where: { id: printerId } })
    if (!existing) throw notFound(text('error.printers.not-found'))
    const status = printerManager.getStatus(existing.id)
    const relatedJobId = await resolveRelevantPrintJobId(existing.id)

    if (parsed.data.type === 'calibrate') {
      validateCalibrationCommand(existing.model, parsed.data)
    }

    if (parsed.data.type === 'setAmsSlot' && parsed.data.materialIdentity) {
      const command = parsed.data
      const slot = status?.ams.find((unit) => unit.unitId === command.amsId)?.slots.find((tray) => tray.slot === command.slotId)
      if (!slot) throw badRequest(text('error.printers.ams-slot-gone'))
      if (hasBambuRfidTag(slot.trayUuid)) throw badRequest(text('error.printers.rfid-read-only'))
    }

    await validateSlotMaterialCommand(existing.workspaceId, existing.id, parsed.data)
    validatePrinterControlCommand(existing.model, status, parsed.data)

    if (parsed.data.type === 'calibrate') {
      const option = calibrationOption(parsed.data)
      if (option === 0) throw badRequest(text('error.printers.calibration-option-required'))
      const blocked = printGuards.evaluate({ printerId: existing.id, source: 'calibration' })
      if (blocked) throw conflict(blocked.reason ?? text('error.printers.calibration-blocked-by-plugin'))
      const calibrationJobId = await startCalibrationJob({ printerId: existing.id, printerName: existing.name, option })
      if (!calibrationJobId) {
        throw badRequest(text('error.printers.command-not-delivered'))
      }
      annotateRequestAuditLog(request, {
        action: 'start-calibration',
        resource: 'print job',
        summary: `Started calibration on ${existing.name}.`,
        metadata: {
          printerId: existing.id,
          printerName: existing.name,
          calibrationOption: option,
          jobId: calibrationJobId
        }
      })
      response.status(202).end()
      return
    }

    // From here to the publish nothing waits, so a rack command is judged on the latest report.
    const currentStatus = printerManager.getStatus(existing.id)
    const holdsRack = claimRackForCommand(existing, currentStatus, parsed.data)
    const payloads = commandToMqttPayloads(existing.model, parsed.data, currentStatus, parseStoredPrinterNozzleDiameters(existing.currentNozzleDiameters))
    const settingConfirmation = observePrinterSettingConfirmation(existing.id, parsed.data)
    if (payloads.length > 0) {
      const outcome = await publishPayloads(existing.id, parsed.data, payloads)
      const anySent = outcome !== 'undelivered'
      if (outcome === 'refused') {
        if (holdsRack) rackCommandLatch.release(existing.id)
        throw conflict(text('error.printers.spool-change-refused'))
      }
      if (!anySent) {
        if (holdsRack) rackCommandLatch.release(existing.id)
        settingConfirmation?.cancel()
        if (parsed.data.type === 'refresh') {
          await reconnectPrinter(toPrinterDto(existing))
          response.status(202).end()
          return
        }
        throw badRequest(text('error.printers.command-not-delivered'))
      }
    }
    if (settingConfirmation && !await settingConfirmation.promise) {
      console.warn(`[printer-setting] ${existing.name} did not confirm ${parsed.data.type}`)
      throw conflict(text('error.printers.setting-not-confirmed'))
    }
    const slotCommand = parsed.data
    if ((slotCommand.type === 'setAmsSlot' || slotCommand.type === 'setExternalSpool') && slotCommand.materialIdentity) {
      await slotFilamentResolvers.release({ workspaceId: existing.workspaceId, printerId: existing.id,
        amsId: slotCommand.amsId, slotId: slotCommand.type === 'setAmsSlot' ? slotCommand.slotId : null })
    }
    await saveSlotMaterial(existing.workspaceId, existing.id, slotCommand)
    if (['setAmsSlot', 'setExternalSpool', 'resetAmsSlot', 'resetExternalSpool', 'rescanAmsSlot'].includes(slotCommand.type)) {
      printerManager.refreshSlotMaterials(existing.id)
    }
    const commandAudit = describePrinterCommandAudit(parsed.data)
    if (commandAudit) {
      annotateRequestAuditLog(request, {
        action: commandAudit.action,
        resource: commandAudit.resource,
        summary: `${commandAudit.summary} on ${existing.name}.`,
        metadata: {
          printerId: existing.id,
          printerName: existing.name,
          jobId: relatedJobId,
          commandType: parsed.data.type,
          ...((parsed.data.type === 'setAmsSlot' || parsed.data.type === 'setExternalSpool')
            ? { manualMaterial: parsed.data.materialIdentity ?? null } : {}),
          ...describePrinterCommandAuditMetadata(parsed.data)
        }
      })
    }
    response.status(202).end()
  })

  router.get('/:id/pressure-advance-profiles', requireRequestPermission(PRINTERS_MANAGE_AMS_SCOPE), async (request, response) => {
    const parsed = pressureAdvanceProfilesQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      throw invalidRequest(parsed.error)
    }

    const printerId = requireRouteParam(request.params.id, 'Printer id')
    const existing = await prisma.printer.findUnique({ where: { id: printerId } })
    if (!existing) throw notFound(text('error.printers.not-found'))

    const status = printerManager.getStatus(existing.id)
    requireLiveControlConnection(status, text('error.printer-commands.needs-connection.pressure-advance-profiles'))
    const context = resolvePressureAdvanceCommandContext(status, parsed.data.amsId, parsed.data.slotId, {
      savedNozzleDiameters: parseStoredPrinterNozzleDiameters(existing.currentNozzleDiameters)
    })

    try {
      const profiles = await printerManager.requestPressureAdvanceProfiles(existing.id, {
        filamentId: parsed.data.filamentId,
        extruderId: context.extruderId,
        nozzleDiameter: context.nozzleDiameter,
        nozzleFlow: context.nozzleFlow,
        hotendPosition: context.hotendPosition,
        hotendMounted: context.hotendMounted
      })
      response.json(printerPressureAdvanceProfilesResponseSchema.parse({ profiles }))
    } catch (error) {
      throw badRequest(extractErrorMessage(error, '') || text('error.printer-commands.could-not-load-pa-profiles'))
    }
  })

  // What the printer has against each spool as a backup. A printer that does not answer is not an error:
  // the dialog then offers what it can judge itself.
  router.get('/:id/ams-backup-obstacles', requireRequestPermission(PRINTERS_MANAGE_AMS_SCOPE), async (request, response) => {
    const parsed = amsBackupObstaclesQuerySchema.safeParse(request.query)
    if (!parsed.success) throw invalidRequest(parsed.error)

    const printerId = requireRouteParam(request.params.id, 'Printer id')
    const existing = await prisma.printer.findUnique({ where: { id: printerId } })
    if (!existing) throw notFound(text('error.printers.not-found'))

    const { amsId, slotId } = parsed.data
    const main = amsId !== undefined && slotId !== undefined ? { amsId, slotId } : null
    const mayAsk = getAmsBackupEditAvailability(printerManager.getStatus(existing.id)).allowed
    const obstacles = mayAsk ? await printerManager.requestAmsBackupObstacles(existing.id, main) : null
    response.json(amsBackupObstaclesResponseSchema.parse({ obstacles }))
  })

}

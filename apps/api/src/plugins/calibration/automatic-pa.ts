/**
 * Standalone X1 calibration lifecycle. Preparation is inert; the existing Print
 * action checks the plate guard and starts the physical routine. Results enter
 * the ordinary PS save dialog, never printer profile history.
 *
 * Firmware exposes only its latest result, without a run id. Consequently a live
 * observer must see this start progress through an active stage and finish before
 * reading it. Restarted/interrupted observers fail closed instead of adopting an
 * old measurement. Assumes one API node, like the printer manager; revisit with
 * multi-node printer ownership.
 */
import {
  LocalizedError,
  isAutomaticPressureAdvance,
  isKnownIdleStage,
  supportsAutomaticPressureAdvance,
  printerModelSchema,
  type CreateCalibrationRun,
  type LocalizedText,
  type PrinterStatus,
  renderText,
  text
} from '@printstream/shared'
import { Prisma, type CalibrationRun } from '@prisma/client'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { HttpError, badRequest, conflict, notFound } from '../../lib/http-error.js'
import { printGuards } from '../../lib/print-guards.js'
import { assertAutomaticPrintCompatibility } from '../../lib/print-filament-compatibility.js'
import { resolveSlicingPresetFiles } from '../../lib/slicing-presets.js'
import { slicerClient } from '../../lib/slicer-client.js'
import { observeAutomaticPa } from './automatic-pa-monitor.js'
import type { CalibrationRunManagerDeps } from './run-manager.js'
import { createRun, getRun, updateRun } from './store.js'
import { toCalibrationRunParameters } from './dto.js'
import { automaticPaSetup, automaticPaStartFields, type AutomaticPaSetup } from './automatic-pa-protocol.js'
import { automaticPaFilamentMatches, automaticPaFilamentSnapshot, automaticPaMaterialTypesMatch } from './automatic-pa-identity.js'

export interface AutomaticPaTransport {
  getStatus(printerId: string): PrinterStatus | undefined
  requestAutomaticCalibration(printerId: string, command: 'extrusion_cali' | 'extrusion_cali_get_result', fields: Record<string, unknown>): Promise<Record<string, unknown>>
}

/** Owns background work for one plugin registration; shutdown removes every polling timer. */
export class AutomaticPaRuns {
  private readonly active = new Set<string>()
  private readonly shutdown = new AbortController()

  constructor(
    private readonly db: AnyPrismaClient,
    private readonly deps: CalibrationRunManagerDeps,
    private readonly transport: AutomaticPaTransport,
    private readonly warn: (message: string, detail: string) => void
  ) {}

  /** A restart loses observation provenance. Preserve the run, but refuse its latest firmware result. */
  async recover(): Promise<void> {
    const rows = await this.db.calibrationRun.findMany({ where: { status: 'printing', kind: 'pressureAdvance' } })
    for (const row of rows) {
      if (!isAutomaticPressureAdvance(toCalibrationRunParameters(row))) continue
      await this.fail(row, text('error.calibration.automatic-monitoring-interrupted'))
    }
  }

  /** Stop monitoring only; shutting down PS must never silently send a printer stop command. */
  close(): void {
    this.shutdown.abort()
  }

  /** Reserve the printer against another PS dispatch while its measurement is in flight. */
  isActive(printerId: string): boolean {
    return this.active.has(printerId)
  }

  /** Prepare a server-owned recipe and identity snapshot without starting the printer. */
  async prepare(db: AnyPrismaClient, workspaceId: string, input: CreateCalibrationRun): Promise<CalibrationRun> {
    const printer = await this.deps.resolvePrinter(db, workspaceId, input.printerId)
    if (!supportsAutomaticPressureAdvance(printer.model)) throw badRequest(text('error.calibration.automatic-micro-lidar-calibration-requires'))
    if (input.parameters.kind !== 'pressureAdvance') throw badRequest(text('error.calibration.automatic-calibration-only-measures'))
    const status = this.requireReady(printer.id)
    const slot = status.ams.find((unit) => unit.unitId === input.amsId)?.slots.find((tray) => tray.slot === input.slotId)
    if (!slot?.filamentType) throw badRequest(text('error.calibration.select-loaded-ams-slot'))
    if (!input.filamentProfileId) throw badRequest(text('error.calibration.select-filament-preset-calibrate'))
    const [profile] = await resolveSlicingPresetFiles(workspaceId, [{ id: input.filamentProfileId, kind: 'filament' }])
    if (!profile) throw notFound(text('error.calibration.filament-preset-not-found'))
    const config = await slicerClient.resolveFilamentConfig(null, profile)
    if (!config) throw badRequest(text('error.calibration.filament-preset-could-not'))
    const presetType = Array.isArray(config.filament_type) ? config.filament_type[0] : config.filament_type
    if (!automaticPaMaterialTypesMatch(presetType, slot.filamentType)) {
      throw badRequest(text('error.calibration.selected-preset-must-match'))
    }
    const trayIndex = this.deps.resolveTrayIndex?.(printer.id, input.amsId, input.slotId)
    if (trayIndex == null) throw badRequest(text('error.calibration.selected-ams-slot-unavailable'))
    const setup = automaticPaSetup(config, input.plateType ?? printer.currentPlateType, trayIndex)
    setup.trayUuid = slot.trayUuid
    setup.trayInfoIdx = slot.trayInfoIdx
    setup.filamentType = slot.filamentType
    const observed = await this.deps.resolveSlotFilament(db, workspaceId, printer.id, input.amsId, input.slotId)
    setup.observedFilament = automaticPaFilamentSnapshot(slot, observed)
    return createRun(db, workspaceId, {
      kind: 'pressureAdvance', status: 'readyToPrint', printerId: printer.id,
      printerModel: printer.model, nozzleDiameter: printer.nozzleDiameter,
      amsId: input.amsId, slotId: input.slotId,
      spoolId: input.spoolId ?? observed.spoolId,
      brand: input.brand ?? observed.brand,
      filamentType: input.filamentType ?? observed.filamentType,
      materialSubtype: input.materialSubtype ?? observed.materialSubtype,
      colorName: input.colorName ?? observed.colorName,
      parameters: {
        kind: 'pressureAdvance', method: 'automatic', pressureAdvanceMode: 'native',
        startK: 0, endK: 0.1, step: 0.002, automaticSetup: setup
      }
    })
  }

  /** Claim this run before dispatch; repeated clicks cannot start a second physical calibration. */
  async start(db: AnyPrismaClient, workspaceId: string, run: CalibrationRun): Promise<void> {
    const parameters = toCalibrationRunParameters(run)
    if (parameters.kind !== 'pressureAdvance' || !parameters.automaticSetup || !run.printerId || run.amsId == null || run.slotId == null) {
      throw badRequest(text('error.calibration.automatic-calibration-missing-prepared'))
    }
    const key = run.printerId
    if (this.active.has(key)) throw conflict(text('error.calibration.printer-already-automatic-calibration'))
    const guard = printGuards.evaluate({ printerId: key, source: 'calibration' })
    if (guard) throw conflict(guard.reason ?? text('error.calibration.blocked'))
    this.active.add(key)
    try {
      const printer = await this.deps.resolvePrinter(db, workspaceId, key)
      if (printer.model !== run.printerModel || printer.nozzleDiameter !== run.nozzleDiameter) {
        throw conflict(text('error.calibration.printer-nozzle-changed-prepare'))
      }
      const status = this.requireReady(key)
      const slot = status.ams.find((unit) => unit.unitId === run.amsId)?.slots.find((tray) => tray.slot === run.slotId)
      const setup = parameters.automaticSetup
      if (!slot?.filamentType || slot.filamentType !== setup.filamentType
        || slot.trayUuid !== setup.trayUuid || slot.trayInfoIdx !== setup.trayInfoIdx) {
        throw conflict(text('error.calibration.loaded-filament-changed-prepare'))
      }
      const observed = await this.deps.resolveSlotFilament(db, workspaceId, key, run.amsId, run.slotId)
      if (!automaticPaFilamentMatches(setup.observedFilament, automaticPaFilamentSnapshot(slot, observed))) {
        throw conflict(text('error.calibration.loaded-filament-changed-prepare'))
      }
      await assertAutomaticPrintCompatibility({
        workspaceId, printerId: key, index: null, plate: 1,
        printerModel: printerModelSchema.parse(printer.model), printerStatus: status,
        useAms: true, amsMapping: [parameters.automaticSetup.trayIndex]
      })
      const claimed = await db.calibrationRun.updateMany({
        where: { id: run.id, workspaceId, status: 'readyToPrint' }, data: { status: 'printing', errorMessage: null, errorText: Prisma.DbNull }
      })
      if (claimed.count !== 1) throw conflict(text('error.calibration.calibration-no-longer-ready'))
      let reply: Record<string, unknown>
      try {
        reply = await this.transport.requestAutomaticCalibration(key, 'extrusion_cali',
          automaticPaStartFields(parameters.automaticSetup, run.nozzleDiameter, run.amsId, run.slotId))
      } catch (error) {
        await this.fail(run, this.reasonFor(error, text('error.calibration.automatic-start-failed')))
        throw error
      }

      // A refusal is recorded on the run in the reader's language; the request itself still fails
      // as an unexpected error, as it did before the run kept catalog text.
      if (reply.result !== 'success') {
        const refused = text('error.calibration.automatic-not-accepted')
        await this.fail(run, refused)
        throw new Error(renderText('en-US', refused))
      }

      // The row and recipe are now durable; the request can return while the printer measures.
      void this.monitor(run, parameters.automaticSetup).catch((error) => {
        this.warn('Could not persist automatic calibration outcome', error instanceof Error ? error.message : String(error))
      }).finally(() => this.active.delete(key))
    } catch (error) {
      this.active.delete(key)
      throw error
    }
  }

  /** The printer's status, or a refusal while it is offline or busy. A cancelled last print is no obstacle, as in BambuStudio. */
  private requireReady(printerId: string): PrinterStatus {
    const status = this.transport.getStatus(printerId)
    if (!status?.online || !isKnownIdleStage(status.stage)) throw conflict(text('error.calibration.printer-must-online-idle'))
    return status
  }

  /** Poll only after a freshly observed print, and give firmware a bounded interval to publish its result. */
  private async monitor(run: CalibrationRun, setup: AutomaticPaSetup): Promise<void> {
    try {
      const result = await observeAutomaticPa(setup, run.nozzleDiameter, {
        status: () => this.transport.getStatus(run.printerId!),
        result: () => this.transport.requestAutomaticCalibration(run.printerId!, 'extrusion_cali_get_result', { nozzle_diameter: run.nozzleDiameter }),
        signal: this.shutdown.signal
      })
      const current = await getRun(this.db, run.workspaceId, run.id)
      if (!current || current.status !== 'printing') return
      const parameters = toCalibrationRunParameters(current)
      if (parameters.kind !== 'pressureAdvance') return
      await updateRun(this.db, run.workspaceId, run.id, {
        status: 'awaitingResult', resultValue: result.k,
        parameters: { ...parameters, automaticNCoefficient: result.n }
      })
    } catch (error) {
      // Shutting PrintStream down ends observation, which is the same loss of provenance as a restart.
      const reason = this.shutdown.signal.aborted
        ? text('error.calibration.automatic-monitoring-interrupted')
        : this.reasonFor(error, text('error.calibration.automatic-failed'))
      await this.fail(run, reason)
    }
  }

  /**
   * The reason to record for a caught error: the catalog text of an HttpError or a LocalizedError
   * (such as the monitor's `AutomaticPaMonitorError`) when it has one, otherwise the error's own
   * message (English, from code that does not produce catalog text yet), and `fallback` for a
   * thrown value that is not an Error.
   */
  private reasonFor(error: unknown, fallback: LocalizedText): LocalizedText | string {
    if (error instanceof HttpError && error.text) return error.text
    if (error instanceof LocalizedError && error.text) return error.text
    if (error instanceof Error) return error.message
    return fallback
  }

  /**
   * Marks a run failed. Catalog text is stored as `errorText` beside its English rendering in
   * `errorMessage`, so the web shows it in the reader's language and older clients keep English; a
   * plain string has no translation and is stored as `errorMessage` alone.
   */
  private async fail(run: CalibrationRun, reason: LocalizedText | string): Promise<void> {
    const errorText = typeof reason === 'string' ? null : reason
    const errorMessage = typeof reason === 'string' ? reason : renderText('en-US', reason)
    this.warn('Automatic calibration failed', `${run.id}: ${errorMessage}`)
    await updateRun(this.db, run.workspaceId, run.id, { status: 'failed', errorMessage, errorText })
  }
}

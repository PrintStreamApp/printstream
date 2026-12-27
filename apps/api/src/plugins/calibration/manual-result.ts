/** Saves calibration values independently of run history, without issuing printer commands. */
import type { ManualCalibrationResult, PrinterNozzleFlow } from '@printstream/shared'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { badRequest } from '../../lib/http-error.js'
import { saveResult } from './store.js'
import { validateCalibrationPrinterTarget } from './printer-target.js'
import { text } from '@printstream/shared'

/**
 * An edit of a saved value, keeping the flow type it is for when the client did not state one. A
 * client that only changes the number must not turn a High Flow value into one for any nozzle.
 */
export function keepSavedNozzleFlow(input: ManualCalibrationResult, saved: PrinterNozzleFlow | null | undefined): ManualCalibrationResult {
  return input.nozzleFlow === undefined ? { ...input, nozzleFlow: saved ?? null } : input
}

/** Validate targets before saving. An optional source run is provenance only and is never modified. */
export async function saveManualResult(db: AnyPrismaClient, workspaceId: string, input: ManualCalibrationResult, runId: string | null = null) {
  const { target } = input
  const printerTarget = await validateCalibrationPrinterTarget(db, workspaceId, target.printerTarget, input.printerModel)
  const identity = {
    brand: target.match?.brand ? target.identity?.brand?.trim() || null : null,
    filamentType: target.match?.filamentType ? target.identity?.filamentType?.trim() || null : null,
    materialSubtype: target.match?.materialSubtype ? target.identity?.materialSubtype?.trim() || null : null,
    colorName: target.match?.colorName ? target.identity?.colorName?.trim() || null : null
  }
  const spoolIds = [...new Set(target.spoolIds ?? [])]
  if (target.scope === 'identity' && (Object.keys(identity) as Array<keyof typeof identity>)
    .some((field) => target.match?.[field] && !identity[field])) {
    throw badRequest(text('error.calibration.enter-value-every-checked'))
  }
  if (target.scope === 'spool' && spoolIds.length === 0) throw badRequest(text('error.calibration.choose-at-least-one'))
  if (target.scope === 'identity' && Object.values(identity).every((value) => value == null)) {
    throw badRequest(text('error.calibration.enter-select-at-least'))
  }
  const results = []
  for (const spoolId of target.scope === 'spool' ? spoolIds : [null]) {
    results.push(await saveResult(db, workspaceId, {
      ...input.calibration,
      printerModel: input.printerModel,
      printerTarget,
      nozzleDiameter: input.nozzleDiameter,
      nozzleFlow: input.nozzleFlow ?? null,
      scope: target.scope,
      spoolId,
      runId,
      ...identity
    }))
  }
  return results
}

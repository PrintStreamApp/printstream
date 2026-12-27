/**
 * Stamps a slice request with the hotends its target printer has installed.
 *
 * Read from LIVE printer status rather than taken from the browser, like the Filament Track Switch
 * fact in `slicing-jobs.ts`. It is stamped when the slice is queued, so the slice cache keys on it,
 * and read again when the job starts, because a hotend can be swapped while the job waits. It rides
 * the request, so the slicer service receives it without further wiring. An offline printer, a
 * printer without a rack, a rack that is not at rest and one the report leaves in doubt all read as
 * "not known" (`printerNozzleInventory`), and the slice runs on the engine's own assumptions.
 */
import { printerNozzleInventory, type CreateSlicingJob, type PrinterStatus } from '@printstream/shared'

type StatusReader = (printerId: string) => PrinterStatus | null | undefined

/** Return the request with its target's nozzle inventory replaced by what the printer reports now. */
export function withLiveNozzleInventory(request: CreateSlicingJob, readStatus: StatusReader): CreateSlicingJob {
  if (request.target.mode !== 'realPrinter') return request

  const { nozzleInventory: _fromClient, ...target } = request.target
  // A calibration is sliced for one nozzle, so the engine is not shown any other to pick.
  if (target.pinnedNozzle) return { ...request, target }
  const inventory = printerNozzleInventory(readStatus(target.printerId))
  return { ...request, target: inventory ? { ...target, nozzleInventory: inventory } : target }
}

/**
 * Drop a nozzle to slice for from a client's request. Only the server pins one, for a calibration it
 * has matched to the printer; an ordinary slice leaves the nozzle to the project and the engine.
 */
export function withoutClientPinnedNozzle(request: CreateSlicingJob): CreateSlicingJob {
  if (request.target.mode !== 'realPrinter' || !request.target.pinnedNozzle) return request
  const { pinnedNozzle: _fromClient, ...target } = request.target
  return { ...request, target }
}

/** Whether two requests carry the same installed hotends for their target, none included. */
export function sameNozzleInventory(left: CreateSlicingJob, right: CreateSlicingJob): boolean {
  const inventory = (request: CreateSlicingJob) => (request.target.mode === 'realPrinter' ? request.target.nozzleInventory ?? null : null)
  return JSON.stringify(inventory(left)) === JSON.stringify(inventory(right))
}

/**
 * Per-(item, printer) readiness breakdown for the print queue: how well one printer matches a queued
 * item across the dimensions that decide whether it can run now: sliced-for **model**, **nozzle**
 * diameter, **plate** type, and loaded **material**. Used by the start dialog to rank printers
 * most-ready-first and show per-aspect chips, and by the queue card to show fleet-level match chips.
 * Material is overridable (the start dialog lets the user pick slots) and the plate can be swapped /
 * the mismatch overridden at print time; model/nozzle are hardware constraints. Plate matches the
 * printer's manually-set `currentPlateType`.
 */
import {
  evaluateQueueMatch,
  withPrintNozzleIds,
  findPrintNozzleDiameterIssues,
  hasDirectFeedRack,
  isPlateTypeCompatible,
  isPrinterActiveJobStage,
  isPrinterModelCompatible,
  loadedSlotsFromStatus,
  normalizePlateType,
  printerHotendDiameters,
  queueItemNozzleLayout,
  type Printer,
  type PrinterModel,
  type PrinterStatus,
  type QueueItem,
  type QueueRequiredFilament
} from '@printstream/shared'
import { plateTypeDisplayLabel } from '../../lib/slicingPresetMatching'

/** `match`/`mismatch` are definite; `unknown` = constrained but undeterminable (e.g. printer hides its nozzle); `na` = the item imposes no such constraint. */
export type AspectState = 'match' | 'mismatch' | 'unknown' | 'na'

export interface PrinterAspectMatch {
  printerId: string
  online: boolean
  /**
   * Not running a job. A printer that is only changing filament still counts: the start dialog keeps
   * it in the list, names it as busy and holds its start button until it is done.
   */
  idle: boolean
  model: AspectState
  nozzle: AspectState
  plate: AspectState
  material: AspectState
  /** Display values for the chips (this printer's actual model / nozzle / plate, and loaded-vs-needed
   *  material count): `null` when the item imposes no such constraint. */
  modelLabel: string
  nozzleLabel: string | null
  plateLabel: string | null
  materialLabel: string | null
  /** Sort key: higher is more ready (fewer overrides needed). */
  score: number
}

function normalizeDiameter(value: string): string {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? String(parsed) : value.trim()
}

/**
 * The sizes the nozzle chip names. A rack holds many hotends of few sizes, so there each size is
 * named once ("0.4/0.6"); elsewhere it is one size per nozzle ("0.4/0.4").
 */
function nozzleSizesLabel(diameters: readonly (string | null)[], hasRack: boolean): string {
  const known = diameters.filter((diameter) => diameter !== null)
  return `${(hasRack ? [...new Set(known)].sort() : known).join('/')} mm`
}

/**
 * Whether the printer has the sizes the file was sliced for, by the rule that starts or refuses the
 * print, so an H2C's parked hotends count. On a direct-feed rack the slots decide which hotend
 * prints; none are chosen yet here, so it is enough that the rack holds each size.
 *
 * @param required the item's filaments, bound to the nozzles they print from on this printer.
 */
function nozzleState(
  item: QueueItem,
  printer: Printer,
  status: PrinterStatus | undefined,
  required: QueueRequiredFilament[],
  diameters: readonly (string | null)[]
): AspectState {
  if (item.nozzleDiameters.length === 0) return 'na'
  if (diameters.every((diameter) => diameter === null)) return 'unknown'

  if (hasDirectFeedRack(status)) {
    if (item.nozzleDiameters.map(normalizeDiameter).every((diameter) => diameters.includes(diameter))) return 'match'
    return diameters.includes(null) ? 'unknown' : 'mismatch'
  }

  const sizeIssues = findPrintNozzleDiameterIssues({
    status,
    savedNozzleDiameters: printer.currentNozzleDiameters,
    plateFilaments: required,
    plateNozzleSizes: item.nozzleDiameters,
    amsMapping: null
  }).filter((issue) => issue.requiredFlow === undefined)
  if (sizeIssues.length === 0) return 'match'
  return sizeIssues.some((issue) => issue.selectedDiameter !== null) ? 'mismatch' : 'unknown'
}

/** Match the file's sliced-for plate/** Match the file's sliced-for plate against the printer's manually-set `currentPlateType`. */
function plateState(item: QueueItem, printer: Printer): AspectState {
  if (!normalizePlateType(item.plateType)) return 'na'
  if (!normalizePlateType(printer.currentPlateType)) return 'unknown'
  return isPlateTypeCompatible(item.plateType, printer.currentPlateType) ? 'match' : 'mismatch'
}

/** Score one aspect: a satisfied (matched, or not constrained) aspect helps; an unknown one helps a little. */
function aspectScore(state: AspectState, weight: number): number {
  if (state === 'match' || state === 'na') return weight
  if (state === 'unknown') return weight * 0.5
  return 0
}

export function matchPrinterAspects(
  item: QueueItem,
  printer: Printer,
  status: PrinterStatus | undefined,
  allowTypeOnlyMatch: boolean
): PrinterAspectMatch {
  const online = status?.online ?? false
  const idle = status?.online ? !isPrinterActiveJobStage(status.stage) : false
  const model: AspectState = item.compatibleModels.length === 0
    ? 'na'
    : isPrinterModelCompatible(item.compatibleModels as PrinterModel[], printer.model as PrinterModel) ? 'match' : 'mismatch'
  // A single-nozzle file prints on the right nozzle only of a dual-nozzle printer.
  const required = withPrintNozzleIds(item.requiredFilaments, queueItemNozzleLayout(item), printer.model)
  const hotendDiameters = printerHotendDiameters(status, printer.currentNozzleDiameters)
  const nozzle = nozzleState(item, printer, status, required, hotendDiameters)
  const plate = plateState(item, printer)
  const matchResult = status && item.requiredFilaments.length > 0
    ? evaluateQueueMatch(required, loadedSlotsFromStatus(status), { allowTypeOnlyMatch })
    : null
  const material: AspectState = item.requiredFilaments.length === 0 ? 'na' : matchResult?.matched ? 'match' : 'mismatch'

  // Chip values show what THIS printer actually has (falling back to the requirement when the printer
  // doesn't report it), so the chips read e.g. "X1C", "0.4 mm", "Textured PEI", "1/2".
  const requiredNozzles = item.nozzleDiameters.map(normalizeDiameter)
  const nozzleLabel = item.nozzleDiameters.length === 0
    ? null
    : hotendDiameters.some((diameter) => diameter !== null)
      ? nozzleSizesLabel(hotendDiameters, Boolean(status?.nozzleRack))
      : nozzleSizesLabel(requiredNozzles, false)
  const plateType = normalizePlateType(printer.currentPlateType) ?? normalizePlateType(item.plateType)
  const plateLabel = plateType ? plateTypeDisplayLabel(plateType) : null
  const materialLabel = item.requiredFilaments.length === 0
    ? null
    : `${item.requiredFilaments.length - (matchResult?.missing.length ?? item.requiredFilaments.length)}/${item.requiredFilaments.length}`

  // Material is weighted highest: it's the usual blocker, and a printer that already has it needs no
  // override. Plate is the softest (swappable / overridable at print). The idle bonus keeps a ready idle
  // printer ahead of an equally-matched busy one.
  const score = aspectScore(material, 4) + aspectScore(model, 2) + aspectScore(nozzle, 2) + aspectScore(plate, 1) + (idle ? 1 : 0)
  return {
    printerId: printer.id,
    online,
    idle,
    model,
    nozzle,
    plate,
    material,
    modelLabel: printer.model,
    nozzleLabel,
    plateLabel,
    materialLabel,
    score
  }
}

/** Whether any of the given printers satisfies an aspect, for the card's fleet-level chips. */
export function fleetAspectState(matches: PrinterAspectMatch[], aspect: 'model' | 'nozzle' | 'plate' | 'material'): AspectState {
  if (matches.length === 0) return 'unknown'
  if (matches.every((match) => match[aspect] === 'na')) return 'na'
  if (matches.some((match) => match[aspect] === 'match')) return 'match'
  if (matches.some((match) => match[aspect] === 'unknown')) return 'unknown'
  return 'mismatch'
}

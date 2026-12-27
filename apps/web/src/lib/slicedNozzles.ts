/**
 * What each material of a sliced plate needs from its nozzle, for the slot pickers.
 *
 * On a rack that feeds its hotends directly (H3C, P3C) choosing a slot chooses the hotend, so a row
 * says which size it needs and a slot that feeds another one is marked before it is picked. The rule
 * is the print check's own (`findPrintNozzleDiameterIssues`), asked about one slot at a time.
 */
import {
  findPrintNozzleDiameterIssues,
  hasDirectFeedRack,
  type NozzleDiameterCompatibilityIssue,
  type PrinterNozzleFlow,
  type PrinterStatus
} from '@printstream/shared'

export interface SlicedNozzle {
  nozzleDiameter: string | null
  nozzleFlow: PrinterNozzleFlow | null
}

/** By project filament id. */
export type SlicedNozzles = ReadonlyMap<number, SlicedNozzle>

/**
 * @param filaments The plate's filaments, or a queued item's.
 * @param plateSizes Every size the plate was sliced for. A single one stands in for a filament that
 *   names none; several cannot.
 */
export function slicedNozzlesByFilament(
  filaments: ReadonlyArray<{ id: number; nozzleDiameter?: string | null; nozzleFlow?: PrinterNozzleFlow | null }> | null | undefined,
  plateSizes: readonly string[] | null | undefined
): SlicedNozzles {
  const onlySize = plateSizes?.length === 1 ? plateSizes[0]! : null
  return new Map((filaments ?? []).map((filament) => [filament.id, {
    nozzleDiameter: filament.nozzleDiameter ?? onlySize,
    nozzleFlow: filament.nozzleFlow ?? null
  }]))
}

/** Whether the materials were sliced for more than one size, so that each row has to name its own. */
export function mixesNozzleSizes(nozzles: SlicedNozzles): boolean {
  const sizes = [...nozzles.values()].flatMap(({ nozzleDiameter }) => nozzleDiameter ? [Number(nozzleDiameter)] : [])
  return new Set(sizes).size > 1
}

/**
 * Why the hotend a slot feeds cannot print a material, or null when it can, when its size is not
 * known, and on every printer where the slot does not decide the hotend.
 */
export function slotHotendIssue(
  status: Pick<PrinterStatus, 'nozzles' | 'nozzleRack'> | null | undefined,
  trayIndex: number,
  sliced: SlicedNozzle | undefined
): NozzleDiameterCompatibilityIssue | null {
  if (!sliced || !hasDirectFeedRack(status)) return null
  const [issue] = findPrintNozzleDiameterIssues({
    status,
    savedNozzleDiameters: null,
    plateFilaments: [{ id: 1, ...sliced }],
    plateNozzleSizes: null,
    amsMapping: [trayIndex]
  })
  return issue && issue.selectedDiameter !== null ? issue : null
}

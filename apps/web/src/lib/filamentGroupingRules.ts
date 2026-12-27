/**
 * Which nozzle of a two-nozzle printer a material may be grouped onto.
 *
 * One rule for the grouping dialog and for the check before slicing, so a grouping the dialog would
 * not let you make cannot be sliced either. The rule is BambuStudio's, and lives in shared code
 * (`filament-nozzle-fit.ts`) because the API and the slicer service apply it to every other caller.
 */
import { extruderNozzlePrintsFilament, filamentNozzleProfileFromPreset, type PrinterNozzleFlow, type ProcessConfig } from '@printstream/shared'

export interface GroupingToolhead {
  id: string
  label: string
  /** Position in Bambu's slicer extruder arrays, not the runtime nozzle id encoded in `id`. */
  printableBitIndex: number
  nozzleFlow: PrinterNozzleFlow
  extruderType: 'direct' | 'bowden'
  preferSupport: boolean
}

/** A material on a nozzle that cannot print it. */
export interface UnprintableGrouping {
  filamentId: number
  filamentLabel: string
  toolheadId: string
  toolheadLabel: string
}

/**
 * Whether one effective filament profile permits one concrete toolhead. The rule itself is shared
 * with the server (`extruderNozzlePrintsFilament`), so a grouping refused here is refused there
 * too. A profile that has not been resolved is not judged.
 */
export function filamentPrintsOnToolhead(config: ProcessConfig | null | undefined, toolhead: GroupingToolhead): boolean {
  if (!config) return true
  return extruderNozzlePrintsFilament(filamentNozzleProfileFromPreset(config), {
    extruderIndex: toolhead.printableBitIndex,
    flow: toolhead.nozzleFlow
  })
}

/**
 * Every material grouped onto a nozzle that cannot print it. A material with no nozzle, and one
 * whose profile has not been resolved, raise nothing.
 */
export function findUnprintableGrouping(
  filaments: ReadonlyArray<{ id: number; label: string }>,
  assignments: Readonly<Record<number, string | undefined>>,
  configs: Readonly<Record<number, ProcessConfig | null | undefined>>,
  toolheads: readonly GroupingToolhead[]
): UnprintableGrouping[] {
  return filaments.flatMap((filament) => {
    const toolhead = toolheads.find((candidate) => candidate.id === assignments[filament.id])
    if (!toolhead || filamentPrintsOnToolhead(configs[filament.id], toolhead)) return []
    return [{ filamentId: filament.id, filamentLabel: filament.label, toolheadId: toolhead.id, toolheadLabel: toolhead.label }]
  })
}

/**
 * The one nozzle every material must print with, because it is the only one of the print's nozzle
 * size. Null when there is a choice, when a size is unknown, and when the two extruders are of
 * different kinds, where BambuStudio always keeps the grouping (`should_skip_filament_grouping`).
 */
export function onlyToolheadOfSize<T extends { id: string; nozzleDiameter: number | null }>(
  toolheads: readonly T[],
  printSize: number | null,
  extruderTypesDiffer: boolean
): T | null {
  if (extruderTypesDiffer || printSize === null || toolheads.length !== 2) return null
  if (toolheads.some((toolhead) => toolhead.nozzleDiameter === null)) return null
  const fitting = toolheads.filter((toolhead) => Math.abs(toolhead.nozzleDiameter! - printSize) < 1e-3)
  return fitting.length === 1 ? fitting[0]! : null
}

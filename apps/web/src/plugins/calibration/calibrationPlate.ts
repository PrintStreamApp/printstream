/**
 * Which build plate a new calibration is sliced for when the user has not picked one.
 *
 * Shares the slice dialog's order (`resolvePreferredPlateType`) so the two cannot drift: the user's
 * choice, the plate installed on the printer, then Textured PEI, which is also what BambuStudio's
 * calibration wizard preselects. The first offered plate is only the last resort, because on most
 * current printers that is the Engineering Plate, and PCTG and PET presets give it a bed
 * temperature of 0, which fails the slice.
 */
import { resolvePreferredPlateType } from '../../lib/slicingPresetMatching'

/**
 * @param options Plates offered for the printer, as the dialog lists them.
 * @param chosen The plate the user picked, when it is still offered.
 * @param installed The plate recorded on the printer, when it is offered.
 * @returns The plate to slice for, or null when none is offered.
 */
export function resolveCalibrationPlateType(
  options: readonly string[],
  chosen: string | null | undefined,
  installed: string | null | undefined
): string | null {
  return resolvePreferredPlateType(options, { current: chosen, printerPlateType: installed }) || null
}

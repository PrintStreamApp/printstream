/**
 * What the new-calibration dialog shows about nozzles on a printer that has several: which nozzle
 * each slot feeds, the nozzles worth offering, and how one is named.
 *
 * The rules live in `@printstream/shared` (`calibration-nozzle.ts`), which the API refuses with too;
 * this only arranges their answers for the dialog, so the two cannot disagree.
 */
import {
  calibrationNozzleLabel,
  resolveCalibrationNozzle,
  type CalibrationNozzle,
  type CalibrationNozzleResolution,
  type CalibrationResult,
  type CalibrationRun,
  type PrinterNozzleDiameterSelection,
  type PrinterStatus
} from '@printstream/shared'
import type { PrinterTrayOption } from '../../lib/libraryViewHelpers'
import { formatNozzleFlow } from '../../lib/printersViewHelpers'
import { tr, trText } from '../../localization/i18n'

/** A stable key for a nozzle: its extruder and, on a rack, its position. */
export function calibrationNozzleKey(nozzle: Pick<CalibrationNozzle, 'extruderId' | 'hotendAddress'>): string {
  return `${nozzle.extruderId}:${nozzle.hotendAddress ?? ''}`
}

/** The key of a filament slot, as the dialog's slot picker uses it. */
export function calibrationSlotKey(slot: { amsId: number; slotId: number }): string {
  return `${slot.amsId}:${slot.slotId}`
}

/**
 * The slot a tray is calibrated as. An external spool has no slot of its own: its id is its AMS id,
 * and its slot counts as 0, as Bambu Studio's calibration names it.
 */
export function calibrationSlotOfTray(tray: Pick<PrinterTrayOption, 'kind' | 'mappingValue' | 'amsUnitId' | 'amsSlotId'>): { amsId: number; slotId: number } {
  return tray.kind === 'external'
    ? { amsId: tray.mappingValue, slotId: 0 }
    : { amsId: tray.amsUnitId!, slotId: tray.amsSlotId! }
}

/**
 * Whether a tray belongs in the slot list. An AMS slot always does; an external spool only once it
 * has a filament set, because an H3C has nine holders and most of them stay empty.
 */
export function isCalibrationTray(tray: Pick<PrinterTrayOption, 'kind' | 'filamentType'>): boolean {
  return tray.kind === 'ams' || Boolean(tray.filamentType)
}

/** Which nozzle each slot feeds, or why that cannot be told, by slot key. */
export function resolveSlotNozzles(
  model: string,
  status: PrinterStatus | null | undefined,
  slots: ReadonlyArray<{ amsId: number; slotId: number }>,
  savedNozzleDiameters: readonly PrinterNozzleDiameterSelection[] | null | undefined
): Map<string, CalibrationNozzleResolution> {
  return new Map(slots.map((slot) => [
    calibrationSlotKey(slot),
    resolveCalibrationNozzle({ model, status, amsId: slot.amsId, slotId: slot.slotId, savedNozzleDiameters })
  ]))
}

/** Every nozzle some slot can calibrate, once each, in printer order. */
export function calibratableNozzles(resolutions: ReadonlyMap<string, CalibrationNozzleResolution>): CalibrationNozzle[] {
  const byKey = new Map<string, CalibrationNozzle>()
  for (const resolution of resolutions.values()) {
    if (resolution.ok && resolution.nozzle) byKey.set(calibrationNozzleKey(resolution.nozzle), resolution.nozzle)
  }
  return [...byKey.values()].sort((left, right) =>
    left.extruderId - right.extruderId || (left.hotendAddress ?? 0) - (right.hotendAddress ?? 0))
}

/** "Hotend 3 · 0.6 mm · High Flow": a nozzle's name, size and flow type. */
export function describeCalibrationNozzle(nozzle: Pick<CalibrationNozzle, 'extruderId' | 'hotendAddress' | 'diameter' | 'flow'>): string {
  const parts = [
    trText(calibrationNozzleLabel(nozzle)),
    tr('calibration.result.nozzle-option', { diameter: nozzle.diameter }),
    nozzle.flow ? formatNozzleFlow(nozzle.flow) : null
  ]
  return parts.filter(Boolean).join(' · ')
}

/** "0.4 mm · High Flow": what a saved value is for. The size alone when it holds for any flow type. */
export function calibrationResultNozzleLabel(result: Pick<CalibrationResult, 'nozzleDiameter' | 'nozzleFlow'>): string {
  const size = tr('calibration.result.nozzle-option', { diameter: result.nozzleDiameter })
  return result.nozzleFlow ? `${size} · ${formatNozzleFlow(result.nozzleFlow)}` : size
}

/** The nozzle a run was prepared for: named on a printer with several, otherwise just its size. */
export function calibrationRunNozzleLabel(run: Pick<CalibrationRun, 'nozzleDiameter' | 'parameters'>): string {
  const nozzle = run.parameters.nozzle
  return nozzle ? describeCalibrationNozzle(nozzle) : tr('calibration.result.nozzle-option', { diameter: run.nozzleDiameter })
}

/**
 * Which nozzle a file's filament actually prints on, for a given target printer.
 *
 * A file sliced for a single-nozzle printer (a P1S, an X1C) carries no nozzle binding: its start
 * G-code calls `T[initial_extruder]` with no hotend parameter, and on a dual-nozzle printer
 * extruder 0 is the MAIN, right-hand nozzle (BambuStudio `DevDefs.h` MAIN_EXTRUDER_ID). So such a
 * file always prints on the right nozzle there, whatever tray the person picked; a tray feeding
 * the left nozzle leaves the right one printing air. Firmware ignores any nozzle field in the
 * start command, so the pairing cannot be fixed on the wire, only by choosing a right-side tray.
 *
 * BambuStudio enforces the same thing: a task with fewer than two extruders maps only to the right
 * side, automatically (`SelectMachine.cpp` `do_ams_mapping`, `map_opt = {false, true, false, false}`)
 * and in the manual picker (`get_filament_mapping_show_type` returns `ShowType::RIGHT`). Neither
 * path has a nozzle-rack exception, so the H2C (whose rack sits on the right toolhead) follows the
 * same rule as the H2D and X2D.
 *
 * This module is the ONE place that derives that binding. The dialogs feed its resolved nozzle ids
 * to the picker filter, the auto suggestion and the low-filament pooling; the queue matcher resolves
 * through it per candidate printer; and the dispatch guard refuses a left-side tray with
 * {@link singleNozzleFileRightNozzleMessage}, the same sentence the dialog shows beside the picker.
 * Unlike a nozzle binding the file declares, this one is NOT covered by the "incompatible filament"
 * override or the printer-model override: no setting makes the pairing print.
 */
import { printerModelHasDualNozzles } from './printer-capabilities.js'
import { text, type LocalizedText } from './messages/catalogs.js'

/** The main (right-hand) extruder on a dual-nozzle printer, and the only one on a single-nozzle one. */
export const MAIN_NOZZLE_ID = 0

/**
 * How many nozzles a file was set up for: `single`, `multi`, or `unknown` when nothing in the file
 * says (a plain G-code, a 3MF with no project settings, an index from an older server). Unknown
 * never restricts anything.
 */
export type FileNozzleLayout = 'single' | 'multi' | 'unknown'

/** What the file says about its printer, as the 3MF index carries it. */
export interface FileNozzleLayoutSource {
  /**
   * Extruders in the project's printer preset (`nozzle_diameter` entries), the count BambuStudio's
   * print dialog reads as the task's extruder count. Null or absent when unknown.
   */
  projectExtruderCount?: number | null
  /** Printer models the file names; the fallback when the count is unknown. */
  compatiblePrinterModels?: readonly string[] | null
}

/**
 * Classify a file as single-nozzle, multi-nozzle or unknown.
 *
 * The project's extruder count wins because it is BambuStudio's own criterion and is present even
 * for a custom printer preset that names no known model. The model list is only a fallback, for an
 * index that predates the count: every named model single-nozzle reads as single, any dual one as
 * multi, and an empty list as unknown.
 */
export function fileNozzleLayout(source: FileNozzleLayoutSource): FileNozzleLayout {
  const count = source.projectExtruderCount
  if (typeof count === 'number' && Number.isInteger(count) && count > 0) {
    return count === 1 ? 'single' : 'multi'
  }

  const models = source.compatiblePrinterModels ?? []
  if (models.length === 0) return 'unknown'
  return models.some((model) => printerModelHasDualNozzles(model)) ? 'multi' : 'single'
}

/**
 * Whether this file can only print on the right (main) nozzle of this printer: a single-nozzle
 * file sent to a dual-nozzle model. False whenever either side is unknown.
 */
export function printsOnRightNozzleOnly(layout: FileNozzleLayout, printerModel: string | null | undefined): boolean {
  return layout === 'single' && printerModelHasDualNozzles(printerModel ?? '')
}

/**
 * The nozzle a filament prints on: the binding the file declares when it has one, otherwise the
 * main nozzle when {@link printsOnRightNozzleOnly}, otherwise null ("any nozzle").
 *
 * A null from a dual-nozzle file stays null: the parser leaves a filament unbound on purpose when
 * it switches between heads, and that must not be read as "right".
 */
export function resolveFilamentPrintNozzleId(
  fileNozzleId: number | null | undefined,
  layout: FileNozzleLayout,
  printerModel: string | null | undefined
): number | null {
  if (typeof fileNozzleId === 'number') return fileNozzleId
  return printsOnRightNozzleOnly(layout, printerModel) ? MAIN_NOZZLE_ID : null
}

/**
 * The same filaments with each `nozzleId` resolved for one target printer (see
 * {@link resolveFilamentPrintNozzleId}). Returns the input array untouched when nothing changes,
 * so memoized callers do not re-render for every other printer.
 */
export function withPrintNozzleIds<T extends { nozzleId?: number | null }>(
  filaments: readonly T[],
  layout: FileNozzleLayout,
  printerModel: string | null | undefined
): T[] {
  if (!printsOnRightNozzleOnly(layout, printerModel)) return filaments as T[]
  return filaments.map((filament) => typeof filament.nozzleId === 'number'
    ? filament
    : { ...filament, nozzleId: MAIN_NOZZLE_ID })
}

/**
 * Whether a tray feeding `trayNozzleId` breaks the right-nozzle rule. A tray with no known nozzle
 * (a Track Switch unit, wiring not yet reported) is not refused, matching the picker, which keeps
 * such trays eligible.
 */
export function trayBreaksRightNozzleRule(trayNozzleId: number | null | undefined): boolean {
  return typeof trayNozzleId === 'number' && trayNozzleId !== MAIN_NOZZLE_ID
}

/** The sentence shown beside the tray picker and returned when dispatch refuses a left-side tray. */
export function singleNozzleFileRightNozzleMessage(): LocalizedText {
  return text('error.print.single-nozzle-file-right-nozzle')
}

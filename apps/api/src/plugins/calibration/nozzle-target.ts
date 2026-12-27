/**
 * Server checks for a calibration aimed at one nozzle of a printer that has several.
 *
 * The shared resolver (`calibration-nozzle.ts`) says which nozzle a slot feeds. This adds what only
 * the server can see: the printer preset the test is sliced with, and the sliced file itself. Every
 * check refuses with a reason; none of them adjusts the request, because a test quietly printed on
 * another nozzle saves a value for the wrong one.
 */
import {
  calibrationNozzlePrinterBusyReason,
  calibrationSliceFlow,
  isExternalTrayIndex,
  normalizeNozzleDiameter,
  resolveCalibrationNozzle,
  text,
  type CalibrationNozzle,
  type CalibrationNozzleChoice,
  type PrinterNozzleDiameterSelection,
  type PrinterNozzleFlow,
  type PrinterStatus
} from '@printstream/shared'
import { badRequest, conflict } from '../../lib/http-error.js'

/** What a sliced calibration file says about its one filament. */
export interface SlicedCalibrationNozzle {
  /** The extruder the filament was sliced for (0 right, 1 left), when the file names one. */
  extruderId: number | null
  /** Every nozzle size the plate was sliced for. */
  nozzleSizes: string[]
  /** The flow type the filament was sliced for; null for a file that names none. */
  flow: PrinterNozzleFlow | null
}

/** A slot, the printer it is on, and the nozzle the user asked for. */
interface CalibrationNozzleRequest {
  model: string
  status: PrinterStatus | null | undefined
  amsId: number
  slotId: number
  choice?: CalibrationNozzleChoice | null
  /** The sizes saved on the printer, for one that reports none. */
  savedNozzleDiameters?: readonly PrinterNozzleDiameterSelection[] | null
}

/**
 * The nozzle this slot's test prints on, or null on a printer with one nozzle. Throws the reason when
 * it cannot be told for certain. A busy printer is no reason here: a test can be sliced while the
 * printer prints, and is checked again when it is sent.
 */
export function requireCalibrationNozzle(input: CalibrationNozzleRequest): CalibrationNozzle | null {
  const resolved = resolveCalibrationNozzle(input)
  if (!resolved.ok) throw badRequest(resolved.reason)
  return resolved.nozzle
}

/**
 * Refuse to send a test when the printer is busy, or when the nozzle it was prepared for is no longer
 * the one its slot feeds: another position, size or flow type.
 */
export function requireNozzleUnchanged(prepared: CalibrationNozzle, input: Omit<CalibrationNozzleRequest, 'choice'>): void {
  const current = requireCalibrationNozzle({ ...input, choice: prepared })
  if (!current || current.diameter !== prepared.diameter || !fitsPreparedFlow(prepared, current)) {
    throw conflict(text('error.calibration.printer-nozzle-changed-prepare'))
  }
  const busy = calibrationNozzlePrinterBusyReason(input.status)
  if (busy) throw conflict(busy)
}

/**
 * Whether the nozzle still has the flow type the test was prepared for. One that was not known then
 * may be known now, which is fine as long as it is the type the test was sliced for.
 */
function fitsPreparedFlow(prepared: CalibrationNozzle, current: CalibrationNozzle): boolean {
  if (prepared.flow !== null) return current.flow === prepared.flow
  return calibrationSliceFlow(current) === calibrationSliceFlow(prepared)
}

/**
 * The tray to print a nozzle's test from, as `ams_mapping` names it: the AMS tray when the live
 * status knows the slot, else the external spool itself, whose id is its tray.
 */
export function calibrationTrayForNozzle(amsId: number, amsTray: number | null): number | null {
  return amsTray ?? (isExternalTrayIndex(amsId) ? amsId : null)
}

/**
 * The nozzle size a printer preset is for, read from its own `nozzle_diameter` when it carries one
 * and otherwise from its name ("Bambu Lab H3C 0.6 nozzle"). Null when neither says.
 */
export function machinePresetNozzleSize(preset: { name: string; content?: string | null }): string | null {
  const declared = presetContentNozzleSize(preset.content)
  if (declared) return declared
  const named = /(\d(?:\.\d+)?)\s*(?:mm\s*)?nozzle/i.exec(preset.name)
  return normalizeNozzleDiameter(named?.[1])
}

function presetContentNozzleSize(content: string | null | undefined): string | null {
  if (!content) return null
  try {
    const value = (JSON.parse(content) as { nozzle_diameter?: unknown }).nozzle_diameter
    const first = Array.isArray(value) ? value[0] : value
    return typeof first === 'string' || typeof first === 'number' ? normalizeNozzleDiameter(String(first)) : null
  } catch {
    return null
  }
}

/** Refuse a printer preset made for another nozzle size, or one whose size cannot be told. */
export function requireMachinePresetForNozzle(
  nozzle: CalibrationNozzle,
  preset: { name: string; content?: string | null } | undefined
): void {
  const presetSize = preset ? machinePresetNozzleSize(preset) : null
  if (!presetSize) throw badRequest(text('error.calibration.nozzle-preset-size-unknown'))
  if (presetSize !== nozzle.diameter) {
    throw badRequest(text('error.calibration.nozzle-preset-size-mismatch', { presetSize, size: nozzle.diameter }))
  }
}

/**
 * Refuse to send a test whose sliced file does not print on the nozzle it was prepared for: another
 * size, flow type or extruder. A rack printer's file names no hotend, because the slot picks it at the
 * printer, so there the size and flow type are what must fit, and the file has to state both. A file
 * for two extruders may leave the flow type out, which the slicer service has then checked itself.
 */
export function requireSlicedForNozzle(nozzle: CalibrationNozzle, sliced: SlicedCalibrationNozzle | null): void {
  if (!sliced) throw conflict(text('error.calibration.nozzle-sliced-file-unreadable'))
  const sizes = sliced.nozzleSizes.map((size) => normalizeNozzleDiameter(size))
  if (sizes.length > 0 && !sizes.includes(nozzle.diameter)) throw conflict(text('error.calibration.printer-nozzle-changed-prepare'))
  const onRack = nozzle.hotendAddress != null
  const flowFits = sliced.flow === null ? !onRack : sliced.flow === calibrationSliceFlow(nozzle)
  if (!flowFits || (!onRack && sliced.extruderId !== nozzle.extruderId)) {
    throw conflict(text('error.calibration.nozzle-sliced-for-other'))
  }
}

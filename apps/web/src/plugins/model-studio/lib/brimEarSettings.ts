/** What the brim ear tool reads from the process: the size of a new ear, and whether ears will print. */
import { processSettingsCatalog, type ProcessConfigValue } from '@printstream/shared'

export const MIN_HEAD_DIAMETER_MM = 5
export const MAX_HEAD_DIAMETER_MM = 20
/** BambuStudio's starting values (`GLGizmoBrimEars.hpp`). */
export const DEFAULT_MAX_ANGLE = 125
export const DEFAULT_DETECTION_RADIUS_MM = 1

/** The Brim type that prints the placed ears. */
export const PAINTED_BRIM_TYPE = 'brim_ears'
/** A new ear is this many first-layer lines across. */
const LINES_PER_EAR = 16
const FALLBACK_LINE_WIDTH_MM = 0.5

/** The first value of a process setting, which may be stored as a list. */
export function firstProcessValue(value: ProcessConfigValue | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value
  return first == null ? null : String(first)
}

/** The size a new ear starts at: 16 first-layer lines, within what the slider offers. */
export function defaultHeadDiameter(lineWidth: string | null, nozzleDiameter: string | null): number {
  const value = Number.parseFloat(lineWidth ?? '')
  const isShare = lineWidth?.trim().endsWith('%') ?? false
  const width = isShare ? value / 100 * Number.parseFloat(nozzleDiameter ?? '0.4') : value
  const diameter = (Number.isFinite(width) && width > 0 ? width : FALLBACK_LINE_WIDTH_MM) * LINES_PER_EAR
  return Math.min(MAX_HEAD_DIAMETER_MM, Math.max(MIN_HEAD_DIAMETER_MM, Math.round(diameter * 10) / 10))
}

/** What the Brim type list calls that choice, so a hint cannot name an entry the list does not have. */
export function paintedBrimTypeLabel(): string {
  const { enumValues, enumLabels } = processSettingsCatalog.options.brim_type as { enumValues: string[]; enumLabels: string[] }
  return enumLabels[enumValues.indexOf(PAINTED_BRIM_TYPE)] ?? PAINTED_BRIM_TYPE
}

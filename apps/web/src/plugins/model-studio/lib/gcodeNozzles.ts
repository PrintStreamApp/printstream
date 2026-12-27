/**
 * Which nozzle prints a G-code move, on a printer with several, and what that nozzle is called.
 *
 * Pure and THREE-free, ported from BambuStudio 02.09.02.65: the tracking from
 * `GCodeProcessor::resolve_move_nozzle_id` (`GCodeProcessor.cpp:6234`) and the naming from the
 * preview's move readout (`BaseRenderer.cpp:4464-4515`). Everything it reads is in the G-code's
 * own header, so a file sliced elsewhere needs no project beside it.
 *
 * Counterpart: `gcodePreview.ts` feeds it the header values and the tool changes while parsing and
 * stores one nozzle per segment; `GcodeMoveReadout.tsx` and `GcodeToolpathPanel.tsx` show the name.
 */

/** Stored for a segment whose nozzle the file does not say. Above every real nozzle number. */
export const GCODE_NO_NOZZLE = 255

/** The printer's nozzles as the G-code header lists them. */
export interface GcodeNozzleLayout {
  /**
   * Nozzles on each extruder, in the slicer's extruder order: on a two-extruder printer the LEFT one
   * is first (`BaseRenderer.cpp:4500`). Empty when the header does not say.
   */
  extruderNozzleCounts: number[]
  /** The number of each nozzle, extruder by extruder (`extruder_nozzle_slot`); `0..n-1` when absent. */
  nozzleNumbers: number[]
  /** The nozzle each 0-based project filament prints with (`filament_nozzle_map`). */
  filamentNozzles: number[]
}

/** The header keys a layout is read from. */
export const GCODE_NOZZLE_HEADER_KEYS = [
  'extruder_nozzle_slot',
  'extruder_nozzle_count',
  'extruder_max_nozzle_count',
  'filament_nozzle_map'
] as const
export type GcodeNozzleHeaderKey = typeof GCODE_NOZZLE_HEADER_KEYS[number]

/**
 * Build the layout from the header's raw lists.
 *
 * `extruder_nozzle_count` wins over `extruder_max_nozzle_count`, which every machine has but which
 * counts the nozzles a printer could hold, not the ones this slice knew about.
 */
export function gcodeNozzleLayout(header: Partial<Record<GcodeNozzleHeaderKey, readonly number[]>>): GcodeNozzleLayout {
  const counts = header.extruder_nozzle_count?.length ? header.extruder_nozzle_count : header.extruder_max_nozzle_count ?? []
  const extruderNozzleCounts = counts.map((count) => Math.max(0, Math.trunc(count)))
  const total = extruderNozzleCounts.reduce((sum, count) => sum + count, 0)
  const listed = header.extruder_nozzle_slot ?? []
  return {
    extruderNozzleCounts,
    nozzleNumbers: listed.length > 0 ? [...listed] : Array.from({ length: total }, (_unused, index) => index),
    filamentNozzles: [...(header.filament_nozzle_map ?? [])]
  }
}

/** How many nozzles the printer has; one or none means there is nothing to tell apart. */
export function gcodeNozzleCount(layout: GcodeNozzleLayout): number {
  return layout.extruderNozzleCounts.reduce((sum, count) => sum + count, 0)
}

/**
 * The nozzle a move prints with, or {@link GCODE_NO_NOZZLE}.
 *
 * A nozzle the G-code names itself wins (`H` on a tool change, `NN` in a nozzle-change comment), but
 * only while it is one of the printer's nozzles; otherwise the filament's nozzle from the header.
 *
 * @param namedNozzle The nozzle last named by the G-code, or -1.
 * @param filament The loaded 0-based project filament, or null before the first tool change.
 */
export function resolveGcodeMoveNozzle(layout: GcodeNozzleLayout, namedNozzle: number, filament: number | null): number {
  if (namedNozzle >= 0 && namedNozzle < GCODE_NO_NOZZLE
    && (layout.nozzleNumbers.length === 0 || layout.nozzleNumbers.includes(namedNozzle))) {
    return namedNozzle
  }
  const mapped = filament == null ? undefined : layout.filamentNozzles[filament]
  return mapped !== undefined && mapped >= 0 && mapped < GCODE_NO_NOZZLE ? mapped : GCODE_NO_NOZZLE
}

/** Where a nozzle sits, in the terms a label is built from. */
export interface GcodeNozzlePlace {
  /**
   * The extruder, in the app's numbering (0 right, 1 left), or null on a printer with one extruder.
   * The slicer lists the left extruder first, so its order is flipped here once.
   */
  extruderId: number | null
  /** 1-based position among that extruder's nozzles, or null when the extruder has only one. */
  position: number | null
}

/**
 * Place a nozzle number, or null when it needs no name (a printer with one nozzle) or is unknown.
 *
 * One extruder: the 1-based position. Two extruders: the side, plus the position when that side
 * holds several.
 */
export function gcodeNozzlePlace(layout: GcodeNozzleLayout, nozzle: number): GcodeNozzlePlace | null {
  if (gcodeNozzleCount(layout) <= 1) return null
  const found = findNozzle(layout, nozzle)
  if (!found) return null
  if (layout.extruderNozzleCounts.length < 2) return { extruderId: null, position: found.slot + 1 }
  const sharesExtruder = layout.extruderNozzleCounts[found.extruder]! > 1
  return { extruderId: found.extruder === 0 ? 1 : 0, position: sharesExtruder ? found.slot + 1 : null }
}

/** The slicer's number of the extruder a nozzle is on, or null when the layout does not list it. */
export function gcodeNozzleExtruder(layout: GcodeNozzleLayout, nozzle: number): number | null {
  return findNozzle(layout, nozzle)?.extruder ?? null
}

/** Where the layout lists a nozzle: its extruder in the slicer's order and its place on it, from 0. */
function findNozzle(layout: GcodeNozzleLayout, nozzle: number): { extruder: number; slot: number } | null {
  let listIndex = 0
  for (const [extruder, count] of layout.extruderNozzleCounts.entries()) {
    for (let slot = 0; slot < count; slot++, listIndex++) {
      if ((layout.nozzleNumbers[listIndex] ?? listIndex) === nozzle) return { extruder, slot }
    }
  }
  return null
}

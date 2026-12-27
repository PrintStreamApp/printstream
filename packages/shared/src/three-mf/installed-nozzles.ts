/**
 * A printer's installed hotends, laid out the way a project's machine counts its extruders, plus
 * the manual-grouping rule that depends on how many nozzles an extruder has.
 *
 * The slicer service turns the layout into engine arguments (`apps/slicer/src/installed-nozzle-args.ts`).
 * The project itself is left alone: BambuStudio keeps the same facts in `extruder_nozzle_count` and
 * its sibling keys, but they describe one printer at one moment, and the engine's command line
 * outranks them.
 */
import type { PrinterNozzleFlow } from '../printer-contracts.js'
import type { SlicingNozzleInventory } from '../slicing.js'
import { readAuthoredManualFilamentMap } from './manual-filament-map.js'

type ProjectSettings = Record<string, unknown>

/** The first engine that takes a size per installed nozzle and the AMS hotend on its command line. */
export const INSTALLED_NOZZLES_MIN_ENGINE = '2.9.1.70'

export interface InstalledNozzleLayout {
  /** Installed hotends per slicer extruder. */
  counts: number[]
  /** One entry per hotend, in slicer-extruder order. */
  sizes: string[]
  flows: PrinterNozzleFlow[]
  /** Index into `sizes` of the AMS-fed hotend on a one-extruder rack; null when there is none. */
  amsNozzleIndex: number | null
}

/**
 * Lay the printer's hotends out for the project's machine. Returns null when the machine has no
 * rack, when the printer does not fit it (more hotends than the rack holds, an extruder with none),
 * or when the project asks for a nozzle size the rack does not carry: the project is then being
 * sliced for another set of hotends, and the engine's own assumptions are the better guess.
 */
export function installedNozzleLayout(
  settings: ProjectSettings,
  inventory: SlicingNozzleInventory | null | undefined
): InstalledNozzleLayout | null {
  const capacities = strings(settings.extruder_max_nozzle_count).map(Number)
  const rackExtruders = capacities.filter((capacity) => capacity > 1).length
  if (!inventory || rackExtruders !== 1 || capacities.length > 2) return null

  // The rack belongs to the right or only extruder, which is the one that can hold several nozzles.
  const byExtruder = capacities.map((capacity) => inventory.nozzles
    .map((nozzle, index) => ({ ...nozzle, index }))
    .filter((nozzle) => (nozzle.extruderId === 0) === (capacity > 1)))
  if (byExtruder.some((nozzles, extruder) => nozzles.length === 0 || nozzles.length > capacities[extruder]!)) return null

  const ordered = byExtruder.flat()
  if (ordered.length !== inventory.nozzles.length) return null

  const sizes = ordered.map((nozzle) => normalizeSize(nozzle.diameter))
  if (!projectNozzleSizes(settings).every((size) => sizes.includes(size))) return null

  const amsNozzle = capacities.length === 1 ? ordered.findIndex((nozzle) => nozzle.index === inventory.amsNozzleIndex) : -1
  return {
    counts: byExtruder.map((nozzles) => nozzles.length),
    sizes,
    flows: ordered.map((nozzle) => nozzle.flow),
    amsNozzleIndex: amsNozzle >= 0 ? amsNozzle : null
  }
}

/**
 * The first nozzle size a project prints with that the printer has no hotend of, or null when it has
 * them all.
 *
 * @returns The size, and the 1-based filament slot it is for; a null slot when the project uses one size.
 */
export function findMissingNozzleSize(
  settings: ProjectSettings,
  inventory: SlicingNozzleInventory
): { size: string; slot: number | null } | null {
  const installed = new Set(inventory.nozzles.map((nozzle) => normalizeSize(nozzle.diameter)))
  const sizes = projectNozzleSizes(settings)
  const index = sizes.findIndex((size) => !installed.has(size))
  return index < 0 ? null : { size: sizes[index]!, slot: sizes.length > 1 ? index + 1 : null }
}

/** Every nozzle size the project prints with: one per material in a mixed-size project, else the machine's. */
function projectNozzleSizes(settings: ProjectSettings): string[] {
  const mixed = ['1', 'true'].includes(strings(settings.multi_nozzle_diameter_mode)[0] ?? '')
  const sizes = mixed ? strings(settings.filament_diameter_map) : []
  return (sizes.length > 0 ? sizes : strings(settings.nozzle_diameter).slice(0, 1)).map(normalizeSize)
}

/**
 * The slicer extruders a hand-made grouping gives more nozzle sizes than they have nozzles, 1-based.
 * The engine prints such a material with another size and reports success. An automatic grouping
 * is not judged, because the engine regroups around the sizes.
 *
 * @param sizes The project's nozzle size per filament slot.
 */
export function extrudersWithTooManyNozzleSizes(settings: ProjectSettings, sizes: readonly string[]): number[] {
  const map = readManualMap(settings)
  if (!map) return []

  const capacities = strings(settings.extruder_max_nozzle_count).map(Number)
  const sizesByExtruder = new Map<number, Set<string>>()
  sizes.forEach((size, slot) => {
    const extruder = Number(map[slot])
    if (!Number.isInteger(extruder)) return
    sizesByExtruder.set(extruder, (sizesByExtruder.get(extruder) ?? new Set()).add(normalizeSize(size)))
  })
  return [...sizesByExtruder.entries()]
    .filter(([extruder, used]) => used.size > (capacities[extruder - 1] || 1))
    .map(([extruder]) => extruder)
    .sort((left, right) => left - right)
}

/** The hand-made map, or null for an automatic grouping or a map too broken to judge. */
function readManualMap(settings: ProjectSettings): string[] | null {
  try {
    return readAuthoredManualFilamentMap(settings)
  } catch {
    return null
  }
}

/** `0.40` and `0.4` are one size. */
function normalizeSize(size: string): string {
  const value = Number(size)
  return Number.isFinite(value) && value > 0 ? String(value) : size
}

/** A setting as strings: an array as it is, a lone value as one entry, anything absent as none. */
function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String)
  return value === undefined || value === null ? [] : [String(value)]
}

/**
 * A nozzle size per filament: BambuStudio's multi-diameter mode, where one print uses, say, a 0.4 mm
 * nozzle for the walls and a 0.2 mm one for the lettering.
 *
 * Owns how a project records it (`multi_nozzle_diameter_mode` plus `filament_diameter_map`, one size
 * per filament slot) and which nozzles the engine should assume are installed. The slicer service
 * turns both into command-line arguments, because the engine ignores the sizes stored in the project
 * (`apps/slicer/src/mixed-nozzle-args.ts`).
 */
import { mixedNozzleMinEngineVersion } from '../printer-capabilities.js'
import { canonicalBambuModelKey } from '../bambu-model-keys.js'

const MODE_KEY = 'multi_nozzle_diameter_mode'
const SIZES_KEY = 'filament_diameter_map'

type ProjectSettings = Record<string, unknown>

/** A setting as strings: an array as it is, a lone value as one entry, anything absent as none. */
function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String)
  return value === undefined || value === null ? [] : [String(value)]
}

/**
 * Record a nozzle size per filament slot.
 *
 * @param sizes By slot. A number turns the mode on, and slots without one get the project's own
 *   nozzle size. All null turns it off. All undefined means the caller has no opinion, so the
 *   project keeps what it says.
 */
export function applyNozzleSizesToProjectSettings(
  settings: ProjectSettings,
  sizes: ReadonlyArray<number | null | undefined>
): ProjectSettings {
  if (sizes.every((size) => size === undefined)) return settings

  if (!sizes.some((size) => typeof size === 'number')) {
    const next = { ...settings }
    delete next[MODE_KEY]
    delete next[SIZES_KEY]
    return next
  }

  const projectSize = strings(settings.nozzle_diameter)[0] ?? '0.4'
  const slotCount = Math.max(sizes.length, strings(settings.filament_settings_id).length)
  return {
    ...settings,
    [MODE_KEY]: '1',
    [SIZES_KEY]: Array.from({ length: slotCount }, (_, slot) => {
      const size = sizes[slot]
      return typeof size === 'number' ? String(size) : projectSize
    })
  }
}

/** {@link applyNozzleSizesToProjectSettings} over the serialized document; unreadable JSON is returned as it came. */
export function applyNozzleSizesToProjectSettingsJson(
  json: string,
  filaments: ReadonlyArray<{ nozzleDiameter?: number | null }>
): string {
  const sizes = filaments.map((filament) => filament.nozzleDiameter)
  if (sizes.every((size) => size === undefined)) return json
  try {
    return JSON.stringify(applyNozzleSizesToProjectSettings(JSON.parse(json) as ProjectSettings, sizes))
  } catch {
    return json
  }
}

/** The project's nozzle size per filament slot, or null when it uses one size throughout. */
export function readProjectNozzleSizes(settings: ProjectSettings): string[] | null {
  if (!['1', 'true'].includes(strings(settings[MODE_KEY])[0] ?? '')) return null
  const sizes = strings(settings[SIZES_KEY])
  return sizes.length > 0 ? sizes : null
}

/** The size whose layers every mixed print is sliced on, fitted or not (`layer_grid_nozzle_diameter`). */
const GRID_NOZZLE = 0.2

/**
 * The layer height the engine really lays down, which is what the prime tower is sized by. Mixed sizes
 * slice in thin steps that a wider nozzle merges back into full layers; one material whose nozzle
 * cannot merge that far keeps the thin steps, and the tower grows with the number of layers.
 *
 * Judged over every material of the project, where BambuStudio looks at the plate's own, so a plate
 * that leaves the fine nozzle out is drawn with a slightly larger tower than it gets.
 */
export function purgeLayerHeight(settings: ProjectSettings, layerHeight: number): number {
  const sizes = readProjectNozzleSizes(settings)
  const projectNozzle = Number.parseFloat(strings(settings.nozzle_diameter)[0] ?? '')
  if (!sizes || !(projectNozzle > 0)) return layerHeight

  const step = layerHeight / Math.max(1, Math.round(projectNozzle / GRID_NOZZLE))
  const mergesFully = (size: string): boolean => {
    const nozzle = Number.parseFloat(size)
    return !(nozzle > 0) || mergedSteps(nozzle, step) * step >= layerHeight - 1e-4
  }
  return sizes.every(mergesFully) ? layerHeight : step
}

/** How many thin steps a nozzle prints as one layer, within the 20% to 70% of its size it can extrude. */
function mergedSteps(nozzle: number, step: number): number {
  const thinnest = 0.2 * nozzle - 1e-4
  const thickest = 0.7 * nozzle + 1e-4
  let steps = Math.max(1, Math.round(nozzle / GRID_NOZZLE), Math.ceil(thinnest / step))
  while (steps > 1 && steps * step > thickest) steps -= 1
  return steps * step < thinnest ? 1 : steps
}

/** The oldest engine that can mix sizes on the machine a project targets; null when that machine cannot. */
export function projectMixedNozzleMinEngine(settings: ProjectSettings): string | null {
  const model = canonicalBambuModelKey(strings(settings.printer_model)[0] ?? strings(settings.printer_settings_id)[0])
  return model === null ? null : mixedNozzleMinEngineVersion(model)
}

/**
 * The nozzles to tell the engine are installed, flat and in extruder order. A size the engine is not
 * told about is silently printed with another nozzle, so every size in `sizes` must appear.
 */
export function assumedInstalledNozzleSizes(settings: ProjectSettings, sizes: readonly string[]): string[] {
  const projectSize = strings(settings.nozzle_diameter)[0] ?? '0.4'
  const distinct = [...new Set(sizes)]
  const capacities = strings(settings.extruder_max_nozzle_count).map(Number)

  if (capacities.length <= 1) {
    // One extruder with a rack. Each filament gets its own hotend while they last, every size first,
    // and the rest of the rack holds the project's size.
    const repeats = sizes.filter((size, slot) => sizes.indexOf(size) !== slot)
    const wanted = [...distinct, ...repeats]
    const capacity = Math.max(capacities[0] || 1, distinct.length)
    return Array.from({ length: capacity }, (_, hotend) => wanted[hotend] ?? projectSize)
  }

  // One nozzle per extruder: the size of the filaments sent there, or the next size in use.
  const extruders = strings(settings.filament_map).map(Number)
  const isManual = strings(settings.filament_map_mode)[0] === 'Manual'
  return capacities.map((_, index) => {
    const assignedSlot = isManual ? extruders.indexOf(index + 1) : -1
    return sizes[assignedSlot] ?? distinct[index] ?? distinct[0] ?? projectSize
  })
}

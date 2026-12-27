/**
 * The record a project keeps of which nozzles its printer has installed.
 *
 * BambuStudio 2.9 writes the nozzle counts twice: `extruder_nozzle_stats` for older versions, and
 * `extruder_nozzle_stats_new`, which it reads first. It also lists every installed nozzle in four
 * flat arrays. Both describe ONE printer, so a project moved to another must not keep them.
 */
import { canonicalBambuModelKey } from '../bambu-model-keys.js'
import { mixedNozzleMinEngineVersion } from '../printer-capabilities.js'

type ProjectSettings = Record<string, unknown>

const STATS_KEY = 'extruder_nozzle_stats'
const NEWER_STATS_KEY = 'extruder_nozzle_stats_new'

const INSTALLED_NOZZLE_KEYS = [
  'extruder_nozzle_count',
  'extruder_nozzle_volume_type',
  'extruder_nozzle_diameter',
  'extruder_nozzle_slot'
]

/** The flow of each extruder's nozzle, by the engine's names. */
const FLOWS_KEY = 'nozzle_volume_type'

const MIXED_SIZE_KEYS = ['multi_nozzle_diameter_mode', 'filament_diameter_map']

/**
 * Write the nozzle counts per extruder. The newer copy is only updated where a project already has
 * one: without it every version reads the older key.
 */
export function setExtruderNozzleStats(record: ProjectSettings, stats: string[]): void {
  record[STATS_KEY] = stats
  if (NEWER_STATS_KEY in record) record[NEWER_STATS_KEY] = [...stats]
}

/** The nozzle counts per extruder, from the copy BambuStudio itself would read. */
export function readExtruderNozzleStats(record: ProjectSettings): string[] {
  for (const value of [record[NEWER_STATS_KEY], record[STATS_KEY]]) {
    if (Array.isArray(value) && value.length > 0) return value.map(String)
  }
  return []
}

/**
 * Drop the flat list of installed nozzles, so the engine works it out from the printer. Changes the
 * record in place.
 */
export function clearInstalledNozzleList(record: ProjectSettings): void {
  for (const key of INSTALLED_NOZZLE_KEYS) delete record[key]
}

/**
 * Drop what described the previous printer's nozzles after a project moved to another model. The
 * engine works the layout out again from the new printer. Returns the same record, changed in place.
 */
export function clearPreviousNozzleLayout(record: ProjectSettings, previousModel: unknown): ProjectSettings {
  const model = canonicalBambuModelKey(firstText(record.printer_model))
  const previous = canonicalBambuModelKey(firstText(previousModel))
  if (model !== null && model === previous) return record

  clearInstalledNozzleList(record)
  delete record[NEWER_STATS_KEY]
  // Only when it is known to be another printer's: the counts cannot be worked out from a project alone.
  if (previous !== null) delete record[STATS_KEY]
  if (model === null || mixedNozzleMinEngineVersion(model) === null) {
    for (const key of MIXED_SIZE_KEYS) delete record[key]
  }
  return record
}

/**
 * Put the nozzle flows (`nozzle_volume_type`) back to the machine's own default when a project moves
 * to another printer, as BambuStudio does: the flows a project states count for its own printer model
 * and, without a nozzle rack, for the nozzle size they were chosen at. Changes the record in place.
 *
 * Where the preset lists different hotends on one extruder (an H3C has a TPU285 one among its
 * nine) no single name is right, so the key is dropped and the engine works it out.
 *
 * @param previous The project before it was moved. The record already describes the new machine.
 */
export function resetNozzleFlowsForNewPrinter(record: ProjectSettings, previous: ProjectSettings): void {
  if (!(FLOWS_KEY in record)) return
  const capacities = textList(record.extruder_max_nozzle_count).map(Number)
  const sameModel = canonicalBambuModelKey(firstText(record.printer_model)) === canonicalBambuModelKey(firstText(previous.printer_model))
  const sameSize = capacities.some((capacity) => capacity > 1)
    || Number(textList(record.nozzle_diameter)[0]) === Number(textList(previous.nozzle_diameter)[0])
  if (sameModel && sameSize) return

  const extruderCount = textList(record.nozzle_diameter).length
  const defaults = textList(record.default_nozzle_volume_type)
  const flows = Array.from({ length: extruderCount }, (_unused, extruder) => defaultFlow(defaults, capacities, extruderCount, extruder))
  if (flows.length > 0 && flows.every((flow) => flow !== null)) record[FLOWS_KEY] = flows
  else delete record[FLOWS_KEY]
  clearInstalledNozzleList(record)
}

/**
 * One extruder's flow in a preset's `default_nozzle_volume_type`, which lists one entry per extruder
 * or one per nozzle slot (`default_nozzle_volume_slots` in `PrintConfig.cpp`). Null when its slots differ.
 */
function defaultFlow(defaults: string[], capacities: number[], extruderCount: number, extruder: number): string | null {
  if (defaults.length === 0) return 'Standard'
  if (defaults.length <= extruderCount) return defaults[Math.min(extruder, defaults.length - 1)]!
  const slotCounts = Array.from({ length: extruderCount }, (_unused, index) => Math.max(1, capacities[index] || 1))
  if (slotCounts.reduce((sum, count) => sum + count, 0) !== defaults.length) return 'Standard'
  const start = slotCounts.slice(0, extruder).reduce((sum, count) => sum + count, 0)
  const slots = new Set(defaults.slice(start, start + slotCounts[extruder]!))
  return slots.size === 1 ? [...slots][0]! : null
}

function textList(value: unknown): string[] {
  return [value].flat().filter((entry): entry is string => typeof entry === 'string')
}

function firstText(value: unknown): string | undefined {
  const [first] = [value].flat()
  return typeof first === 'string' ? first : undefined
}

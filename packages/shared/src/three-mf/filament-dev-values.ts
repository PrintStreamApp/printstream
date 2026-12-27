/**
 * The drying settings a project stores joined end to end, with a different number of values per
 * filament (BambuStudio's `filament_dev_options`).
 *
 * An AMS drying temperature has one value per kind of AMS, so neither the filament count nor the
 * variant rule says which values belong to which slot. BambuStudio 2.9.2 records the split in
 * `filament_dev_value_count`, as `"<key>:<count of slot 1>,<count of slot 2>"`. Older projects
 * carry no counts and only an even split can be read from them.
 *
 * The values and their counts must always be rewritten together: stale counts hand one material's
 * drying temperature to another, and make BambuStudio mark every slot as modified.
 */

/** The project key that records how many values each filament owns, per option. */
export const FILAMENT_DEV_VALUE_COUNT_KEY = 'filament_dev_value_count'

const FILAMENT_DEV_KEYS: readonly string[] = [
  'filament_dev_ams_drying_ams_limitations',
  'filament_dev_ams_drying_temperature',
  'filament_dev_ams_drying_time',
  'filament_dev_ams_drying_heat_distortion_temperature',
  'filament_dev_chamber_drying_bed_temperature',
  'filament_dev_chamber_drying_time',
  'filament_dev_drying_softening_temperature',
  'filament_dev_drying_cooling_temperature'
]

/** Whether a key is owned by this module, so a per-slot or per-variant rewrite must skip it. */
export function isFilamentDevValueKey(key: string): boolean {
  return key === FILAMENT_DEV_VALUE_COUNT_KEY || FILAMENT_DEV_KEYS.includes(key)
}

/** Where one slot of the new filament list takes its values from. */
export interface FilamentDevValueSlot {
  /** The slot it came from, or null when that slot held another material. */
  sourceSlot: number | null
  /** The preset to take values from instead, when the slot's material was resolved to one. */
  preset?: Record<string, unknown> | null
  /** Options the user changed in this project, which a preset must not overwrite. */
  keptKeys?: ReadonlySet<string>
}

/** The saved counts per option. Anything malformed is left out, as BambuStudio does. */
function readSavedCounts(record: Record<string, unknown>): Map<string, number[]> {
  const counts = new Map<string, number[]>()
  const entries = record[FILAMENT_DEV_VALUE_COUNT_KEY]
  if (!Array.isArray(entries)) return counts

  for (const entry of entries) {
    const match = /^([a-z_]+):(\d+(?:,\d+)*)$/.exec(String(entry))
    if (!match) continue
    const perSlot = match[2]!.split(',').map(Number)
    if (perSlot.every((count) => count > 0)) counts.set(match[1]!, perSlot)
  }
  return counts
}

/** Cut a joined list into one block per slot, or null when nothing says where the cuts go. */
function splitBySlot(joined: readonly unknown[], saved: readonly number[] | undefined, slotCount: number): unknown[][] | null {
  const total = saved?.reduce((sum, count) => sum + count, 0)
  const usable = saved?.length === slotCount && total === joined.length
  if (!usable && (joined.length === 0 || joined.length % slotCount !== 0)) return null

  const counts = usable ? saved : Array.from({ length: slotCount }, () => joined.length / slotCount)
  let offset = 0
  return counts.map((count) => {
    const block = joined.slice(offset, offset + count)
    offset += count
    return block
  })
}

/** A preset's own values for an option, or null when it does not set any. */
function presetValues(slot: FilamentDevValueSlot, key: string): unknown[] | null {
  if (!slot.preset || slot.keptKeys?.has(key)) return null
  const value = slot.preset[key]
  const values = Array.isArray(value) ? value : typeof value === 'string' && value !== '' ? [value] : []
  return values.length > 0 ? values.map(String) : null
}

/**
 * Rewrite the joined drying settings in place for a new filament list.
 *
 * An option one of the slots has no values for is removed. BambuStudio then reads its default,
 * which is safer than one material's temperature under another's name. Counts are only written to a
 * project that already had them, so a file made for an older BambuStudio gains no unknown key.
 *
 * @param oldSlotCount How many filaments the stored values describe.
 */
export function rewriteFilamentDevValues(
  record: Record<string, unknown>,
  oldSlotCount: number,
  slots: readonly FilamentDevValueSlot[]
): void {
  const unchanged = slots.length === oldSlotCount
    && slots.every((slot, index) => slot.sourceSlot === index && !slot.preset)
  if (unchanged || oldSlotCount === 0) return

  const savedCounts = readSavedCounts(record)
  const nextCounts: string[] = []
  for (const key of FILAMENT_DEV_KEYS) {
    const joined = record[key]
    if (!Array.isArray(joined)) continue

    const stored = splitBySlot(joined, savedCounts.get(key), oldSlotCount)
    const blocks = slots.map((slot) =>
      presetValues(slot, key) ?? (slot.sourceSlot == null ? null : stored?.[slot.sourceSlot] ?? null))
    if (blocks.some((block) => block == null || block.length === 0)) {
      delete record[key]
      continue
    }
    record[key] = blocks.flat()
    nextCounts.push(`${key}:${blocks.map((block) => block!.length).join(',')}`)
  }

  if (!(FILAMENT_DEV_VALUE_COUNT_KEY in record)) return
  if (nextCounts.length > 0) record[FILAMENT_DEV_VALUE_COUNT_KEY] = nextCounts
  else delete record[FILAMENT_DEV_VALUE_COUNT_KEY]
}

/** Forget the saved counts of options whose values were just written anew at another length. */
export function dropFilamentDevValueCounts(record: Record<string, unknown>, keys: readonly string[]): void {
  const entries = record[FILAMENT_DEV_VALUE_COUNT_KEY]
  if (!Array.isArray(entries)) return
  const kept = entries.filter((entry) => !keys.includes(String(entry).split(':')[0]!))
  if (kept.length === entries.length) return
  if (kept.length > 0) record[FILAMENT_DEV_VALUE_COUNT_KEY] = kept
  else delete record[FILAMENT_DEV_VALUE_COUNT_KEY]
}

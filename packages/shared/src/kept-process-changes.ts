/**
 * Which of a project's process settings move onto another printer's process, and with what values.
 *
 * Follows BambuStudio's `compute_process_switch_keep_keys` and `merge_process_to_new_preset`
 * (`CLIUtils.cpp`). A project records only the NAMES of changed settings, so for a setting with one
 * value per nozzle variant the old preset decides which of them the user really changed. The others
 * belong to the old printer and stay behind.
 */
import { PRINT_PRESET_OPTIONS } from './generated/preset-options.generated.js'
import { processConfigValuesEqual, processSettingsCatalog } from './process-settings.js'
import { layProcessOverrideOnto, readProcessVariantLayout, type ProcessVariantLayout } from './process-variant-layout.js'
import { extractChangedFromSystemKeys } from './three-mf-project-config.js'
import { isPrintVariantOption } from './variant-options.js'

type Settings = Record<string, unknown>

/** Settings that say which preset is in use, or how its columns are laid out, not how to print. */
const PRESET_BOOKKEEPING_KEYS = new Set([
  'compatible_printers', 'print_settings_id', 'inherits', 'print_extruder_id', 'print_extruder_variant'
])

/**
 * Kept whether or not the user changed them: the models are arranged around a tower of this size, and
 * another printer's larger one could stand in them.
 */
const ALWAYS_KEPT_PROCESS_KEYS = ['prime_tower_width', 'prime_tower_brim_width']

/**
 * @param written the project with the new printer and process already in it, whose columns the result uses
 * @param project the project as it was, for the changes and the layout they were made in
 * @param replaced the old process preset, or null when unknown: then every recorded value counts as changed
 * @returns the values to write over `written`
 */
export function keptProcessChanges(written: Settings, project: Settings, replaced: Settings | null): Record<string, string | string[]> {
  const keys = new Set([...extractChangedFromSystemKeys(project.different_settings_to_system, 0, (key) => PRINT_PRESET_OPTIONS.has(key)), ...ALWAYS_KEPT_PROCESS_KEYS])
  const kept: Record<string, string | string[]> = {}
  for (const key of keys) {
    const value = project[key]
    if (PRESET_BOOKKEEPING_KEYS.has(key) || !PRINT_PRESET_OPTIONS.has(key)) continue
    if (typeof value === 'string') kept[key] = keptValue(key, value, written, project, replaced)
    else if (Array.isArray(value)) kept[key] = keptValue(key, value.map(String), written, project, replaced)
  }
  return kept
}

/** What BambuStudio reads a file without nozzle types as. */
const BEFORE_NOZZLE_TYPES: ProcessVariantLayout = { print_extruder_variant: ['Direct Drive Standard'], print_extruder_id: ['1'] }

function keptValue(key: string, value: string | string[], written: Settings, project: Settings, replaced: Settings | null): string | string[] {
  const target = readProcessVariantLayout(written)
  const preset = written[key]
  const isPerColumn = isPrintVariantOption(key) && target !== null
    && Array.isArray(preset) && preset.length === target.print_extruder_id.length
  if (!isPerColumn) {
    return Array.isArray(value) && isPrintVariantOption(key)
      ? layProcessOverrideOnto(value, readProcessVariantLayout(project), written, key)
      : value
  }

  const values = Array.isArray(value) ? value : [value]
  const declared = readProcessVariantLayout(project)
  const source = values.length === declared?.print_extruder_id.length ? declared : values.length === 1 ? BEFORE_NOZZLE_TYPES : null
  if (!source) return layProcessOverrideOnto(values, declared, written, key)

  const option = processSettingsCatalog.options[key]
  const isChanged = (column: number): boolean => {
    const before = valueInColumn(replaced, key, source, column)
    return before === undefined || !processConfigValuesEqual(before, values[column], option)
  }
  return target.print_extruder_id.map((_id, row) => {
    const column = sourceColumn(source, target, row)
    return column !== null && isChanged(column) ? values[column]! : String(preset[row])
  })
}

/** What `record` holds for one column of `layout`, matched by nozzle type because the two may differ in columns. */
function valueInColumn(record: Settings | null, key: string, layout: ProcessVariantLayout, column: number): string | undefined {
  const value = record?.[key]
  if (typeof value === 'string') return value
  if (!record || !Array.isArray(value)) return undefined
  if (value.length === 1) return String(value[0])
  const own = readProcessVariantLayout(record)
  const at = own?.print_extruder_id.length === value.length ? sourceColumn(own, layout, column) : null
  return at === null ? undefined : String(value[at])
}

/**
 * The project column a new printer's column takes its value from: the same nozzle type on the same
 * extruder when both printers have several extruders, else the same nozzle type anywhere, with the
 * old printer's main extruder first (`compute_variant_index_by_name`).
 */
function sourceColumn(source: ProcessVariantLayout, target: ProcessVariantLayout, row: number): number | null {
  const sameType = source.print_extruder_variant.flatMap((variant, column) => variant === target.print_extruder_variant[row] ? [column] : [])
  const hasSeveral = (ids: readonly string[]): boolean => new Set(ids).size > 1
  if (hasSeveral(source.print_extruder_id) && hasSeveral(target.print_extruder_id)) {
    return sameType.find((column) => source.print_extruder_id[column] === target.print_extruder_id[row]) ?? null
  }
  const onMainExtruder = sameType.find((column) => source.print_extruder_id[column] === (source.master_extruder_id ?? '1'))
  return onMainExtruder ?? sameType[0] ?? null
}

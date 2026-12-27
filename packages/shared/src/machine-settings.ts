/**
 * The MACHINE (printer) settings catalog and its helpers.
 *
 * Thin by design: a machine preset has no project-embedded counterpart the way filament and process
 * presets do (a 3MF embeds those but only NAMES its printer), so there is no baseline-vs-embedded
 * diffing here: the resolved preset is the baseline. Everything else reuses the process catalog's
 * types and comparators, which is why the generated catalog is typed `ProcessSettingsCatalog`.
 *
 * What this module OWNS beyond the catalog re-export is the COLUMN model: over half the machine
 * options are vectors, and a vector's elements mean different things depending on which page the
 * option sits on. Collapsing them to element 0 (what `createProcessConfigAccessor` does, and what
 * the process dialog therefore does) silently edits one element of a preset that holds several.
 * See {@link machineColumnsForPage}. The non-catalog rectangular bed editor lives separately in
 * `machine-build-volume.ts`; keeping polygon policy out of this page/column module avoids another
 * responsibility accumulating here.
 *
 * Counterpart: `scripts/dev/generate-machine-settings.mjs`, which produces the generated catalog
 * from BambuStudio's TabPrinter layout + PrintConfig.cpp metadata, and
 * `apps/web/src/components/settings/MachineSettingsDialog.tsx`, which renders these columns.
 */
import { machineSettingsCatalog } from './generated/machine-settings.generated.js'
import { text, type LocalizedText } from './messages/catalogs.js'
import { createProcessConfigAccessor, diffProcessConfig, printerDetectsClumping, type ProcessConfig, type ProcessConfigValue } from './process-settings.js'
import { PRINTER_OPTIONS_WITH_SILENT_VARIANT, PRINTER_OPTIONS_WITH_VARIANT } from './variant-options.js'

export { machineSettingsCatalog }

const AMS_TIME_KEYS = Object.keys(machineSettingsCatalog.options).filter((key) => /^ams_filament_(un)?load_time_/.test(key))

/**
 * Whether a printer setting applies to the printer being edited (BambuStudio's
 * `TabPrinter::toggle_options`).
 *
 * A printer that times each AMS separately shows those times in place of the single pair. Which ones
 * it has is read from the preset's own values: BambuStudio also has a per-model list, but it names
 * the same units.
 */
export function isMachineSettingVisible(key: string, config: ProcessConfig): boolean {
  if (key === 'wrapping_detection_gcode') return printerDetectsClumping(String(config.printer_model ?? ''))

  const c = createProcessConfigAccessor(config)
  const timesEachAms = AMS_TIME_KEYS.some((amsKey) => c.num(amsKey) > 0)
  if (key === 'machine_load_filament_time' || key === 'machine_unload_filament_time') return !timesEachAms
  if (key === 'default_ams_type' || AMS_TIME_KEYS.includes(key)) return timesEachAms
  return true
}

/**
 * Values that differ from the preset baseline, compared through the CATALOG option so a value
 * spelled differently but meaning the same (percent suffixes, numeric formatting) is not reported
 * as changed. Same rule as the process and filament diffs.
 */
export function diffMachineConfig(base: ProcessConfig, edited: ProcessConfig): ProcessConfig {
  return diffProcessConfig(base, edited, machineSettingsCatalog)
}

/**
 * The preset body to persist for an edited machine.
 *
 * Built over the RESOLVED config rather than the editor's own, because most edits come from the
 * catalog's options and the rectangular printable area comes from one focused bespoke dialog.
 * BambuStudio carries more non-catalog values we do not edit, including exclusion zones, custom
 * bed asset paths and model/variant identity. A save assembled from editable keys alone would drop
 * them, so the resolved config remains the base and the user's actual diffs are laid over it.
 *
 * `type` is stamped because `parseProfileJson` reads it to route the preset into the machine
 * collection; the API re-derives and re-validates it either way. A new preset copied from a
 * built-in should inherit from THAT preset, not from the built-in's own parent. Otherwise the new
 * preset opens with the source preset's inherited differences already emphasized as if they were
 * authored here.
 */
export function buildMachinePresetConfig(input: {
  /** The preset exactly as `/profiles/resolve-machine` returned it, non-catalog keys included. */
  resolved: ProcessConfig
  /** The preset baseline the editor started from (resolved + catalog defaults). */
  baseline: ProcessConfig
  /** The edited config. */
  edited: ProcessConfig
  name: string
  /** Built-in preset this newly copied preset derives from; omitted when updating an existing one. */
  inheritFrom?: string
}): ProcessConfig {
  const saved: ProcessConfig = {
    ...input.resolved,
    ...diffMachineConfig(input.baseline, input.edited),
    name: input.name,
    type: 'machine'
  }
  if (input.inheritFrom) saved.inherits = input.inheritFrom
  // A focused non-catalog editor can intentionally remove a resolved field (custom bed assets are
  // the first one). Absence from the live edited config is the deletion marker; without this pass
  // spreading the resolved base resurrects the value during every save.
  for (const key of Object.keys(input.baseline)) {
    if (!(key in input.edited)) delete saved[key]
  }
  return saved
}

/** Catalog page ids whose vector options carry a per-column meaning. */
const EXTRUDER_PAGE_ID = 'extruder'
const MOTION_ABILITY_PAGE_ID = 'motion-ability'

/**
 * One editable element of a machine option.
 *
 * `label` is set only when the option really has more than one column: BambuStudio names its
 * extruder page "Extruder" (no number) on a single-extruder machine and only draws the
 * Normal/Silent legend in silent mode, so a lone column carries no label either.
 */
export interface MachineSettingColumn {
  /** Index into the option's vector; 0 for a scalar. */
  index: number
  /** Column name ("Extruder 2", "Silent") as catalog text, or undefined when the option has a single column. */
  label?: LocalizedText
}

const SINGLE_COLUMN: readonly MachineSettingColumn[] = [{ index: 0 }]

/**
 * How many extruders the preset describes.
 *
 * BambuStudio derives this from `nozzle_diameter`'s length and nothing else
 * (`TabPrinter::build_unregular_pages`: `m_extruders_count = nozzle_diameter->values.size()`),
 * so a preset whose other per-extruder vectors are shorter still has this many extruders: the
 * short ones are simply un-resized, which is why {@link machineColumnValue} falls back rather
 * than reporting a missing column.
 */
export function machineExtruderCount(config: ProcessConfig): number {
  const value = config.nozzle_diameter
  return Array.isArray(value) && value.length > 0 ? value.length : 1
}

/**
 * Whether the preset's motion limits carry a second (Silent mode) column.
 *
 * Mirrors `TabPrinter::build_kinematics_page`, which appends the option a second time at index 1
 * only when `m_use_silent_mode`, itself just `m_config->opt_bool("silent_mode")`. With silent
 * mode off the machine never reads element 1, so offering it would invite an edit that does
 * nothing.
 */
export function machineSupportsSilentMode(config: ProcessConfig): boolean {
  const value = config.silent_mode
  const scalar = Array.isArray(value) ? value[0] : value
  return scalar === '1' || scalar === 'true'
}

/**
 * The columns to render for `key` on `pageId`.
 *
 * A machine vector's elements are indexed by DIFFERENT things per page, which is the whole reason
 * this is page-driven rather than a property of the option:
 * - Extruder page, one element per extruder (`nozzle_diameter`, `retraction_length`,
 *   `extruder_offset`, ...). BambuStudio builds one page per extruder and passes the extruder index
 *   to every `append_single_option_line`.
 * - Motion ability page: element 0 is Normal mode and element 1 is Silent mode, NOT extruders
 *   (`append_option_line` appends index 1 behind `m_use_silent_mode`).
 * - Everywhere else: element 0 only. `thumbnail_size` is a vector but its Basic information line is
 *   an `append_single_option_line` with no index, so BambuStudio shows the first element alone.
 *
 * A non-vector option always gets the single unlabelled column, whatever page it is on.
 *
 * Per-nozzle-type options are NOT indexed by extruder: `retraction_length` and its siblings hold one
 * value per `printer_extruder_variant` row and the motion limits two per row (Bambu's
 * `printer_options_with_variant_1` / `_2`). An X2D stores 6 retraction rows, so "element 1" is the
 * left nozzle's High Flow row, not the Bowden nozzle. Those columns point at the row Bambu Studio
 * shows for that extruder ({@link machineVariantRow}); without a readable layout they keep the
 * plain index, which is right for a preset that stores one value per extruder.
 */
export function machineColumnsForPage(
  key: string,
  pageId: string,
  config: ProcessConfig
): readonly MachineSettingColumn[] {
  if (!machineSettingsCatalog.options[key]?.vector) return SINGLE_COLUMN
  if (pageId === EXTRUDER_PAGE_ID) {
    const count = machineExtruderCount(config)
    const element = (extruder: number): number => (PRINTER_OPTIONS_WITH_VARIANT.has(key) ? machineVariantRow(config, extruder) ?? extruder : extruder)
    if (count <= 1) return [{ index: element(0) }]
    return Array.from({ length: count }, (_entry, extruder) => ({
      index: element(extruder),
      label: text('machine.settings.column-extruder', { number: extruder + 1 })
    }))
  }
  if (pageId === MOTION_ABILITY_PAGE_ID) {
    // Studio's "Speed limitation" page reads the first extruder's row, Normal then Silent.
    const row = PRINTER_OPTIONS_WITH_SILENT_VARIANT.has(key) ? machineVariantRow(config, 0) ?? 0 : 0
    if (!machineSupportsSilentMode(config)) return [{ index: row * 2 }]
    return [{ index: row * 2, label: text('machine.settings.column-normal') }, { index: row * 2 + 1, label: text('machine.settings.column-silent') }]
  }
  return SINGLE_COLUMN
}

/**
 * The `printer_extruder_variant` row Bambu Studio edits for one extruder, or null when the config
 * declares no usable layout.
 *
 * Mirrors `DynamicPrintConfig::get_index_for_extruder`: the row whose extruder id is `extruder + 1`
 * and whose variant name is the extruder's type plus its nozzle flow type ("Bowden Standard"). The
 * flow type is the installed one (`nozzle_volume_type`) when known, else the preset default; Hybrid
 * reads as Standard, as Studio maps it.
 */
export function machineVariantRow(config: ProcessConfig, extruder: number): number | null {
  const variants = config.printer_extruder_variant
  const ids = config.printer_extruder_id
  if (!Array.isArray(variants) || !Array.isArray(ids) || variants.length === 0 || variants.length !== ids.length) return null
  const extruderType = vectorAt(config.extruder_type, extruder)
  const installed = vectorAt(config.nozzle_volume_type, extruder)
  const volume = installed ?? vectorAt(config.default_nozzle_volume_type, extruder)
  if (!extruderType || !volume) return null
  const wanted = `${extruderType} ${volume === 'Hybrid' ? 'Standard' : volume}`
  const row = variants.findIndex((variant, index) => variant === wanted && ids[index] === String(extruder + 1))
  return row >= 0 ? row : null
}

function vectorAt(value: ProcessConfigValue | undefined, index: number): string | null {
  if (Array.isArray(value)) return value[index] ?? null
  return typeof value === 'string' && index === 0 ? value : null
}

/**
 * The value in one column, falling back to element 0 for a vector shorter than the extruder count.
 *
 * The fallback is not cosmetic: presets routinely carry a single-element `retraction_length` on a
 * machine whose `nozzle_diameter` has two, because BambuStudio resizes those vectors lazily. Showing
 * a blank there would read as "this extruder has no retraction".
 */
export function machineColumnValue(value: ProcessConfigValue | undefined, index: number): string {
  if (value === undefined) return ''
  if (!Array.isArray(value)) return value
  return value[index] ?? value[0] ?? ''
}

/**
 * `value` with one column replaced, widened to cover `index` if it was shorter.
 *
 * Widening repeats element 0 rather than padding with blanks, matching the fallback
 * {@link machineColumnValue} displays, otherwise editing extruder 2 of a one-element vector would
 * write an empty string into extruder 1's slot, which the engine reads as a missing value.
 * A scalar stays scalar when column 0 is edited, so a preset that never had a vector here does not
 * grow one.
 */
export function setMachineColumnValue(
  value: ProcessConfigValue | undefined,
  index: number,
  next: string
): ProcessConfigValue {
  if (index === 0 && !Array.isArray(value)) return next
  const base = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const filler = base[0] ?? ''
  const widened = Array.from({ length: Math.max(base.length, index + 1) }, (_entry, position) => base[position] ?? filler)
  widened[index] = next
  return widened
}

/**
 * Bambu-faithful process (quality) settings contracts and logic.
 *
 * This module owns the typed catalog (generated from BambuStudio's
 * `PrintConfig.cpp` + `TabPrint::build()`), the value accessor, the conditional
 * show/enable engine (a faithful translation of
 * `ConfigManipulation::toggle_print_fff_options`), and the value-coercion
 * validation (a translation of the deterministic clamps in
 * `ConfigManipulation::update_print_fff_config`). The web editor renders the
 * catalog; the API persists/merges the resulting overrides.
 *
 * Config values use BambuStudio's serialized form: scalars are strings
 * ("0.2", "20%", enum keys, "1"/"0" booleans) and vector options are arrays
 * of those strings. Overrides carry only the keys the user changed.
 */
import { compareBambuVersions } from './bambu-file-version.js'
import type { SettingsBaselineOrigin } from './settings-baseline.js'
import { z } from 'zod'
import { firstErrorRecord } from './first-error-record.js'
import { text, type LocalizedText } from './messages/localized-text.js'
import { alignProcessConfigToLayout, layProcessOverrideOnto } from './process-variant-layout.js'
import { ENGINE_OBJECT_PROCESS_KEYS, ENGINE_PART_PROCESS_KEYS } from './generated/process-setting-scopes.generated.js'
import { processSettingsCatalog } from './generated/process-settings.generated.js'

export type ProcessSettingType =
  | 'bool'
  | 'int'
  | 'float'
  | 'percent'
  | 'floatOrPercent'
  | 'enum'
  | 'string'
  | 'point'

export type ProcessSettingMode = 'simple' | 'advanced' | 'develop'

export interface ProcessSettingOption {
  type: ProcessSettingType
  label: string
  tooltip: string
  mode: ProcessSettingMode
  vector?: boolean
  sidetext?: string
  category?: string
  enumValues?: string[]
  enumLabels?: string[]
  min?: number
  max?: number
  default?: string
  guiType?: string
  fullWidth?: boolean
  isCode?: boolean
  height?: number
}

export interface ProcessSettingLine {
  label?: string
  keys: string[]
  fullWidth?: boolean
  code?: boolean
  height?: number
}

export interface ProcessSettingGroup {
  title: string
  lines: ProcessSettingLine[]
}

export interface ProcessSettingPage {
  id: string
  title: string
  groups: ProcessSettingGroup[]
}

export interface ProcessSettingsCatalog {
  pages: ProcessSettingPage[]
  options: Record<string, ProcessSettingOption>
}

export { processSettingsCatalog }

/**
 * Every recognized process-setting key (the catalog's options). Use this as an ALLOWLIST when
 * reading per-object/per-part overrides out of a 3MF's `model_settings.config`: a `<part>`/`<object>`
 * carries process settings (e.g. `sparse_infill_density`) intermixed with identity/placement metadata
 * (`name`, `extruder`, `source_object_id`, `source_offset_x`, `matrix`, …). Treating "everything that
 * isn't a known structural key" as a process override wrongly pulls that placement metadata in. Only
 * keys in this set are process overrides.
 */
export const PROCESS_SETTING_KEYS: ReadonlySet<string> = new Set(Object.keys(processSettingsCatalog.options))

/** True when `key` is a recognized process setting (vs. identity/placement part metadata). */
export function isProcessSettingKey(key: string): boolean {
  return PROCESS_SETTING_KEYS.has(key)
}

/** A serialized config value: a scalar string, or a vector of scalar strings. */
export type ProcessConfigValue = string | string[]
export type ProcessConfig = Record<string, ProcessConfigValue>

/** Sparse map of changed keys carried with a slice request or saved preset. */
export const processSettingOverridesSchema = firstErrorRecord(
  z.string().min(1),
  z.union([z.string(), z.array(z.string())])
)
export type ProcessSettingOverrides = z.infer<typeof processSettingOverridesSchema>

/**
 * Process settings whose int value is a 1-based PROJECT FILAMENT INDEX (0 = "Default", i.e. use
 * the object's own filament). Editors render these as a material picker.
 *
 * Enumerated explicitly rather than detected from the catalogue's `guiType`: BambuStudio marks
 * these `i_enum_open`, but it uses that same widget for plain numeric settings that ship preset
 * choices: `support_interface_top_layers` / `_bottom_layers` are LAYER COUNTS with enum values
 * 0..3. Keying the material picker off `i_enum_open` therefore rendered "Top interface layers"
 * as a material select, showing its default of 3 as "material 3" and letting a material choice
 * be written back as a layer count.
 */
export const FILAMENT_INDEX_PROCESS_KEYS: readonly string[] = [
  'support_filament',
  'support_interface_filament',
  'wall_filament',
  'sparse_infill_filament',
  'solid_infill_filament'
]

/** The settings one object may have of its own: every one the engine reads from an object. */
export const PER_OBJECT_PROCESS_KEYS: readonly string[] = ENGINE_OBJECT_PROCESS_KEYS

/**
 * The settings one PART may have of its own. Which of them a given part shows is
 * `ProcessVisibilityContext.partKind`'s to decide. Materials are left out: a part already has one, and
 * a setting that names a material by position is renumbered for objects but not for parts.
 */
export const PER_PART_PROCESS_KEYS: readonly string[] = ENGINE_PART_PROCESS_KEYS
  .filter((key) => !FILAMENT_INDEX_PROCESS_KEYS.includes(key))

/**
 * Write a value the way a 3MF stores it on an object, part or height range. The engine splits a list
 * of numbers at commas and a list of text at semicolons, and reads only the first entry of a list
 * written the other way.
 */
export function serializeProcessSettingValue(key: string, value: ProcessConfigValue): string {
  if (!Array.isArray(value)) return value
  const option = processSettingsCatalog.options[key]
  return value.join(option?.vector && option.type !== 'string' ? ',' : ';')
}

/** Undo {@link serializeProcessSettingValue}: a setting with one value per extruder becomes a list again. */
export function parseStoredProcessSettings(stored: ProcessSettingOverrides): ProcessSettingOverrides {
  return Object.fromEntries(Object.entries(stored).map(([key, value]) => {
    const option = processSettingsCatalog.options[key]
    const isList = typeof value === 'string' && option?.vector === true && option.type !== 'string'
    // Projects we saved before used a semicolon here.
    return [key, isList && /[,;]/.test(value) ? value.split(/[,;]/) : value]
  }))
}

/** Request body for resolving a process profile's base config for the editor. */
export const resolveProcessConfigRequestSchema = z.object({
  processProfileId: z.string().trim().min(1),
  targetId: z.string().trim().min(1).nullable().optional(),
  /**
   * Library file id of the source 3MF. Required when `processProfileId` is a
   * project-embedded (`project:`) profile, whose base config lives in the
   * project's `Metadata/project_settings.config` rather than an installed preset.
   */
  sourceFileId: z.string().trim().min(1).nullable().optional(),
  /** Which VERSION of that file, by its `uploadedAt`; omit for the current one. */
  sourceFileUploadedAt: z.string().trim().min(1).nullable().optional()
})
export type ResolveProcessConfigRequest = z.infer<typeof resolveProcessConfigRequestSchema>

/**
 * Response for `/profiles/resolve-process`. Carries two baselines so the editor can show
 * settings baked into a 3MF as modified/resettable:
 * - `config`: the profile's **effective** config (for a project 3MF this is its embedded,
 *   already-overridden config: the base the slicer merges further overrides onto).
 * - `baseConfig`: the **preset baseline** to reset toward, and the "changed HERE" diff source.
 *   Equal to `config` for installed presets; for a project 3MF it is the resolved system preset
 *   (when resolvable).
 * - `parentConfig`: the baseline preset's OWN parent, when it derives from one. Differences
 *   between it and `baseConfig` belong to the PRESET, not to the project.
 * - `overriddenKeys`: process keys the 3MF marks as changed from system
 *   (`different_settings_to_system`), used as an authoritative "modified" signal even when the
 *   baseline preset can't be resolved.
 */
export interface ResolveProcessConfigResponse {
  /** Selected leaf identity and native inheritance; inherited settings cannot supply its name. */
  preset?: { name: string; parentName: string | null }
  config: ProcessConfig
  baseConfig: ProcessConfig
  parentConfig?: ProcessConfig
  overriddenKeys: string[]
  /**
   * Whether native changed-key metadata was present. This record is measured against the native
   * parent/system baseline, not necessarily the selected custom leaf. It cannot authorize dropping
   * effective values or stand in for the project's value diff when the leaf baseline is known.
   */
  declaresOverrides?: boolean
  /**
   * Whether {@link baseConfig} is a REAL preset resolved for this slot, rather than a copy of
   * `config` standing in because the named preset is not installed here.
   *
   * The distinction cannot be recovered from the payload, a project that changed nothing and a
   * project whose preset went missing both send `baseConfig` deep-equal to `config`, and
   * conflating them is what put three un-resettable "changes" on every material of a stock project.
   * When true, a value diff is meaningful and is the modified marker (BambuStudio's
   * `dirty_options`). When false there is nothing to diff against, so {@link overriddenKeys} is the
   * only evidence of a change and is taken at its word. Absent means true, so a producer that
   * always resolves needs no change.
   */
  baselineResolved?: boolean
  /**
   * Which preset the returned `baseConfig` actually IS, when it is not the one that was asked for.
   * Absent means it is: see {@link SettingsBaselineOrigin}. The dialog turns this into the caveat
   * it shows; only the anonymous resolvers ever set it.
   */
  baselineOrigin?: SettingsBaselineOrigin
}

/** Machine-derived context that affects conditional visibility. */
export interface ProcessVisibilityContext {
  /** Bambu Lab vendor printer: hides manual jerk fields (firmware manages jerk). */
  isBBL: boolean
  /** Klipper flavor unlocks accel-to-decel and per-object exclusion. */
  gcodeFlavor: string
  /** Printer model id; gates the prime-tower settings only some machines use. */
  printerModel: string
  /** True for the global process preset (vs a per-object override). */
  isGlobalConfig: boolean
  /**
   * What a per-PART edit covers: only modifiers, only printed parts, or null for anything else (a
   * whole object, a height range, a mixed selection). Some settings mean something to only one.
   */
  partKind: 'modifier' | 'model' | null
  /** The slicing engine's version, for settings older ones ignore. Absent means not known. */
  engineVersion?: string | null
  /** The print's main nozzle size in mm, which no layer may be thicker than. Absent means not known. */
  nozzleDiameter?: string | null
  /** The print uses several nozzle sizes, so the engine picks some settings itself. */
  mixesNozzleSizes?: boolean
}

/** The first engine that prints a whole project's walls or infill in a material of their own. */
const PROJECT_FEATURE_MATERIALS_MIN_ENGINE = '2.9.1.70'

export const defaultProcessVisibilityContext: ProcessVisibilityContext = {
  isBBL: true,
  gcodeFlavor: 'marlin',
  printerModel: '',
  isGlobalConfig: true,
  partKind: null
}

const EPSILON = 1e-4

/** Authoritative InfillPattern serialized keys (PrintConfig.cpp s_keys_map_InfillPattern). */
const INFILL = {
  rectilinear: 'zig-zag',
  stars: 'tri-hexagon',
  cubic: 'cubic',
  grid: 'grid',
  alignedRectilinear: 'alignedrectilinear',
  gyroid: 'gyroid',
  honeycomb: 'honeycomb',
  lightning: 'lightning',
  threeDHoneycomb: '3dhoneycomb',
  adaptiveCubic: 'adaptivecubic',
  supportCubic: 'supportcubic',
  zigzag: 'zigzag',
  crossZag: 'crosszag',
  lockedZag: 'lockedzag',
  lattice2d: '2dlattice'
} as const

const SUPPORT_MULTILINE_PATTERNS = new Set<string>([
  INFILL.cubic, INFILL.grid, INFILL.rectilinear, INFILL.stars, INFILL.alignedRectilinear,
  INFILL.gyroid, INFILL.honeycomb, INFILL.lightning, INFILL.threeDHoneycomb,
  INFILL.adaptiveCubic, INFILL.supportCubic
])

/** The patterns conformal infill can bend to the outline (ConfigManipulation.cpp `is_conformal_pattern`). */
const CONFORMAL_INFILL_PATTERNS = new Set<string>([
  INFILL.zigzag, INFILL.crossZag, INFILL.lockedZag, INFILL.rectilinear, INFILL.alignedRectilinear
])

/** Infill patterns that shake a racked-hotend printer at high acceleration. */
const NOISY_INFILL_PATTERNS = new Set<string>([INFILL.threeDHoneycomb, INFILL.honeycomb, INFILL.gyroid])

/** Those patterns stay quiet up to this share of the default acceleration (GCode.cpp). */
const QUIET_INFILL_ACCELERATION_RATIO = 0.4

/** Whether a model treats each racked hotend as an extruder (BambuStudio's `handle_hotend_as_extruder`). */
function printerSwapsRackedHotends(printerModel: string): boolean {
  return /H3C|P3C/i.test(printerModel)
}

/**
 * Whether a model probes for filament clumped around the nozzle early in a print (BambuStudio's
 * `support_wrapping_detection` in `resources/printers`, which leaves out the X2D). Not the printer's own camera check, nor the
 * calibration of the probing position, which `printer-capabilities.ts` lists.
 */
export function printerDetectsClumping(printerModel: string): boolean {
  return /P2S|H2[CDS]/i.test(printerModel)
}

/** support_style enum keys grouped by support family (PrintConfig.cpp + toggle_options). */
const SUPPORT_STYLE_NORMAL = ['default', 'grid', 'snug']
const SUPPORT_STYLE_TREE = ['default', 'tree_slim', 'tree_strong', 'tree_hybrid', 'tree_organic']

function firstScalar(value: ProcessConfigValue | undefined): string {
  if (value === undefined) return ''
  return Array.isArray(value) ? (value[0] ?? '') : value
}

/** Typed accessor over a serialized process config. */
export interface ProcessConfigAccessor {
  has: (key: string) => boolean
  str: (key: string) => string
  num: (key: string) => number
  int: (key: string) => number
  bool: (key: string) => boolean
  percent: (key: string) => number
  isPercent: (key: string) => boolean
  enum: (key: string) => string
}

export function createProcessConfigAccessor(config: ProcessConfig): ProcessConfigAccessor {
  const raw = (key: string) => firstScalar(config[key])
  return {
    has: (key) => config[key] !== undefined,
    str: (key) => raw(key),
    num: (key) => {
      const n = Number.parseFloat(raw(key))
      return Number.isFinite(n) ? n : 0
    },
    int: (key) => {
      const n = Number.parseInt(raw(key), 10)
      return Number.isFinite(n) ? n : 0
    },
    bool: (key) => {
      const v = raw(key).toLowerCase()
      return v === '1' || v === 'true'
    },
    percent: (key) => {
      const n = Number.parseFloat(raw(key).replace('%', ''))
      return Number.isFinite(n) ? n : 0
    },
    isPercent: (key) => raw(key).includes('%'),
    enum: (key) => raw(key)
  }
}

/**
 * Overlays the resolved preset config on top of every catalog option's
 * PrintConfig default, returning the full effective config BambuStudio would
 * display. Preset values always win; only keys the preset leaves unset are
 * filled from `option.default`. This mirrors BambuStudio's model where a preset
 * stores only its overrides and the rest come from `FullPrintConfig` defaults,
 * so the editor shows real values instead of blanks for un-inherited keys.
 *
 * `catalog` defaults to the PROCESS catalog; the machine catalog passes its own
 * (see `applyMachineConfigDefaults`). Keys outside the catalog are carried through
 * untouched, that is what keeps a machine preset's non-catalog values
 * (`printable_area`, `bed_shape`, `printer_model`) alive across an edit-and-save.
 */
export function applyProcessConfigDefaults(
  config: ProcessConfig,
  catalog: ProcessSettingsCatalog = processSettingsCatalog
): ProcessConfig {
  const result: ProcessConfig = { ...config }
  for (const [key, option] of Object.entries(catalog.options)) {
    if (result[key] !== undefined) continue
    if (option.default !== undefined) result[key] = option.default
  }
  return result
}

/** Per-key field state derived from the conditional engine. */
export interface ProcessFieldState {
  /** Whether the line is rendered at all (BambuStudio toggle_line). */
  visible: boolean
  /** Whether the field accepts input (BambuStudio toggle_field). */
  enabled: boolean
}

export interface ProcessFieldStates {
  states: Map<string, ProcessFieldState>
  /** Keys whose enum option set is dynamically restricted (e.g. support_style). */
  enumRestrictions: Map<string, string[]>
}

function isTreeSupport(supportType: string): boolean {
  return supportType.includes('tree')
}

function isAutoSupport(supportType: string): boolean {
  return supportType.includes('auto')
}

/**
 * Faithful translation of ConfigManipulation::toggle_print_fff_options.
 * Returns, for every key it touches, whether its line is visible and whether
 * the field is enabled. Keys not touched default to visible + enabled.
 */
export function computeProcessFieldStates(
  config: ProcessConfig,
  context: ProcessVisibilityContext = defaultProcessVisibilityContext
): ProcessFieldStates {
  const c = createProcessConfigAccessor(config)
  const states = new Map<string, ProcessFieldState>()
  const enumRestrictions = new Map<string, string[]>()

  const get = (key: string): ProcessFieldState => {
    let s = states.get(key)
    if (!s) {
      s = { visible: true, enabled: true }
      states.set(key, s)
    }
    return s
  }
  const setLine = (key: string, visible: boolean) => { get(key).visible = visible }
  const setField = (key: string, enabled: boolean) => { get(key).enabled = enabled }

  const havePerimeters = c.int('wall_loops') > 0
  for (const el of ['ensure_vertical_shell_thickness', 'detect_thin_wall', 'detect_overhang_wall',
    'seam_position', 'seam_placement_away_from_overhangs', 'seam_embedded_headroom', 'seam_gap', 'wipe_speed', 'wall_sequence', 'outer_wall_line_width',
    'inner_wall_speed', 'outer_wall_speed', 'small_perimeter_speed', 'small_perimeter_threshold']) {
    setField(el, havePerimeters)
  }

  const seamPos = c.enum('seam_position')
  setLine('seam_placement_away_from_overhangs', seamPos === 'aligned' || seamPos === 'back')

  const haveInfill = c.percent('sparse_infill_density') > 0
  for (const el of ['sparse_infill_pattern', 'sparse_infill_anchor_max', 'infill_combination', 'minimum_sparse_infill_area', 'sparse_infill_filament', 'infill_shift_step',
    'infill_rotate_step', 'symmetric_infill_y_axis', 'sparse_infill_lattice_angle_1', 'sparse_infill_lattice_angle_2']) {
    setLine(el, haveInfill)
  }

  const pattern = c.enum('sparse_infill_pattern')
  const supportMultiline = SUPPORT_MULTILINE_PATTERNS.has(pattern)
  setLine('fill_multiline', haveInfill && supportMultiline)

  const hasInfillAnchors = haveInfill && c.num('sparse_infill_anchor_max') > 0
  setLine('sparse_infill_anchor', hasInfillAnchors)

  const isCrossZag = haveInfill && pattern === INFILL.crossZag
  const isLockedZig = haveInfill && pattern === INFILL.lockedZag
  for (const el of ['infill_instead_top_bottom_surfaces', 'skeleton_infill_density', 'skin_infill_density', 'infill_lock_depth', 'skin_infill_depth', 'skin_infill_line_width', 'skeleton_infill_line_width', 'locked_skin_infill_pattern', 'locked_skeleton_infill_pattern']) {
    setLine(el, isLockedZig)
  }

  const supportsConformal = haveInfill && CONFORMAL_INFILL_PATTERNS.has(pattern)
  setLine('conformal_infill', supportsConformal)
  for (const el of ['conformal_stagger', 'conformal_link_keep_layers', 'conformal_link_flip_layers', 'conformal_pole', 'conformal_ray_count', 'conformal_hub_radius']) {
    setLine(el, supportsConformal && c.bool('conformal_infill'))
  }

  const isZigZag = haveInfill && pattern === INFILL.zigzag
  setLine('infill_rotate_step', isZigZag)
  setLine('infill_shift_step', isCrossZag || isLockedZig)
  setLine('symmetric_infill_y_axis', isZigZag || isCrossZag || isLockedZig)

  const latticeOptions = haveInfill && pattern === INFILL.lattice2d
  for (const el of ['sparse_infill_lattice_angle_1', 'sparse_infill_lattice_angle_2']) setLine(el, latticeOptions)

  const hasSpiralVase = c.bool('spiral_mode')
  setLine('spiral_mode_smooth', hasSpiralVase)
  // BambuStudio asks which of the two to turn off. A part cannot hold spiral vase, so here the switch
  // is simply not offered, except to turn it off again.
  setField('periodic_modifier', !hasSpiralVase || c.bool('periodic_modifier'))
  setLine('spiral_mode_max_xy_smoothing', c.bool('spiral_mode_smooth'))
  setField('z_direction_outwall_speed_continuous', !hasSpiralVase)

  const hasTopSolidInfill = c.int('top_shell_layers') > 0
  const hasBottomSolidInfill = c.int('bottom_shell_layers') > 0
  const hasSolidInfill = hasTopSolidInfill || hasBottomSolidInfill
  for (const el of ['top_surface_pattern', 'bottom_surface_pattern', 'top_surface_density', 'bottom_surface_density', 'internal_solid_infill_pattern', 'sub_top_surface_pattern', 'solid_infill_filament']) {
    setField(el, hasSolidInfill)
  }
  for (const el of ['infill_direction', 'sparse_infill_line_width', 'bridge_angle', 'sparse_infill_speed', 'bridge_speed']) {
    setField(el, haveInfill || hasSolidInfill)
  }
  setField('top_shell_thickness', !hasSpiralVase && hasTopSolidInfill)
  setField('bottom_shell_thickness', !hasSpiralVase && hasBottomSolidInfill)
  setField('gap_infill_speed', havePerimeters)
  for (const el of ['top_surface_line_width', 'top_surface_speed']) {
    setField(el, hasTopSolidInfill || (hasSpiralVase && hasBottomSolidInfill))
  }

  const haveDefaultAcceleration = c.num('default_acceleration') > 0
  for (const el of ['initial_layer_acceleration', 'outer_wall_acceleration', 'top_surface_acceleration', 'inner_wall_acceleration', 'sparse_infill_acceleration']) {
    setField(el, haveDefaultAcceleration)
  }

  const jerkKeys = ['default_jerk', 'outer_wall_jerk', 'inner_wall_jerk', 'infill_jerk', 'top_surface_jerk', 'initial_layer_jerk', 'travel_jerk']
  if (context.isBBL) {
    for (const el of jerkKeys) setLine(el, false)
  } else {
    for (const el of jerkKeys) setLine(el, true)
    const qualityDefaultJerk = c.num('default_jerk') > 0
    for (const el of ['outer_wall_jerk', 'inner_wall_jerk', 'infill_jerk', 'top_surface_jerk', 'initial_layer_jerk', 'travel_jerk']) {
      setField(el, qualityDefaultJerk)
    }
  }

  const haveSkirt = c.int('skirt_loops') > 0
  // draft_shield is not exposed in the process tab; treat as disabled (default).
  setField('skirt_height', haveSkirt)
  for (const el of ['skirt_distance']) setField(el, haveSkirt)

  const brimType = c.enum('brim_type')
  const haveBrim = brimType !== 'no_brim'
  setField('brim_object_gap', haveBrim)
  const haveBrimWidth = haveBrim && brimType !== 'auto_brim' && brimType !== 'brim_ears'
  setField('brim_width', haveBrimWidth)
  setField('wall_filament', havePerimeters || haveBrim)

  const haveRaft = c.int('raft_layers') > 0
  const haveSupportMaterial = c.bool('enable_support') || haveRaft
  const supportType = c.enum('support_type')
  const haveSupportInterface = c.int('support_interface_top_layers') > 0 || c.int('support_interface_bottom_layers') > 0
  // A print with several nozzle sizes keeps one gap for the whole project, where -1 leaves it to the
  // engine. Only the pair in use is shown.
  const mixesNozzleSizes = context.mixesNozzleSizes === true
  const haveSupportSoluble = haveSupportMaterial
    && c.num(mixesNozzleSizes ? 'project_support_top_z_distance' : 'support_top_z_distance') === 0
  for (const side of ['top', 'bottom']) {
    setLine(`support_${side}_z_distance`, !mixesNozzleSizes)
    setLine(`project_support_${side}_z_distance`, mixesNozzleSizes)
    setField(`project_support_${side}_z_distance`, c.bool('enable_support') || c.int('raft_layers') > 0)
  }
  for (const el of ['support_style', 'support_base_pattern', 'support_base_pattern_spacing', 'support_expansion', 'support_angle',
    'support_interface_pattern', 'support_interface_top_layers', 'bridge_no_support', 'max_bridge_length', 'support_top_z_distance', 'support_bottom_z_distance',
    'support_type', 'support_on_build_plate_only', 'support_remove_small_overhang', 'support_interface_not_for_body',
    'support_object_xy_distance', 'support_object_first_layer_gap']) {
    setField(el, haveSupportMaterial)
  }
  setField('support_threshold_angle', haveSupportMaterial && isAutoSupport(supportType))

  const supportIsTree = c.bool('enable_support') && isTreeSupport(supportType)
  for (const el of ['tree_support_branch_angle', 'tree_support_branch_distance', 'tree_support_branch_diameter', 'tree_support_branch_diameter_angle', 'tree_support_tip_diameter']) {
    setField(el, supportIsTree)
  }
  for (const el of ['tree_support_branch_angle', 'tree_support_branch_distance', 'tree_support_branch_diameter', 'tree_support_branch_diameter_angle', 'tree_support_tip_diameter', 'max_bridge_length']) {
    setLine(el, supportIsTree)
  }
  setLine('support_critical_regions_only', isAutoSupport(supportType) && supportIsTree)

  const detectNarrow = c.bool('detect_narrow_internal_solid_infill')
  setLine('detect_floating_vertical_shell', detectNarrow)
  setLine('vertical_shell_speed', detectNarrow)

  setLine('bridge_no_support', !supportIsTree)
  setLine('support_bottom_interface_spacing', !supportIsTree)
  setLine('support_interface_bottom_layers', !supportIsTree)

  for (const el of ['support_interface_spacing', 'support_interface_filament']) {
    setField(el, haveSupportMaterial && haveSupportInterface)
  }

  const haveSkirtHeight = haveSkirt && c.int('skirt_height') > 1
  setLine('support_speed', haveSupportMaterial || haveSkirtHeight)
  setLine('support_interface_speed', haveSupportMaterial && haveSupportInterface)

  setField('inner_wall_line_width', havePerimeters || haveSkirt || haveBrim)
  setField('support_filament', haveSupportMaterial || haveSkirt)

  setLine('raft_contact_distance', haveRaft && !haveSupportSoluble)

  const hasIroning = c.enum('ironing_type') !== 'no ironing'
  for (const el of ['ironing_pattern', 'ironing_speed', 'ironing_flow', 'ironing_spacing', 'ironing_direction', 'ironing_inset']) {
    setLine(el, hasIroning)
  }

  const hasIroningSupport = c.int('raft_layers') > 1 || (c.bool('enable_support') && c.int('support_interface_top_layers') > 0)
  setField('enable_support_ironing', hasIroningSupport)
  for (const el of ['support_ironing_pattern', 'support_ironing_speed', 'support_ironing_flow', 'support_ironing_spacing', 'support_ironing_direction', 'support_ironing_inset']) {
    setLine(el, c.bool('enable_support_ironing') && hasIroningSupport)
  }

  const havePrimeTower = c.bool('enable_prime_tower')
  for (const el of ['prime_tower_width', 'prime_tower_brim_width', 'prime_tower_skip_points', 'prime_tower_rib_wall', 'prime_tower_infill_gap', 'prime_tower_enable_framework', 'prime_tower_max_speed',
    'prime_tower_acceleration', 'prime_tower_line_width', 'prime_tower_ramming_line_width', 'prime_tower_wipe_speed', 'prime_tower_wipe_distance',
    'prime_tower_flat_ironing', 'prime_tower_line_ironing', 'prime_tower_ironing_speed', 'prime_tower_side_scrape']) {
    setLine(el, havePrimeTower)
  }
  for (const el of ['prime_tower_side_scrape_face', 'prime_tower_side_scrape_length', 'prime_tower_side_scrape_height', 'prime_tower_side_scrape_speed',
    'prime_tower_side_scrape_wall_gap', 'prime_tower_side_scrape_point_spacing', 'prime_tower_side_scrape_along_length']) {
    setLine(el, havePrimeTower && c.bool('prime_tower_side_scrape'))
  }
  // Only machines that treat each hotend as an extruder (BambuStudio's `handle_hotend_as_extruder`).
  const swapsRackedHotends = printerSwapsRackedHotends(context.printerModel)
  for (const el of ['prime_tower_feedrate_factor', 'prime_tower_tail_speed_factor', 'prime_tower_tail_slowdown_volume']) {
    setLine(el, havePrimeTower && swapsRackedHotends)
  }
  const towerInterfaceSupported = swapsRackedHotends || /H2C|H2D|X2D/i.test(context.printerModel)
  setLine('enable_tower_interface_features', havePrimeTower && towerInterfaceSupported)
  setLine('wipe_tower_no_sparse_layers', havePrimeTower)
  const haveRibWall = c.bool('prime_tower_rib_wall') && havePrimeTower
  for (const el of ['prime_tower_extra_rib_length', 'prime_tower_rib_width', 'prime_tower_fillet_wall']) {
    setLine(el, haveRibWall)
  }
  setField('prime_tower_width', !haveRibWall)
  for (const el of ['flush_into_infill', 'flush_into_support', 'flush_into_objects']) {
    setField(el, havePrimeTower)
  }

  const haveAvoidCrossing = c.bool('reduce_crossing_wall')
  setLine('max_travel_detour_distance', haveAvoidCrossing)
  setLine('avoid_crossing_wall_includes_support', haveAvoidCrossing)

  const hasOverhangSpeed = c.bool('enable_overhang_speed')
  for (const el of ['overhang_1_4_speed', 'overhang_2_4_speed', 'overhang_3_4_speed', 'overhang_4_4_speed']) {
    setLine(el, hasOverhangSpeed)
  }

  const hasHeightSlowdown = c.bool('enable_height_slowdown')
  for (const el of ['slowdown_start_height', 'slowdown_start_speed', 'slowdown_start_acc', 'slowdown_end_height', 'slowdown_end_speed', 'slowdown_end_acc']) {
    setLine(el, hasHeightSlowdown)
  }

  const isModifier = context.partKind === 'modifier'
  setLine('periodic_modifier', isModifier)
  for (const el of ['periodic_modifier_skip_layers', 'periodic_modifier_apply_layers']) {
    setLine(el, isModifier && c.bool('periodic_modifier'))
  }
  setLine('modifier_ignore_infill', isModifier)
  setLine('cross_part_color_penetration', context.isGlobalConfig || context.partKind === 'model')

  setLine('flush_into_objects', !context.isGlobalConfig)
  setLine('print_flow_ratio', !context.isGlobalConfig)
  // An older engine accepts these for the whole project and then ignores them without a word.
  const hasFeatureMaterials = !context.isGlobalConfig
    || (context.engineVersion != null && compareBambuVersions(context.engineVersion, PROJECT_FEATURE_MATERIALS_MIN_ENGINE) >= 0)
  for (const el of ['wall_filament', 'solid_infill_filament', 'sparse_infill_filament']) setLine(el, hasFeatureMaterials)

  setLine('support_interface_not_for_body', c.int('support_interface_filament') !== 0 && c.int('support_filament') === 0)

  const hasFuzzySkin = c.enum('fuzzy_skin') !== 'disabled_fuzzy'
  for (const el of ['fuzzy_skin_thickness', 'fuzzy_skin_point_distance', 'fuzzy_skin_first_layer', 'fuzzy_skin_noise_type', 'fuzzy_skin_mode']) {
    setLine(el, hasFuzzySkin)
  }
  const noiseType = c.enum('fuzzy_skin_noise_type')
  setLine('fuzzy_skin_scale', noiseType !== 'classic' && hasFuzzySkin)
  setLine('fuzzy_skin_octaves', noiseType !== 'classic' && noiseType !== 'voronoi' && hasFuzzySkin)
  setLine('fuzzy_skin_persistence', (noiseType === 'perlin' || noiseType === 'billow') && hasFuzzySkin)

  const haveArachne = c.enum('wall_generator') === 'arachne'
  for (const el of ['wall_transition_length', 'wall_transition_filter_deviation', 'wall_transition_angle', 'min_feature_size', 'min_bead_width', 'wall_distribution_count']) {
    setLine(el, haveArachne)
  }
  setField('detect_thin_wall', !haveArachne)

  const isKlipper = context.gcodeFlavor === 'klipper'
  if (!isKlipper) {
    for (const el of ['accel_to_decel_enable', 'accel_to_decel_factor']) setLine(el, false)
  } else {
    for (const el of ['accel_to_decel_enable', 'accel_to_decel_factor']) setLine(el, true)
    setField('accel_to_decel_factor', c.bool('accel_to_decel_enable'))
  }
  setLine('exclude_object', isKlipper)

  const useBeamInterlocking = c.bool('interlocking_beam')
  setLine('mmu_segmented_region_interlocking_depth', !useBeamInterlocking)
  for (const el of ['interlocking_beam_width', 'interlocking_orientation', 'interlocking_beam_layer_count', 'interlocking_depth', 'interlocking_boundary_avoidance']) {
    setLine(el, useBeamInterlocking)
  }

  const autoCircleComp = c.bool('enable_circle_compensation')
  setField('xy_hole_compensation', !autoCircleComp)
  setField('xy_contour_compensation', !autoCircleComp)
  setLine('circle_compensation_manual_offset', autoCircleComp)

  const overrideScarf = c.bool('override_filament_scarf_seam_setting')
  for (const el of ['seam_slope_type', 'seam_slope_start_height', 'seam_slope_gap', 'seam_slope_min_length']) {
    setLine(el, overrideScarf)
  }

  // Shown while it is on, so a project moved here from a printer that has it can still turn it off.
  setLine('enable_wrapping_detection', printerDetectsClumping(context.printerModel) || c.bool('enable_wrapping_detection'))

  // top_area_threshold is gated by top_one_wall_type (update_print_fff_config).
  setLine('top_area_threshold', c.enum('top_one_wall_type') !== 'not apply')

  // Dynamic support_style option set based on support family (toggle_options tail).
  enumRestrictions.set('support_style', isTreeSupport(supportType) ? SUPPORT_STYLE_TREE : SUPPORT_STYLE_NORMAL)

  return { states, enumRestrictions }
}

export function getProcessFieldState(states: Map<string, ProcessFieldState>, key: string): ProcessFieldState {
  return states.get(key) ?? { visible: true, enabled: true }
}

/**
 * Whether a multi-layer skirt is configured, i.e. the part of BambuStudio's by-object collision
 * test that is about the SKIRT rather than about the print sequence.
 *
 * Shared because the engine asks this in two places that resolve the SEQUENCE differently, and
 * only the sequence differs. `ConfigManipulation.cpp:733` reads `print_sequence` straight out of
 * the process config being edited and auto-resets `skirt_height` to 1; the plate-settings dialog
 * (`Plater.cpp:26005`) asks `PartPlate::get_real_print_seq()`, which falls back to the GLOBAL
 * sequence when the plate inherits, and only recommends the change. Callers therefore supply their
 * own sequence and share this half, rather than one of them re-typing `> 1 && > 0` and drifting.
 *
 * Why the thresholds are what they are: a single-layer skirt (`skirt_height == 1`) is laid down
 * before anything is tall enough to hit, and no loops means there is no skirt at all.
 */
export function skirtCanCollideWithByObjectPrinting(config: ProcessConfig): boolean {
  const c = createProcessConfigAccessor(config)
  return c.int('skirt_height') > 1 && c.int('skirt_loops') > 0
}

/**
 * Whether printing THIS PLATE by object risks the extruder striking the skirt.
 *
 * Ports `Plater.cpp:26005-26013`, the check BambuStudio runs when its Plate Settings dialog is
 * accepted. Deliberately one call rather than two, because the mistake it exists to prevent is
 * combining them wrongly: the sequence it tests is the plate's EFFECTIVE one
 * (`PartPlate::get_real_print_seq`, `PartPlate.cpp:274-286`), so a plate left on "same as global"
 * while the PROJECT prints by object is at risk exactly as an explicitly by-object plate is.
 * Reading only the plate's own value silently drops the commonest case, since most plates inherit.
 *
 * `plateSequence` is the plate's own override, null/undefined when it inherits. `globalConfig` is
 * the project's effective process config (preset + the session's overrides), which supplies both
 * the fallback sequence and the skirt values, since neither is per-plate.
 *
 * Advisory only, and that is faithful: this site RECOMMENDS resetting the skirt, where the process
 * tab's own copy of the test auto-applies it (`ConfigManipulation.cpp:733`). A plate dialog that
 * silently rewrote a project-wide process setting would be changing something the user did not open.
 */
export function plateSkirtCollisionRisk(
  plateSequence: 'by layer' | 'by object' | null | undefined,
  globalConfig: ProcessConfig
): boolean {
  const effective = plateSequence ?? createProcessConfigAccessor(globalConfig).enum('print_sequence')
  return effective === 'by object' && skirtCanCollideWithByObjectPrinting(globalConfig)
}

/** A value correction Bambu applies after an out-of-range entry. */
export interface ProcessValidationIssue {
  key: string
  /** What was corrected, as catalog text. */
  message: LocalizedText
  /** Deterministic corrections to apply (key -> serialized value). */
  fix: ProcessConfig
}

/**
 * Faithful translation of the deterministic value clamps in
 * ConfigManipulation::update_print_fff_config (the OK-only "reset to X"
 * dialogs and unconditional coercions). Interactive yes/no flows are not
 * auto-applied here. Returns the issues triggered by the current config.
 *
 * @param limits the main nozzle size, and the preset's own values to fall back to when an entry is
 *   refused; without them a layer height is only checked for being zero. Pass the nozzle only while
 *   the layer height itself is being edited, or an unrelated edit would reset it
 */
export function validateProcessConfig(
  config: ProcessConfig,
  limits: { nozzleDiameter?: string | null; defaults?: ProcessConfig | null } = {}
): ProcessValidationIssue[] {
  const c = createProcessConfigAccessor(config)
  const issues: ProcessValidationIssue[] = []

  if (c.has('layer_height') && c.num('layer_height') < EPSILON) {
    issues.push({ key: 'layer_height', message: text('process.validation.layer-height-too-small'), fix: { layer_height: '0.2' } })
  } else if (c.has('layer_height')) {
    const nozzle = Number.parseFloat(limits.nozzleDiameter ?? '')
    if (nozzle > 0 && c.num('layer_height') > nozzle + EPSILON) {
      const presetHeight = createProcessConfigAccessor(limits.defaults ?? {}).num('layer_height')
      const height = String(presetHeight > 0 && presetHeight <= nozzle ? presetHeight : Math.min(0.2, nozzle / 2))
      issues.push({ key: 'layer_height', message: text('process.validation.layer-height-too-large', { height }), fix: { layer_height: height } })
    }
  }

  if (c.has('seam_slope_start_height')) {
    const isPct = c.isPercent('seam_slope_start_height')
    const raw = c.percent('seam_slope_start_height')
    const reset = isPct ? raw >= 100 : raw >= c.num('layer_height')
    if (reset) {
      issues.push({ key: 'seam_slope_start_height', message: text('process.validation.seam-slope-start-height'), fix: { seam_slope_start_height: '10%' } })
    }
  }

  if (c.has('ironing_spacing') && c.num('ironing_spacing') < 0.05) {
    issues.push({ key: 'ironing_spacing', message: text('process.validation.ironing-spacing'), fix: { ironing_spacing: '0.1' } })
  }
  if (c.has('support_ironing_spacing') && c.num('support_ironing_spacing') < 0.05) {
    issues.push({ key: 'support_ironing_spacing', message: text('process.validation.support-ironing-spacing'), fix: { support_ironing_spacing: '0.1' } })
  }

  if (c.has('initial_layer_print_height') && c.num('initial_layer_print_height') < EPSILON) {
    issues.push({ key: 'initial_layer_print_height', message: text('process.validation.initial-layer-print-height'), fix: { initial_layer_print_height: '0.2' } })
  }

  if (c.has('xy_hole_compensation') && Math.abs(c.num('xy_hole_compensation')) > 2) {
    issues.push({ key: 'xy_hole_compensation', message: text('process.validation.xy-hole-compensation'), fix: { xy_hole_compensation: '0' } })
  }
  if (c.has('xy_contour_compensation') && Math.abs(c.num('xy_contour_compensation')) > 2) {
    issues.push({ key: 'xy_contour_compensation', message: text('process.validation.xy-contour-compensation'), fix: { xy_contour_compensation: '0' } })
  }
  if (c.bool('enable_circle_compensation')) {
    if (c.num('xy_hole_compensation') !== 0 || c.num('xy_contour_compensation') !== 0) {
      issues.push({ key: 'enable_circle_compensation', message: text('process.validation.enable-circle-compensation'), fix: { xy_hole_compensation: '0', xy_contour_compensation: '0' } })
    }
  }

  if (c.has('elefant_foot_compensation') && c.num('elefant_foot_compensation') > 1) {
    issues.push({ key: 'elefant_foot_compensation', message: text('process.validation.elefant-foot-compensation'), fix: { elefant_foot_compensation: '0' } })
  }

  if (c.bool('interlocking_beam') && c.num('interlocking_beam_width') <= 0) {
    issues.push({ key: 'interlocking_beam_width', message: text('process.validation.interlocking-beam-width'), fix: { interlocking_beam_width: '0.01' } })
  }

  if (c.has('infill_lock_depth') && c.has('skin_infill_depth') && c.num('infill_lock_depth') > c.num('skin_infill_depth')) {
    const half = c.num('skin_infill_depth') / 2
    issues.push({ key: 'infill_lock_depth', message: text('process.validation.infill-lock-depth'), fix: { infill_lock_depth: String(half) } })
  }

  if (c.enum('print_sequence') === 'by object' && skirtCanCollideWithByObjectPrinting(config)) {
    issues.push({ key: 'skirt_height', message: text('process.validation.skirt-height'), fix: { skirt_height: '1' } })
  }

  if (c.bool('enable_support')) {
    const validSet = isTreeSupport(c.enum('support_type')) ? SUPPORT_STYLE_TREE : SUPPORT_STYLE_NORMAL
    if (!validSet.includes(c.enum('support_style'))) {
      issues.push({ key: 'support_style', message: text('process.validation.support-style'), fix: { support_style: 'default' } })
    }
  }

  return issues
}

/**
 * Advice about settings that are valid but have a drawback worth knowing. Unlike
 * {@link validateProcessConfig} nothing is corrected: the choice stays the user's.
 */
export function processSettingAdvice(
  config: ProcessConfig,
  context: Pick<ProcessVisibilityContext, 'printerModel'>
): LocalizedText[] {
  const c = createProcessConfigAccessor(config)
  const usesNoisyInfill = c.percent('sparse_infill_density') > 0
    && NOISY_INFILL_PATTERNS.has(c.enum('sparse_infill_pattern'))
  if (!usesNoisyInfill || !printerSwapsRackedHotends(context.printerModel)) return []

  // A percentage is relative to the default acceleration; zero means "use the default".
  const defaultAcceleration = c.num('default_acceleration')
  const infillAcceleration = c.isPercent('sparse_infill_acceleration')
    ? defaultAcceleration * c.percent('sparse_infill_acceleration') / 100
    : c.num('sparse_infill_acceleration') || defaultAcceleration
  if (infillAcceleration <= defaultAcceleration * QUIET_INFILL_ACCELERATION_RATIO + EPSILON) return []
  return [text('process.advice.noisy-infill')]
}

/** True if an option is visible in BambuStudio "Advanced" mode (everything except develop-only). */
export function isAdvancedModeOption(option: ProcessSettingOption): boolean {
  return option.mode !== 'develop'
}

/**
 * True if an option should be shown given whether developer-mode options are revealed.
 *
 * The editor normally hides BambuStudio's `develop`-tier options (see
 * {@link isAdvancedModeOption}); enabling developer mode reveals them too. This is the tier
 * gate only, a revealed option is still subject to the usual conditional
 * visibility/enable rules from {@link computeProcessFieldStates}.
 */
export function isProcessOptionVisibleInMode(option: ProcessSettingOption, showDeveloperOptions: boolean): boolean {
  return showDeveloperOptions || isAdvancedModeOption(option)
}

/**
 * Computes the sparse override map of keys whose value changed from the base.
 * Vector values are compared element-wise.
 *
 * Comparison is option-aware (see {@link processConfigValuesEqual}), so a key that only differs
 * in its SERIALIZED FORM ("45.0" vs "45%") produces no override.
 *
 * `catalog` selects which option metadata types the values; it defaults to the process catalog.
 * `diffFilamentConfig` in `filament-settings.ts` passes the filament catalog.
 */
export function diffProcessConfig(
  base: ProcessConfig,
  edited: ProcessConfig,
  catalog: ProcessSettingsCatalog = processSettingsCatalog
): ProcessSettingOverrides {
  const baseline = catalog === processSettingsCatalog ? alignProcessConfigToLayout(base, edited) : base
  const overrides: ProcessSettingOverrides = {}
  for (const [key, value] of Object.entries(edited)) {
    // Layout is comparison context, never a transferable setting. A declined alignment must not
    // let Keep changes replace the destination machine's topology with the source's columns.
    if (key === 'print_extruder_id' || key === 'print_extruder_variant') continue
    const baseValue = baseline[key]
    if (!processConfigValuesEqual(baseValue, value, catalog.options[key])) {
      overrides[key] = value
    }
  }
  return overrides
}

/**
 * Value-equality for process/filament config entries. Vectors compare element-wise; a scalar and a
 * single-element vector with the same value are equal (BambuStudio serializes some scalars as
 * 1-length vectors).
 *
 * Pass `option` whenever the key is known. Without it this degrades to raw string equality, which
 * reports FALSE CHANGES: BambuStudio serializes one value several ways depending on where it was
 * written. A preset JSON stores `monotonic_travel_into_wall` as `"45.0"` while the same setting in
 * a 3MF's project config is `"45%"` (`ConfigOptionPercent::serialize` always appends `%`, and its
 * `deserialize` deliberately ignores the suffix), the same 45% either way. Comparing the strings
 * flagged the key as modified in the settings dialogs and emitted a pointless slice override.
 *
 * The one type where the suffix is meaningful is `floatOrPercent`: there `"400"` is 400 mm and
 * `"400%"` is 400% of the ratio-over width, so those must stay unequal.
 *
 * An ABSENT value equals an EMPTY one (see {@link isUnsetProcessValue}): a preset that never
 * mentions `post_process` and a project that writes `"post_process": []` both mean "no scripts".
 */
/**
 * BambuStudio's marker for "this nullable option is not set" (`ConfigOptionVector::serialize`
 * writes the literal `nil` for a NaN element). It is a real stored value, not a formatting quirk,
 * so a UI that renders it verbatim shows the user the word "nil" in a numeric field.
 *
 * The filament "Setting Overrides" page is where these live: BambuStudio gives each override a
 * checkbox, and unchecking it sets the value to nil (`Field::set_na_value`).
 */
export function isNilSettingValue(value: string | string[] | undefined): boolean {
  if (value === undefined) return false
  const values = Array.isArray(value) ? value : [value]
  return values.length > 0 && values.every((entry) => entry.trim().toLowerCase() === 'nil')
}

export function processConfigValuesEqual(
  a: ProcessConfigValue | undefined,
  b: ProcessConfigValue | undefined,
  option?: ProcessSettingOption
): boolean {
  if (isUnsetProcessValue(a) && isUnsetProcessValue(b)) return true
  if (a === undefined || b === undefined) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    // A scalar is BambuStudio's shorthand for "the same value on every extruder", so it equals a
    // per-extruder array whose every element matches it. BambuStudio serializes per-extruder
    // settings (speeds, temps) as a scalar on a single-extruder machine and as an N-element array
    // on a multi-extruder one (H2D/H2C/H2D Pro); the two forms are the same value. Comparing them
    // by wrapping the scalar in a 1-element array, the previous behaviour, failed the length
    // check, so a project authored scalar showed every such setting as "changed" against a
    // dual-nozzle preset, and resetting was a no-op that only cleared the marker ("Initial layer
    // 50 -> 50"). A genuinely non-uniform array (["50","60"]) still differs from the scalar.
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false
      return a.every((v, i) => processScalarsEqual(v, b[i], option))
    }
    const scalar = (Array.isArray(a) ? b : a) as string
    const vector = (Array.isArray(a) ? a : b) as string[]
    return vector.length > 0 && vector.every((v) => processScalarsEqual(scalar, v, option))
  }
  return processScalarsEqual(a, b, option)
}

/**
 * True when a config entry carries no value: missing entirely, an empty string, or a vector of
 * nothing but empty strings.
 *
 * These forms are interchangeable across the places a value is written, and the difference is not
 * something a user can see or act on. A builtin process preset never mentions `post_process`, while
 * BambuStudio's project config always serializes the full option set and writes `"post_process": []`,
 * treated as different, the "Post-processing Scripts" box read as MODIFIED with an empty textarea
 * on both sides of a reset.
 */
function isUnsetProcessValue(value: ProcessConfigValue | undefined): boolean {
  if (value === undefined) return true
  if (Array.isArray(value)) return value.every((entry) => entry === '')
  return value === ''
}

/** Scalar half of {@link processConfigValuesEqual}, one serialized value against another. */
function processScalarsEqual(a: string, b: string | undefined, option?: ProcessSettingOption): boolean {
  if (b === undefined) return false
  if (a === b) return true
  switch (option?.type) {
    // A percent option is ALWAYS a percentage, so the `%` carries no information (BambuStudio
    // parses the number and drops the suffix). "45", "45.0" and "45%" are one value.
    case 'percent':
      return numericallyEqual(stripPercentSuffix(a), stripPercentSuffix(b))
    // Here the suffix picks the unit, so it is part of the value; only the number may vary in form.
    case 'floatOrPercent':
      return isPercentLiteral(a) === isPercentLiteral(b)
        && numericallyEqual(stripPercentSuffix(a), stripPercentSuffix(b))
    case 'int':
    case 'float':
      return numericallyEqual(a, b)
    // enum / bool / string / point are compared verbatim: BambuStudio's bool deserialize is a
    // literal `str == "1"` test, so "true" genuinely is not "1".
    default:
      return false
  }
}

function isPercentLiteral(value: string): boolean {
  return value.trim().endsWith('%')
}

function stripPercentSuffix(value: string): string {
  const trimmed = value.trim()
  return trimmed.endsWith('%') ? trimmed.slice(0, -1) : trimmed
}

/** True when both strings parse as the same finite number. Unparseable input is never "equal". */
function numericallyEqual(a: string, b: string): boolean {
  if (a.trim() === '' || b.trim() === '') return false
  const na = Number(a)
  const nb = Number(b)
  if (!Number.isFinite(na) || !Number.isFinite(nb)) return false
  return na === nb
}

/** Serialize a boolean to BambuStudio's "1"/"0" form. */
export function serializeProcessBool(value: boolean): string {
  return value ? '1' : '0'
}

/**
 * Catalog keys whose FINAL sliced value (the resolved profile's effective config + the given
 * session overrides) differs from the external preset baseline: what a fresh
 * ProcessSettingsDialog would flag as modified, surfaced as the slice dialog's pre-open "changed
 * values" badge. Overrides that push a drifted value BACK to the baseline reduce the count (a
 * fully reset profile reads 0 even though heal overrides ride the slice request). Counterpart of
 * `resolvedFilamentModifiedKeys` in `filament-settings.ts`.
 */
/**
 * {@link resolvedProcessModifiedKeys} narrowed to the keys a user can actually SEE: the count the
 * settings dialog shows, so the pre-open badge and the dialog can never disagree (they used to:
 * a modified setting whose controlling toggle is off is hidden by the dialog but was still counted
 * by the badge, leaving a "2" beside a dialog listing one changed row).
 *
 * Applies exactly the dialog's row gates: the option exists in the catalog, it is visible in the
 * current developer-mode tier, and the CONDITIONAL field-state engine says it is visible for the
 * final config. `allowedKeys` mirrors the per-object dialog's restricted key set.
 */
export function resolvedVisibleProcessModifiedKeys(
  response: { config: ProcessConfig; baseConfig?: ProcessConfig; overriddenKeys?: string[] },
  overrides: ProcessConfig = {},
  options: {
    visibilityContext?: Partial<ProcessVisibilityContext>
    /** Reveal `develop`-tier options, matching `useEffectiveSlicerDeveloperMode` in the dialog. */
    developerMode?: boolean
    allowedKeys?: readonly string[]
  } = {}
): string[] {
  const modified = resolvedProcessModifiedKeys(response, overrides)
  if (modified.length === 0) return modified
  // The field-state engine judges visibility against the FINAL config (defaults applied, session
  // overrides on top), the same value the dialog feeds it.
  const finalConfig = { ...applyProcessConfigDefaults(response.config), ...overrides }
  const context: ProcessVisibilityContext = { ...defaultProcessVisibilityContext, ...options.visibilityContext }
  const states = computeProcessFieldStates(finalConfig, context).states
  const allowed = options.allowedKeys ? new Set(options.allowedKeys) : null
  return modified.filter((key) => {
    const option = processSettingsCatalog.options[key]
    if (!option || !isProcessOptionVisibleInMode(option, options.developerMode === true)) return false
    if (allowed && !allowed.has(key)) return false
    return getProcessFieldState(states, key).visible
  })
}

/**
 * Shared dialog/badge comparison view. Project values remain authoritative; leaf and parent
 * baselines are projected onto their declared process layout before defaults or comparisons.
 * Returned objects are independent of the pinned installed presets. A missing leaf remains a
 * stand-in baseline; callers must still honor `baselineResolved` when reporting uncertainty.
 */
export function resolvedProcessConfigBaselines(response: {
  config: ProcessConfig
  baseConfig?: ProcessConfig
  parentConfig?: ProcessConfig
}): { effective: ProcessConfig; baseline: ProcessConfig; parentBaseline: ProcessConfig | null } {
  const effective = applyProcessConfigDefaults(response.config)
  const baseline = applyProcessConfigDefaults(alignProcessConfigToLayout(response.baseConfig ?? response.config, response.config))
  const parentBaseline = response.parentConfig
    ? { ...baseline, ...applyProcessConfigDefaults(alignProcessConfigToLayout(response.parentConfig, response.config)) }
    : null
  return { effective, baseline, parentBaseline }
}

/**
 * Keys the PRESET overrides relative to its own parent: emphasis only.
 *
 * Deliberately NOT part of {@link resolvedProcessModifiedKeys}: BambuStudio keeps the two as
 * separate queries (`current_dirty_options` vs `current_different_from_parent_options`) and only
 * the former drives its modified marker. `Tab::update_changed_ui` is a single base-class method,
 * not virtual, no per-type override, so this is the same rule the FILAMENT tab follows, which is
 * why this mirrors `resolvedFilamentPresetOverrideKeys` exactly rather than inventing a variant.
 *
 * Empty when no parent resolved, which collapses the distinction rather than inventing one.
 */
export function resolvedProcessPresetOverrideKeys(
  response: { baseConfig?: ProcessConfig; config: ProcessConfig; parentConfig?: ProcessConfig }
): string[] {
  const { baseline, parentBaseline } = resolvedProcessConfigBaselines(response)
  if (!parentBaseline) return []
  const keys: string[] = []
  for (const key of Object.keys(baseline)) {
    if (!isProcessSettingKey(key)) continue
    if (!processConfigValuesEqual(parentBaseline[key], baseline[key], processSettingsCatalog.options[key])) keys.push(key)
  }
  return keys
}

export function resolvedProcessModifiedKeys(
  response: {
    config: ProcessConfig
    baseConfig?: ProcessConfig
    overriddenKeys?: string[]
    declaresOverrides?: boolean
    baselineResolved?: boolean
  },
  overrides: ProcessConfig = {}
): string[] {
  const { effective, baseline } = resolvedProcessConfigBaselines(response)
  // A carried per-nozzle override can be narrower than this preset (an X1C wall speed shown against
  // an X2D preset). Merged verbatim it never equals the 6-column baseline, so it always read as
  // modified. Lay it onto the preset's columns first, as the slicer does when the source layout is
  // unknown (`layProcessOverrideOnto`).
  const laidOverrides = Object.fromEntries(Object.entries(overrides).map(([key, value]) => [
    key,
    Array.isArray(value) ? layProcessOverrideOnto(value.map(String), null, effective, key) : value
  ])) as ProcessConfig
  const finalConfig = { ...effective, ...laidOverrides }
  const declared = new Set(response.overriddenKeys ?? [])
  // No preset resolved, so there is no value to diff against: the file's own record is the only
  // evidence a setting was changed, and it is taken at its word. See the filament twin.
  if (response.baselineResolved === false) return [...new Set([...declared, ...Object.keys(overrides)])].filter(isProcessSettingKey)
  const keys: string[] = []
  for (const key of Object.keys(finalConfig)) {
    if (!isProcessSettingKey(key)) continue
    const option = processSettingsCatalog.options[key]
    // BambuStudio's modified marker is a VALUE diff against the selected preset
    // (`PresetCollection::dirty_options`); the declared record decides which of the file's values
    // survive loading, not what counts as changed.
    if (processConfigValuesEqual(baseline[key], finalConfig[key], option)) continue
    keys.push(key)
  }
  return keys
}

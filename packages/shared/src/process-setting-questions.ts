/**
 * What changing one process setting does to others: edits that follow along silently, and conflicts
 * BambuStudio asks about before it changes anything.
 *
 * A translation of the yes/no dialogs in `ConfigManipulation::update_print_fff_config` and
 * `Tab::on_value_change`. The corrections with only one possible outcome live in
 * `validateProcessConfig`; the support material ones in `support-recommendations.ts`.
 *
 * This module only decides. The settings dialog shows the question and applies the answer.
 */
import { processSettingsCatalog } from './generated/process-settings.generated.js'
import { text, type LocalizedText } from './messages/localized-text.js'
import { createProcessConfigAccessor, type ProcessConfig, type ProcessConfigAccessor } from './process-settings.js'

/** A conflict with two ways out. An empty `declineChanges` means the user's edit stands as made. */
export interface ProcessSettingQuestion {
  message: LocalizedText
  /** Lists the accepted changes under the message, for a question about several settings. */
  listsChanges: boolean
  acceptLabel: LocalizedText
  acceptChanges: ProcessConfig
  declineLabel: LocalizedText
  declineChanges: ProcessConfig
}

/** The edit being judged. `config` already holds the new value. */
export interface ProcessSettingEdit {
  key: string
  config: ProcessConfig
  /** The preset's own values, where a declined change goes back to. */
  defaults: ProcessConfig | null
  printerModel: string
  /** The config before the edit, to tell a new conflict from one the user already chose to keep. */
  previous?: ProcessConfig
}

/** The fastest top surface BambuStudio recommends under ironing, in mm/s. */
const IRONING_TOP_SURFACE_SPEED = 100
/** The infill a wall on every other layer needs to hold on to. */
const ALTERNATE_WALL_INFILL = '15%'

/** Printers that change nozzles during a print, by swapping hotends or using a second extruder. */
const NOZZLE_CHANGING_MODEL = /H2C|H2D|H3C|P3C|X2D/i
/** Printers that move the bed, so a timelapse cannot be taken object by object. */
const BED_SLINGER_MODEL = /\bA\d/i

/** Settings spiral vase cannot print with, and the value each one needs. */
const SPIRAL_VASE_VALUES: ProcessConfig = {
  wall_loops: '1',
  top_shell_layers: '0',
  sparse_infill_density: '0%',
  enable_support: '0',
  detect_thin_wall: '0',
  alternate_extra_wall: '0',
  timelapse_type: '0',
  z_direction_outwall_speed_continuous: '0',
  enable_wrapping_detection: '0'
}

/**
 * The other settings an edit takes with it, without asking.
 *
 * @returns the changes to make on top of the edit, empty for most settings
 */
export function linkedProcessEdits(key: string, config: ProcessConfig): ProcessConfig {
  const value = config[key]
  if (value === undefined) return {}
  switch (key) {
    case 'sparse_infill_density':
      return { skin_infill_density: value, skeleton_infill_density: value }
    case 'sparse_infill_line_width':
      return { skin_infill_line_width: value, skeleton_infill_line_width: value }
    case 'enable_support':
      return createProcessConfigAccessor(config).bool(key) ? { detect_overhang_wall: '1' } : {}
    case 'support_type':
      return { support_style: 'default' }
    case 'project_support_top_z_distance':
    case 'project_support_bottom_z_distance':
      // Anything below zero means automatic, which the engine spells as exactly -1.
      return createProcessConfigAccessor(config).num(key) < 0 ? { [key]: '-1' } : {}
    default:
      return {}
  }
}

/**
 * Each question with the settings it depends on, in the order BambuStudio checks them. An edit to ANY
 * of them can raise it: three walls under spiral vase is the same conflict whichever came first, and
 * the engine would quietly print one wall.
 */
const QUESTIONS: ReadonlyArray<{
  keys: readonly string[]
  ask: (edit: ProcessSettingEdit, c: ProcessConfigAccessor) => ProcessSettingQuestion | null
}> = [
  { keys: ['enable_support_ironing', 'support_interface_spacing', 'support_interface_pattern', 'enable_support', 'raft_layers', 'support_interface_top_layers'], ask: (_edit, c) => supportIroningQuestion(c) },
  { keys: ['alternate_extra_wall', 'wall_loops', 'sparse_infill_density', 'ensure_vertical_shell_thickness'], ask: alternateWallQuestion },
  { keys: ['spiral_mode', ...Object.keys(SPIRAL_VASE_VALUES)], ask: (edit, c) => spiralVaseQuestion(edit.config, c) },
  { keys: ['fuzzy_skin', 'fuzzy_skin_mode', 'wall_generator'], ask: (_edit, c) => fuzzySkinQuestion(c) },
  { keys: ['sparse_infill_density', 'sparse_infill_pattern'], ask: solidInfillQuestion },
  { keys: ['enable_prime_tower', 'precise_z_height'], ask: (edit, c) => tallerTowerQuestion(edit.key, c) },
  { keys: ['enable_prime_tower', 'enable_wrapping_detection', 'timelapse_type'], ask: missingTowerQuestion },
  { keys: ['timelapse_type', 'wipe_tower_no_sparse_layers'], ask: (edit, c) => partialTowerQuestion(edit.key, c) },
  { keys: ['print_sequence'], ask: objectByObjectQuestion },
  { keys: ['ironing_type'], ask: (edit, c) => ironingSpeedQuestion(edit.config, c) }
]

/** The question an edit raises, or null when it conflicts with nothing. One edit asks at most one. */
export function processSettingQuestion(edit: ProcessSettingEdit): ProcessSettingQuestion | null {
  const c = createProcessConfigAccessor(edit.config)
  for (const { keys, ask } of QUESTIONS) {
    const question = keys.includes(edit.key) ? ask(edit, c) : null
    if (question) return question
  }
  return null
}

/** Only the entries of `wanted` that `config` does not already hold. */
function differing(config: ProcessConfig, wanted: ProcessConfig): ProcessConfig {
  const c = createProcessConfigAccessor(config)
  return Object.fromEntries(Object.entries(wanted).filter(([key, value]) => {
    if (!c.has(key)) return false
    const option = processSettingsCatalog.options[key]
    if (option?.type === 'bool') return c.bool(key) !== (value === '1')
    if (option?.type === 'enum') return c.enum(key) !== value
    return c.num(key) !== Number.parseFloat(String(value))
  }))
}

function spiralVaseQuestion(config: ProcessConfig, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  if (!c.bool('spiral_mode')) return null
  const changes = differing(config, SPIRAL_VASE_VALUES)
  if (Object.keys(changes).length === 0) return null
  return {
    message: text('process.question.spiral-vase'),
    listsChanges: true,
    acceptLabel: text('process.question.change-settings'),
    acceptChanges: { ...changes, ensure_vertical_shell_thickness: 'enabled' },
    declineLabel: text('process.question.spiral-off'),
    declineChanges: { spiral_mode: '0' }
  }
}

/** The settings an alternate extra wall works best with, where the config differs. */
function alternateWallAdjustments(c: ProcessConfigAccessor): ProcessConfig {
  const changes: ProcessConfig = {}
  if (c.enum('ensure_vertical_shell_thickness') === 'enabled') changes.ensure_vertical_shell_thickness = 'partial'
  if (c.int('wall_loops') !== 2) changes.wall_loops = '2'
  if (c.percent('sparse_infill_density') === 0) changes.sparse_infill_density = ALTERNATE_WALL_INFILL
  return changes
}

function alternateWallQuestion(edit: ProcessSettingEdit, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  if (!c.bool('alternate_extra_wall')) return null
  const changes = alternateWallAdjustments(c)

  // Unlike the rest, spiral vase rules the extra wall out entirely, so declining has to drop it.
  if (c.bool('spiral_mode')) {
    return {
      message: text('process.question.alternate-wall-spiral'),
      listsChanges: true,
      acceptLabel: text('process.question.change-settings'),
      acceptChanges: { ...changes, spiral_mode: '0' },
      declineLabel: text('process.question.alternate-wall-off'),
      declineChanges: { alternate_extra_wall: '0' }
    }
  }
  // Asked once: a wall the user already kept without these settings is not questioned on every edit.
  const before = createProcessConfigAccessor(edit.previous ?? {})
  const wasKept = before.bool('alternate_extra_wall') && Object.keys(alternateWallAdjustments(before)).length > 0
  if (wasKept || Object.keys(changes).length === 0) return null
  return {
    message: text('process.question.alternate-wall'),
    listsChanges: true,
    acceptLabel: text('process.question.change-settings'),
    acceptChanges: changes,
    declineLabel: text('process.question.keep-settings'),
    declineChanges: {}
  }
}

function supportIroningQuestion(c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  const hasInterface = c.int('raft_layers') > 1
    || (c.bool('enable_support') && c.int('support_interface_top_layers') > 0)
  const isGrid = c.enum('support_interface_pattern') === 'grid'
  const isSparse = c.num('support_interface_spacing') > 0 || isGrid
  if (!c.bool('enable_support_ironing') || !hasInterface || !isSparse) return null
  return {
    message: text('process.question.support-ironing'),
    listsChanges: false,
    acceptLabel: text('process.question.support-ironing-solid'),
    acceptChanges: { support_interface_spacing: '0', ...(isGrid ? { support_interface_pattern: 'auto' } : {}) },
    declineLabel: text('process.question.support-ironing-off'),
    declineChanges: { enable_support_ironing: '0' }
  }
}

function fuzzySkinQuestion(c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  const needsArachne = ['extrusion', 'combined'].includes(c.enum('fuzzy_skin_mode'))
  if (!needsArachne || c.enum('fuzzy_skin') === 'disabled_fuzzy' || c.enum('wall_generator') !== 'classic') return null
  return {
    message: text('process.question.fuzzy-skin'),
    listsChanges: false,
    acceptLabel: text('process.question.fuzzy-skin-arachne'),
    acceptChanges: { wall_generator: 'arachne' },
    declineLabel: text('process.question.fuzzy-skin-displacement'),
    declineChanges: { fuzzy_skin_mode: 'displacement' }
  }
}

/** Only the patterns a top surface can use are able to fill a layer completely. */
function solidInfillQuestion(edit: ProcessSettingEdit, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  const solidPatterns = processSettingsCatalog.options.top_surface_pattern?.enumValues ?? []
  if (c.percent('sparse_infill_density') !== 100 || solidPatterns.includes(c.enum('sparse_infill_pattern'))) return null
  const presetDensity = createProcessConfigAccessor(edit.defaults ?? {}).str('sparse_infill_density')
  const density = presetDensity && Number.parseFloat(presetDensity) !== 100 ? presetDensity : ALTERNATE_WALL_INFILL
  return {
    message: text('process.question.solid-infill'),
    listsChanges: false,
    acceptLabel: text('process.question.solid-infill-rectilinear'),
    acceptChanges: { sparse_infill_pattern: 'zig-zag' },
    declineLabel: text('process.question.solid-infill-density', { density }),
    declineChanges: { sparse_infill_density: density }
  }
}

/** Why this print wants a prime tower, or null when it can do without. */
function towerReason(edit: ProcessSettingEdit, c: ProcessConfigAccessor): LocalizedText | null {
  const turnedTowerOff = edit.key === 'enable_prime_tower'
  if (c.enum('timelapse_type') === '1' && (turnedTowerOff || edit.key === 'timelapse_type')) {
    return text('process.question.tower-timelapse')
  }
  if (c.bool('enable_wrapping_detection') && (turnedTowerOff || edit.key === 'enable_wrapping_detection')) {
    return text('process.question.tower-clumping')
  }
  if (turnedTowerOff && NOZZLE_CHANGING_MODEL.test(edit.printerModel)) return text('process.question.tower-nozzles')
  return null
}

function missingTowerQuestion(edit: ProcessSettingEdit, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  if (!c.has('enable_prime_tower') || c.bool('enable_prime_tower')) return null
  const message = towerReason(edit, c)
  if (!message) return null
  return {
    message,
    listsChanges: false,
    acceptLabel: text('process.question.tower-on'),
    acceptChanges: { enable_prime_tower: '1' },
    declineLabel: text('process.question.tower-off'),
    declineChanges: {}
  }
}

/**
 * A smooth timelapse parks on the tower every layer, and "No sparse layers" leaves layers out of it.
 * BambuStudio only announces that it changed the older of the two choices; here it can be refused.
 */
function partialTowerQuestion(key: string, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  const isConflict = c.bool('enable_prime_tower') && c.bool('wipe_tower_no_sparse_layers') && c.enum('timelapse_type') === '1'
  if (!isConflict) return null
  const keepSmoothTimelapse = { wipe_tower_no_sparse_layers: '0' }
  const keepPartialTower = { timelapse_type: '0' }
  const choseTimelapse = key === 'timelapse_type'
  return {
    message: text('process.question.partial-tower'),
    listsChanges: false,
    acceptLabel: choseTimelapse ? text('process.question.partial-tower-off') : text('process.question.timelapse-traditional'),
    acceptChanges: choseTimelapse ? keepSmoothTimelapse : keepPartialTower,
    declineLabel: text('process.question.undo'),
    declineChanges: choseTimelapse ? keepPartialTower : keepSmoothTimelapse
  }
}

function tallerTowerQuestion(key: string, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  if (!c.bool('enable_prime_tower') || !c.bool('precise_z_height')) return null
  return {
    message: text('process.question.precise-height-tower'),
    listsChanges: false,
    acceptLabel: text('process.question.keep-both'),
    acceptChanges: {},
    declineLabel: text('process.question.undo'),
    declineChanges: { [key]: '0' }
  }
}

function objectByObjectQuestion(edit: ProcessSettingEdit, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  if (c.enum('print_sequence') !== 'by object' || !BED_SLINGER_MODEL.test(edit.printerModel)) return null
  return {
    message: text('process.question.by-object-timelapse'),
    listsChanges: false,
    acceptLabel: text('process.question.by-object-keep'),
    acceptChanges: {},
    declineLabel: text('process.question.by-layer'),
    declineChanges: { print_sequence: 'by layer' }
  }
}

function ironingSpeedQuestion(config: ProcessConfig, c: ProcessConfigAccessor): ProcessSettingQuestion | null {
  const speed = config.top_surface_speed
  if (c.enum('ironing_type') === 'no ironing' || speed === undefined) return null
  // Columns holding `nil` are not a speed, and never compare as too fast.
  const slowed = (value: string): string =>
    Number.parseFloat(value) > IRONING_TOP_SURFACE_SPEED ? String(IRONING_TOP_SURFACE_SPEED) : value
  const next = Array.isArray(speed) ? speed.map(slowed) : slowed(speed)
  if (String(next) === String(speed)) return null
  return {
    message: text('process.question.ironing-speed'),
    listsChanges: true,
    acceptLabel: text('process.question.change-settings'),
    acceptChanges: { top_surface_speed: next },
    declineLabel: text('process.question.keep-settings'),
    declineChanges: {}
  }
}

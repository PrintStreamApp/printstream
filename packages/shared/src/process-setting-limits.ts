/**
 * Limits on process settings that depend on more than the setting itself: how deep painted colours may
 * go, and which settings a print with several nozzle sizes takes out of the user's hands.
 */
import { createProcessConfigAccessor, type ProcessConfig, type ProcessConfigAccessor } from './process-settings.js'

/**
 * Settings the engine picks per nozzle size in a print that mixes sizes, whatever the project says.
 * The process half of BambuStudio's `is_multi_nozzle_auto_option`, less the support gaps: those have a
 * project setting of their own ({@link PROJECT_ONLY_PROCESS_KEYS}) that is shown in their place.
 */
export const MIXED_NOZZLE_AUTO_PROCESS_KEYS: ReadonlySet<string> = new Set([
  'ironing_inset',
  'wall_loops',
  'top_shell_layers',
  'bottom_shell_layers',
  'top_shell_thickness',
  'bottom_shell_thickness',
  'top_color_penetration_layers',
  'bottom_color_penetration_layers',
  'prime_tower_feedrate_factor',
  'prime_tower_line_width',
  'prime_tower_ramming_line_width'
])

/** Settings that belong to a project and mean nothing in a saved preset. */
export const PROJECT_ONLY_PROCESS_KEYS: readonly string[] = [
  'project_support_top_z_distance',
  'project_support_bottom_z_distance'
]

const EPSILON = 1e-4

/**
 * How many solid layers one side really gets. The engine keeps adding layers until both the count
 * and the thickness are met; a thickness of zero does not count, and zero layers means an open side.
 */
function solidLayers(c: ProcessConfigAccessor, side: 'top' | 'bottom'): number {
  const layers = c.int(`${side}_shell_layers`)
  if (layers <= 0) return 0
  const thickness = c.num(`${side}_shell_thickness`)
  const layerHeight = c.num('layer_height')
  const layersForThickness = thickness > EPSILON && layerHeight > EPSILON
    ? Math.ceil((thickness - EPSILON) / layerHeight)
    : 0
  return Math.max(layers, layersForThickness)
}

/**
 * The paint depths that go past the solid layers, with the depth each can have. Deeper paint would
 * colour the sparse infill, which fails to print.
 *
 * Not part of `validateProcessConfig`, which runs on every keystroke: typing "10" into the shell
 * layers passes through "1", and would shrink the paint depth for good on the way.
 */
export function excessPaintDepths(config: ProcessConfig): ProcessConfig {
  const c = createProcessConfigAccessor(config)
  const limited: ProcessConfig = {}
  for (const side of ['top', 'bottom'] as const) {
    const key = `${side}_color_penetration_layers`
    const limit = solidLayers(c, side)
    if (c.has(key) && limit > 0 && c.int(key) > limit) limited[key] = String(limit)
  }
  return limited
}

/**
 * Bridges explicit pressure-advance overrides to Bambu's filament activation script.
 * Studio ignores enable_pressure_advance on Bambu machines. Its filament-start hook runs
 * after machine startup and on material changes, so the K applies to the active tool only.
 * Other printer families retain their slicer's native pressure-advance implementation.
 */
import { canonicalBambuModelKey } from './bambu-model-keys.js'
import type { ProcessConfig } from './process-settings.js'
import { MAX_PA_K_VALUE } from './pressure-advance-limits.js'
import { pressureAdvanceModeSchema } from './calibration.js'
import { bambuPressureAdvanceGcode, PRESSURE_ADVANCE_MODE_SETTING } from './pressure-advance-gcode.js'

const START = '; PrintStream pressure advance begin'
const END = '; PrintStream pressure advance end'

/** Preserve the user's script, replacing only a previously generated K block. */
export function withFilamentPressureAdvance(
  record: Record<string, unknown>,
  overrides: Record<number, ProcessConfig>,
  configs: Array<ProcessConfig | null>
): Record<number, ProcessConfig> {
  if (!canonicalBambuModelKey(record.printer_model)) return overrides
  const next = { ...overrides }
  for (const [position, settings] of Object.entries(overrides)) {
    const index = Number(position) - 1
    const stored = record.filament_start_gcode
    const script = first(settings.filament_start_gcode)
      ?? (Array.isArray(stored) ? first(stored[index]) : first(stored))
      ?? first(configs[index]?.filament_start_gcode)
      ?? ''
    const written = pressureAdvanceSlotSettings(settings, script)
    if (written) next[Number(position)] = written
  }
  return next
}

/**
 * One slot's overrides after {@link withFilamentPressureAdvance}, for a checker that must compare a
 * prepared project against the overrides the user selected (see `filamentSlotOverridesAsWritten`).
 *
 * The writer consumes the internal mode key and appends a generated K block to
 * `filament_start_gcode`, so neither appears in the file as selected. A checker that compared the
 * selection verbatim refused every slice carrying a saved pressure-advance calibration. Only a
 * script the user overrode is predicted; a script taken from the project or preset is not part of
 * the selection, so it is left out of the result.
 *
 * @throws when the selected K is out of range, exactly as the writer does
 */
export function pressureAdvanceOverridesAsWritten(
  record: Record<string, unknown>,
  overrides: Record<string, string | string[]>
): Record<string, string | string[]> {
  if (!canonicalBambuModelKey(record.printer_model)) return overrides
  const userScript = first(overrides.filament_start_gcode)
  const written = pressureAdvanceSlotSettings(overrides, userScript ?? '')
  if (!written) return overrides
  const result = { ...written } as Record<string, string | string[]>
  if (userScript === undefined) delete result.filament_start_gcode
  return result
}

/**
 * The pressure-advance rewrite of one slot's overrides, or null when the slot does not select
 * pressure advance on or off. `script` is the slot's effective start script before the rewrite.
 */
function pressureAdvanceSlotSettings(settings: ProcessConfig, script: string): ProcessConfig | null {
  const enabled = first(settings.enable_pressure_advance)
  if (enabled !== '1' && enabled !== '0') return null
  const raw = first(settings.pressure_advance)
  const k = raw == null || raw.trim() === '' ? NaN : Number(raw)
  if (enabled === '1' && (!Number.isFinite(k) || k < 0 || k > MAX_PA_K_VALUE)) {
    throw new Error(`Bambu K value must be between 0 and ${MAX_PA_K_VALUE}`)
  }
  const clean = script.replace(/; PrintStream pressure advance begin\r?\n[\s\S]*?; PrintStream pressure advance end\r?\n?/g, '')
  // Do not set K to zero for Off: that would disable the printer's own compensation.
  const mode = pressureAdvanceModeSchema.parse(first(settings[PRESSURE_ADVANCE_MODE_SETTING]) ?? 'native')
  const suffix = enabled === '1' ? `${START}\n${bambuPressureAdvanceGcode(k, mode)}\n${END}\n` : ''
  const engineSettings = { ...settings }
  delete engineSettings[PRESSURE_ADVANCE_MODE_SETTING]
  return {
    ...engineSettings,
    filament_start_gcode: clean + (clean && !clean.endsWith('\n') ? '\n' : '') + suffix
  }
}

function first(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

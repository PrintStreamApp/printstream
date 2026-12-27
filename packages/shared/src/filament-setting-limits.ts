/**
 * Limits and cautions for filament settings that the settings catalogue cannot express, because they
 * depend on the printer or on another setting.
 */
import { canonicalBambuModelKey } from './bambu-model-keys.js'
import { text, type LocalizedText } from './messages/localized-text.js'
import { createProcessConfigAccessor, type ProcessConfig } from './process-settings.js'

/** Beds that cannot reach the 120 degrees the settings allow (`bed_temperature_limit` in Bambu's printer files). */
const BED_TEMPERATURE_LIMITS: Readonly<Record<string, number>> = {
  P1P: 100,
  P1S: 100,
  X1E: 110,
  A1: 100,
  A1MINI: 80,
  A2L: 80
}

/**
 * The hottest bed a printer allows, or undefined when it has no limit of its own.
 *
 * @param printer anything that names the model: a model key, or a printer preset
 */
export function printerBedTemperatureLimit(printer: string | null | undefined): number | undefined {
  const model = canonicalBambuModelKey(printer)
  return model === null ? undefined : BED_TEMPERATURE_LIMITS[model.toUpperCase()]
}

/** Cautions about temperatures that are allowed but unlikely to print well. Nothing is changed. */
export function filamentSettingAdvice(config: ProcessConfig): LocalizedText[] {
  const c = createProcessConfigAccessor(config)
  const advice: LocalizedText[] = []
  const low = c.num('nozzle_temperature_range_low')
  const high = c.num('nozzle_temperature_range_high')
  // Zero means the preset recommends nothing, and an unset temperature reads as zero.
  const temperatures = [c.num('nozzle_temperature_initial_layer'), c.num('nozzle_temperature')].filter((value) => value > 0)
  if (high > 0 && temperatures.some((value) => value > high)) {
    advice.push(text('filament.advice.nozzle-too-hot', { limit: high }))
  }
  if (low > 0 && temperatures.some((value) => value < low)) {
    advice.push(text('filament.advice.nozzle-too-cold', { limit: low }))
  }

  // -1 leaves the interface temperature to the engine.
  const interfaceTemperature = c.has('filament_tower_interface_print_temp') ? c.num('filament_tower_interface_print_temp') : -1
  if (interfaceTemperature >= 0 && interfaceTemperature < c.num('nozzle_temperature')) {
    advice.push(text('filament.advice.tower-interface-too-cold'))
  }
  return advice
}

import assert from 'node:assert/strict'
import test from 'node:test'
import { filamentSettingAdvice, printerBedTemperatureLimit } from './filament-setting-limits.js'
import { applyFilamentConfigDefaults, filamentSettingsCatalog, isFilamentSettingRelevant } from './filament-settings.js'

const keys = (config: Record<string, string>) => filamentSettingAdvice(config).map((advice) => advice.key)

test('a nozzle temperature outside the recommended range is pointed out, not changed', () => {
  const range = { nozzle_temperature_range_low: '190', nozzle_temperature_range_high: '230' }
  assert.deepEqual(keys({ ...range, nozzle_temperature: '220', nozzle_temperature_initial_layer: '220' }), [])
  assert.deepEqual(keys({ ...range, nozzle_temperature: '220', nozzle_temperature_initial_layer: '240' }), ['filament.advice.nozzle-too-hot'])
  assert.deepEqual(keys({ ...range, nozzle_temperature: '180' }), ['filament.advice.nozzle-too-cold'])
  assert.deepEqual(keys({ nozzle_temperature_range_low: '0', nozzle_temperature_range_high: '0', nozzle_temperature: '300' }), [])
})

test('the tower interface may be left automatic, but not set colder than the print', () => {
  assert.deepEqual(keys({ nozzle_temperature: '220', filament_tower_interface_print_temp: '-1' }), [])
  assert.deepEqual(keys({ nozzle_temperature: '220', filament_tower_interface_print_temp: '200' }), ['filament.advice.tower-interface-too-cold'])
})

test('beds with a limit of their own are known by model key and by preset name', () => {
  assert.deepEqual(['A1mini', 'Bambu Lab A1 mini 0.4 nozzle', 'A1', 'X1C', null].map(printerBedTemperatureLimit), [80, 80, 100, undefined, undefined])
})

test('limits BambuStudio writes as named constants or enforces in its tab are in the catalogue', () => {
  const { nozzle_temperature: nozzle, filament_max_volumetric_speed: speed } = filamentSettingsCatalog.options
  assert.deepEqual([nozzle?.min, nozzle?.max, speed?.min], [165, 360, 0.5])
})

test('filament switch retraction stays off in presets that never mention it, and is only for racked printers', () => {
  const key = 'filament_retract_length_toolchange'
  assert.equal(applyFilamentConfigDefaults({})[key], 'nil')
  assert.equal(applyFilamentConfigDefaults({ [key]: '4' })[key], '4')
  assert.deepEqual(['H3C', 'X1C'].map((model) => isFilamentSettingRelevant(key, model)), [true, false])
})

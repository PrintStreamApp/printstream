import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  clashingTemperatureTypes,
  FILAMENT_TEMPERATURE_TYPES,
  isClassifiedFilamentType,
  isHighTemperatureFilamentType,
  isLowTemperatureFilamentType
} from './filament-temperature-class.js'

const vendoredLists = fileURLToPath(new URL('../../../tmp/bambustudio-src/resources/info/filament_info.json', import.meta.url))

test('a plate clashes only when it has both a hot and a cool material', () => {
  assert.deepEqual(clashingTemperatureTypes(['ABS', 'PLA', 'ABS']), ['PLA', 'ABS'])
  assert.deepEqual(clashingTemperatureTypes(['PLA', 'PETG', 'TPU']), [])
  assert.deepEqual(clashingTemperatureTypes(['ABS', 'PC']), [])
  assert.deepEqual(clashingTemperatureTypes([]), [])
})

test('a material that goes with both, or that nobody classified, is left out', () => {
  assert.deepEqual(clashingTemperatureTypes(['HIPS', 'ABS', 'Mystery']), [])
  assert.deepEqual(clashingTemperatureTypes(['HIPS', 'PLA', 'ABS']), ['PLA', 'ABS'])
})

test('a product name is not a type', () => {
  assert.deepEqual(['ABS', 'PLA', 'HIPS', 'Bambu ABS'].map(isClassifiedFilamentType), [true, true, true, false])
})

test('a support filament counts as its base material', () => {
  assert.deepEqual(clashingTemperatureTypes(['ABS', 'PLA-S']), ['PLA', 'ABS'])
  assert.deepEqual(clashingTemperatureTypes(['PA-CF', 'PA-S']), [])
})

test('a grade a sliced file writes counts as its plain material', () => {
  // Bambu Studio 2.9.2.65 writes "PLA-BASIC" for Bambu PLA Basic, where its preset says "PLA".
  assert.deepEqual(clashingTemperatureTypes(['ABS', 'PLA-BASIC', 'PLA']), ['PLA', 'ABS'])
  assert.deepEqual(clashingTemperatureTypes(['ASA', 'PETG-HF', 'PLA Matte']), ['PETG', 'PLA', 'ASA'])
  assert.deepEqual(clashingTemperatureTypes(['PETG-HF', 'PLA-BASIC']), [])
  assert.deepEqual(clashingTemperatureTypes(['ABS', 'PLA-CF']), ['PLA-CF', 'ABS'], 'a type with its own entry stays itself')
  assert.deepEqual(['PLA-BASIC', 'PLA-S', 'ABS'].map(isLowTemperatureFilamentType), [true, true, false])
  assert.deepEqual(['PA-S', 'ABS', 'PETG-HF'].map(isHighTemperatureFilamentType), [true, true, false])
})

test('the lists match the vendored BambuStudio source', { skip: !existsSync(vendoredLists) }, () => {
  const lists = JSON.parse(readFileSync(vendoredLists, 'utf8')) as Record<string, string[]>
  assert.deepEqual([...FILAMENT_TEMPERATURE_TYPES.high], lists.high_temp_filament)
  assert.deepEqual([...FILAMENT_TEMPERATURE_TYPES.low], lists.low_temp_filament)
  assert.deepEqual([...FILAMENT_TEMPERATURE_TYPES.either], lists.high_low_compatible_filament)
})

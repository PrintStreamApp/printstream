import assert from 'node:assert/strict'
import test from 'node:test'
import { extrudersWithTooManyNozzleSizes, installedNozzleLayout } from './installed-nozzles.js'

const manual = { filament_map_mode: 'Manual', filament_settings_id: ['A', 'B', 'C'] }

test('a hand-made grouping may not give an extruder more sizes than it has nozzles', () => {
  const h2d = { ...manual, extruder_max_nozzle_count: ['1', '1'], physical_extruder_map: ['1', '0'] }
  assert.deepEqual(extrudersWithTooManyNozzleSizes({ ...h2d, filament_map: ['1', '1', '2'] }, ['0.2', '0.4', '0.4']), [1])
  assert.deepEqual(extrudersWithTooManyNozzleSizes({ ...h2d, filament_map: ['1', '2', '2'] }, ['0.2', '0.4', '0.40']), [])
})

test('a rack extruder may carry as many sizes as it holds hotends', () => {
  const h2c = { ...manual, extruder_max_nozzle_count: ['1', '6'], physical_extruder_map: ['1', '0'], filament_map: ['2', '2', '2'] }
  assert.deepEqual(extrudersWithTooManyNozzleSizes(h2c, ['0.2', '0.4', '0.6']), [])
})

test('an automatic grouping and an unreadable map are not judged', () => {
  const h2d = { extruder_max_nozzle_count: ['1', '1'], physical_extruder_map: ['1', '0'], filament_settings_id: ['A', 'B'] }
  assert.deepEqual(extrudersWithTooManyNozzleSizes({ ...h2d, filament_map_mode: 'Auto For Flush', filament_map: ['1', '1'] }, ['0.2', '0.4']), [])
  assert.deepEqual(extrudersWithTooManyNozzleSizes({ ...h2d, filament_map_mode: 'Manual', filament_map: ['1'] }, ['0.2', '0.4']), [])
})

test('the layout follows the machine: the rack extruder takes the right-hand hotends', () => {
  const inventory = {
    nozzles: [
      { extruderId: 0, diameter: '0.4', flow: 'high' as const },
      { extruderId: 0, diameter: '0.40', flow: 'standard' as const },
      { extruderId: 1, diameter: '0.4', flow: 'standard' as const }
    ],
    amsNozzleIndex: null
  }
  assert.deepEqual(installedNozzleLayout({ nozzle_diameter: ['0.4', '0.4'], extruder_max_nozzle_count: ['1', '6'] }, inventory), {
    counts: [1, 2], sizes: ['0.4', '0.4', '0.4'], flows: ['standard', 'high', 'standard'], amsNozzleIndex: null
  })
})

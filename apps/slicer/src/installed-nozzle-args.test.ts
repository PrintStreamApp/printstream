import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SlicingNozzleInventory } from '@printstream/shared'
import { buildInstalledNozzleArgs, resolveInstalledNozzleLayout } from './installed-nozzle-args.js'

const h3c = { printer_model: 'Bambu Lab H3C', nozzle_diameter: ['0.4'], extruder_max_nozzle_count: ['9'] }
const h2c = { printer_model: 'Bambu Lab H2C', nozzle_diameter: ['0.4', '0.4'], extruder_max_nozzle_count: ['1', '6'] }

const hotend = (extruderId: number, diameter = '0.4', flow: SlicingNozzleInventory['nozzles'][number]['flow'] = 'standard') =>
  ({ extruderId, diameter, flow })

/** The arguments a slice would get for a project and a printer. */
function args(projectSettings: Record<string, unknown>, inventory: SlicingNozzleInventory | null, engineVersion = '2.9.2.65'): string[] {
  return buildInstalledNozzleArgs(resolveInstalledNozzleLayout({ projectSettings, inventory, engineVersion }))
}

test('a rack with fewer hotends and mixed flow is passed as it is', () => {
  const inventory = { nozzles: [hotend(0), hotend(0, '0.4', 'high'), hotend(0, '0.4', 'tpu-285')], amsNozzleIndex: null }
  assert.deepEqual(args(h3c, inventory), [
    '--extruder-nozzle-count', '3',
    '--extruder-nozzle-volume-type', 'Standard,High Flow,TPU285',
    '--extruder-nozzle-diameter', '0.4,0.4,0.4'
  ])
})

test('the hotend an AMS feeds is named by its place among the installed ones', () => {
  const inventory = { nozzles: [hotend(0), hotend(0)], amsNozzleIndex: 1 }
  assert.deepEqual(args(h3c, inventory).slice(-2), ['--ams-nozzle-idx', '1'])
})

test('the H2C lists its left nozzle first, as its machine does, and never an AMS hotend', () => {
  const inventory = { nozzles: [hotend(0, '0.4', 'high'), hotend(0), hotend(1)], amsNozzleIndex: 0 }
  assert.deepEqual(args(h2c, inventory), [
    '--extruder-nozzle-count', '1,2',
    '--extruder-nozzle-volume-type', 'Standard,High Flow,Standard',
    '--extruder-nozzle-diameter', '0.4,0.4,0.4'
  ])
})

test('anything unclear leaves the engine with what it assumed before', () => {
  const full = { nozzles: [hotend(0), hotend(0)], amsNozzleIndex: null }
  assert.deepEqual(args(h3c, null), [])
  assert.deepEqual(args(h3c, full, '2.8.2.61'), [], 'older engines do not know the size and AMS arguments')
  assert.deepEqual(args({ ...h3c, extruder_max_nozzle_count: ['1'] }, full), [], 'not a rack machine')
  assert.deepEqual(args({ ...h3c, extruder_max_nozzle_count: ['1', '1'] }, full), [], 'two fixed nozzles')
  assert.deepEqual(args({ ...h3c, extruder_max_nozzle_count: ['2'] }, { nozzles: [hotend(0), hotend(0), hotend(0)], amsNozzleIndex: null }), [], 'more hotends than the rack holds')
  assert.deepEqual(args(h2c, full), [], 'an extruder without a nozzle would get an invented one')
  assert.deepEqual(args(h3c, { nozzles: [hotend(1)], amsNozzleIndex: null }), [], 'a left nozzle on a one-extruder machine')
})

test('a project sliced for a size the rack does not carry is left alone', () => {
  const inventory = { nozzles: [hotend(0), hotend(0, '0.2')], amsNozzleIndex: null }
  assert.deepEqual(args({ ...h3c, nozzle_diameter: ['0.6'] }, inventory), [])
  const mixed = { ...h3c, multi_nozzle_diameter_mode: '1', filament_diameter_map: ['0.4', '0.6'] }
  assert.deepEqual(args(mixed, inventory), [])
  assert.notDeepEqual(args({ ...mixed, filament_diameter_map: ['0.4', '0.2'] }, inventory), [])
})

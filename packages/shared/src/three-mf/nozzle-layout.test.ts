import assert from 'node:assert/strict'
import test from 'node:test'
import { clearPreviousNozzleLayout, readExtruderNozzleStats, setExtruderNozzleStats } from './nozzle-layout.js'

const layout = {
  extruder_nozzle_stats: ['Standard#2', 'Standard#1'],
  extruder_nozzle_stats_new: ['Standard#2', 'Standard#1'],
  extruder_nozzle_count: ['1', '1'],
  extruder_nozzle_diameter: ['0.4', '0.2'],
  multi_nozzle_diameter_mode: '1',
  filament_diameter_map: ['0.4', '0.2']
}

test('both copies of the nozzle counts change together, and an older project gains no new key', () => {
  const newer: Record<string, unknown> = { ...layout }
  setExtruderNozzleStats(newer, ['Standard#1', 'Standard#2'])
  assert.deepEqual([newer.extruder_nozzle_stats, newer.extruder_nozzle_stats_new], [['Standard#1', 'Standard#2'], ['Standard#1', 'Standard#2']])

  const older: Record<string, unknown> = {}
  setExtruderNozzleStats(older, ['Standard#1'])
  assert.deepEqual(older, { extruder_nozzle_stats: ['Standard#1'] })
})

test('the newer copy is the one that counts', () => {
  assert.deepEqual(readExtruderNozzleStats({ extruder_nozzle_stats: ['old'], extruder_nozzle_stats_new: ['new'] }), ['new'])
  assert.deepEqual(readExtruderNozzleStats({ extruder_nozzle_stats: ['old'], extruder_nozzle_stats_new: [] }), ['old'])
})

test('a project keeps its nozzles on the same printer and loses them on another', () => {
  const same = clearPreviousNozzleLayout({ ...layout, printer_model: 'Bambu Lab H2D' }, 'Bambu Lab H2D')
  assert.deepEqual(same.extruder_nozzle_diameter, ['0.4', '0.2'])

  const rack = clearPreviousNozzleLayout({ ...layout, printer_model: 'Bambu Lab H3C' }, 'Bambu Lab H2D')
  assert.equal('extruder_nozzle_diameter' in rack || 'extruder_nozzle_stats_new' in rack || 'extruder_nozzle_stats' in rack, false)
  const unknown = clearPreviousNozzleLayout({ ...layout, printer_model: 'Bambu Lab H3C' }, undefined)
  assert.deepEqual(unknown.extruder_nozzle_stats, ['Standard#2', 'Standard#1'], 'kept when nobody knows whose counts they are')
  assert.deepEqual(rack.filament_diameter_map, ['0.4', '0.2'], 'this printer can mix sizes too')

  const single = clearPreviousNozzleLayout({ ...layout, printer_model: 'Bambu Lab P1S' }, 'Bambu Lab H2D')
  assert.equal('filament_diameter_map' in single || 'multi_nozzle_diameter_mode' in single, false)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyNozzleSizesToProjectSettings,
  applyNozzleSizesToProjectSettingsJson,
  assumedInstalledNozzleSizes,
  projectMixedNozzleMinEngine,
  readProjectNozzleSizes, purgeLayerHeight } from './nozzle-sizes.js'

const rack = { printer_model: 'Bambu Lab H3C', nozzle_diameter: ['0.4'], extruder_max_nozzle_count: ['9'], filament_settings_id: ['a', 'b', 'c'] }

test('sizes round-trip through a project, and every slot gets one', () => {
  const mixed = applyNozzleSizesToProjectSettings(rack, [0.4, 0.2])
  assert.deepEqual(readProjectNozzleSizes(mixed), ['0.4', '0.2', '0.4'])
  assert.deepEqual(applyNozzleSizesToProjectSettings(mixed, [null, null, null]), rack, 'null turns the mode off')
  assert.equal(applyNozzleSizesToProjectSettings(mixed, [undefined, undefined]), mixed, 'undefined leaves it alone')
  assert.equal(readProjectNozzleSizes(rack), null)
  assert.equal(readProjectNozzleSizes({ ...mixed, multi_nozzle_diameter_mode: '0' }), null)
})

test('unreadable settings and filaments without an opinion pass through untouched', () => {
  assert.equal(applyNozzleSizesToProjectSettingsJson('{broken', [{ nozzleDiameter: 0.2 }]), '{broken')
  assert.equal(applyNozzleSizesToProjectSettingsJson('{ }', [{}]), '{ }')
})

test('a rack is assumed to hold every size, with the project size in the spare places', () => {
  assert.deepEqual(assumedInstalledNozzleSizes(rack, ['0.4', '0.2', '0.2']), ['0.4', '0.2', '0.2', '0.4', '0.4', '0.4', '0.4', '0.4', '0.4'])
  assert.deepEqual(assumedInstalledNozzleSizes({ ...rack, extruder_max_nozzle_count: ['2'] }, ['0.4', '0.4', '0.2']), ['0.4', '0.2'])
})

test('two fixed nozzles take the size of the filaments sent to each', () => {
  const dual = { nozzle_diameter: ['0.4', '0.4'], extruder_max_nozzle_count: ['1', '1'] }
  assert.deepEqual(assumedInstalledNozzleSizes(dual, ['0.4', '0.2']), ['0.4', '0.2'])
  assert.deepEqual(assumedInstalledNozzleSizes({ ...dual, filament_map_mode: 'Manual', filament_map: ['2', '1'] }, ['0.4', '0.2']), ['0.2', '0.4'])
})

test('each printer that can mix sizes has its own oldest engine', () => {
  assert.equal(projectMixedNozzleMinEngine(rack), '2.9.1.70')
  assert.equal(projectMixedNozzleMinEngine({ printer_model: 'Bambu Lab H2D' }), '2.9.2.62')
  assert.equal(projectMixedNozzleMinEngine({ printer_model: 'Bambu Lab P1S' }), null)
  assert.equal(projectMixedNozzleMinEngine({}), null)
})

test('the prime tower is sized by the layers the nozzles can really merge', () => {
  const project = (sizes: string[]) => ({ multi_nozzle_diameter_mode: '1', nozzle_diameter: ['0.4'], filament_diameter_map: sizes })
  assert.equal(purgeLayerHeight({ nozzle_diameter: ['0.4'] }, 0.2), 0.2, 'one size slices as it always did')
  assert.equal(purgeLayerHeight(project(['0.4', '0.4']), 0.2), 0.2)
  assert.equal(purgeLayerHeight(project(['0.4', '0.2']), 0.2), 0.1, 'a 0.2 nozzle tops out at 0.14')
  assert.equal(purgeLayerHeight(project(['0.4', '0.2']), 0.1), 0.05)
  assert.equal(purgeLayerHeight(project(['0.4', '0.6']), 0.2), 0.2)
})

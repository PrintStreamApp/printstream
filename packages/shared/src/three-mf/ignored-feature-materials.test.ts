import assert from 'node:assert/strict'
import test from 'node:test'
import { extractProjectProcessConfig } from '../three-mf-project-config.js'
import { applyProcessProfileToProjectSettings } from '../machine-retarget.js'
import { applyProcessPresetBinding } from '../process-preset-binding.js'
import {
  dropIgnoredFeatureMaterials, ignoredFeatureMaterialKeys, withChosenFeatureMaterials, withoutIgnoredFeatureMaterials
} from './ignored-feature-materials.js'

const old = { version: '02.00.02.01', wall_filament: '1', sparse_infill_filament: '1', solid_infill_filament: '1', wall_loops: '2' }

test('a project from before 2.4 does not ask for material 1, it just holds the old default', () => {
  assert.deepEqual(withoutIgnoredFeatureMaterials(old), {
    version: '02.00.02.01', wall_filament: '0', sparse_infill_filament: '0', solid_infill_filament: '0', wall_loops: '2'
  })
  assert.equal(ignoredFeatureMaterialKeys({ ...old, version: undefined }).length, 3, 'an unknown version counts as old')
  assert.equal(extractProjectProcessConfig(old)?.config.wall_filament, '0', 'the settings dialog agrees')
})

test('a material someone chose is kept', () => {
  assert.deepEqual(ignoredFeatureMaterialKeys({ ...old, version: '02.04.00.70' }), [], 'the default is 0 there')
  assert.deepEqual(ignoredFeatureMaterialKeys({ ...old, different_settings_to_system: ['wall_loops;wall_filament', '', ''] }),
    ['sparse_infill_filament', 'solid_infill_filament'])
  assert.deepEqual(ignoredFeatureMaterialKeys({ ...old, wall_filament: '2' }), ['sparse_infill_filament', 'solid_infill_filament'])
})

test('a project with nothing to drop keeps its exact bytes', () => {
  const text = '{ "version": "02.09.02.65",  "wall_filament": "1" }'
  assert.equal(dropIgnoredFeatureMaterials(text), text)
  assert.equal(dropIgnoredFeatureMaterials('not json'), 'not json')
  assert.equal(JSON.parse(dropIgnoredFeatureMaterials(JSON.stringify(old))).wall_filament, '0')
})

test('material 1 picked in a preset stays a choice, in the preset and in a project that uses it', () => {
  const picked = withChosenFeatureMaterials({ wall_filament: '1', wall_loops: '2' })
  assert.deepEqual(ignoredFeatureMaterialKeys(picked), [])
  const plain = { wall_filament: '0' }
  assert.equal(withChosenFeatureMaterials(plain), plain)

  const project: Record<string, unknown> = { wall_filament: '1', wall_loops: '2', filament_colour: ['#FFFFFF'] }
  applyProcessPresetBinding(project, { wall_filament: '1', wall_loops: '2' }, { name: 'Mine', parentName: null })
  assert.deepEqual(ignoredFeatureMaterialKeys(project), [])
})

test('a preset that does not name these settings does not turn the old default into a choice', () => {
  const project = { ...old, filament_colour: ['#FFFFFF', '#000000'], different_settings_to_system: ['', '', '', ''] }
  const authored = applyProcessProfileToProjectSettings(project, { name: 'Other brand', layer_height: '0.2' })
  assert.equal(authored.wall_filament, '0')
  assert.deepEqual(ignoredFeatureMaterialKeys({ ...authored, wall_filament: '1' }).includes('wall_filament'), false, 'it is settled from here on')
})

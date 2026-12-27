import assert from 'node:assert/strict'
import test from 'node:test'
import { computeProcessFieldStates, defaultProcessVisibilityContext } from '../process-settings.js'
import { buildThreeMfIndex, type ModelSettingsPlateMetadata } from './index-parser.js'

const plate = (index: number, objects: ModelSettingsPlateMetadata['objects']): ModelSettingsPlateMetadata => ({
  index, objects, usedFilamentIds: objects.length > 0 ? [1] : [], name: null, thumbnailFile: null, bedTypeOverride: null,
  printSequence: null, firstLayerFilamentSequence: null, otherLayerFilamentSequences: null, spiralMode: null, locked: false
})
const project = (settings: Record<string, unknown>) => JSON.stringify({
  filament_colour: ['#FFFFFF', '#000000', '#FF0000'], filament_type: ['PLA', 'PLA', 'PLA'], ...settings
})

test('a wall material chosen for the whole project is used on every plate with a model', () => {
  const index = buildThreeMfIndex(null, project({ wall_filament: '3', sparse_infill_filament: '0' }), [plate(1, [{ id: 1, name: 'Box' }]), plate(2, [])])
  assert.deepEqual(index.featureFilamentIds, [3])
  assert.ok(index.plates[0]?.filaments.some((filament) => filament.id === 3))
  assert.equal(index.plates[1]?.filaments.some((filament) => filament.id === 3), false, 'nothing prints on an empty plate')
})

test('a material number past the list means none', () => {
  const index = buildThreeMfIndex(null, project({ wall_filament: '9' }), [plate(1, [{ id: 1, name: 'Box' }])])
  assert.equal(index.featureFilamentIds, undefined)
})

test('project-wide wall and infill materials are offered only where the engine uses them', () => {
  const shows = (context: object) => {
    const { states } = computeProcessFieldStates({}, { ...defaultProcessVisibilityContext, ...context })
    return ['wall_filament', 'sparse_infill_filament', 'solid_infill_filament'].map((key) => states.get(key)?.visible !== false)
  }
  assert.deepEqual(shows({ engineVersion: '2.9.1.70' }), [true, true, true])
  assert.deepEqual(shows({ engineVersion: '2.8.2.61' }), [false, false, false])
  assert.deepEqual(shows({}), [false, false, false], 'an unknown engine might ignore them')
  assert.deepEqual(shows({ isGlobalConfig: false }), [true, true, true], 'a single object could always have its own')
})

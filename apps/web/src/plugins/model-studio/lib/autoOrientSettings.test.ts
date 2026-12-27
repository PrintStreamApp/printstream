import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autoOrientOptionsFrom, coolingDirectionOf, parseProjectSettings } from './autoOrientSettings'

test('the overhang threshold comes from the most specific layer that states one', () => {
  // `OrientJob::get_orient_mesh`: the object's own `support_threshold_angle`, else the process.
  const projectConfig = { support_threshold_angle: '30' }
  const from = (objectOverrides: Record<string, string> | null, projectOverrides: Record<string, string> | null) =>
    autoOrientOptionsFrom({ objectOverrides, projectOverrides, projectConfig, machine: null }).overhangAngle
  assert.equal(from({ support_threshold_angle: '45' }, { support_threshold_angle: '20' }), 45)
  assert.equal(from({ wall_loops: '3' }, { support_threshold_angle: '20' }), 20)
  assert.equal(from(null, null), 30)

  // Nothing loaded yet: the option is left out, and the scoring uses Studio's default.
  const unloaded = autoOrientOptionsFrom({ objectOverrides: null, projectOverrides: null, projectConfig: undefined, machine: null })
  assert.equal('overhangAngle' in unloaded, false)
})

test('the fan turn needs an auxiliary fan that is on and a stated side', () => {
  assert.equal(coolingDirectionOf({ auxiliary_fan: '1', fan_direction: 'left' }), -1)
  assert.equal(coolingDirectionOf({ auxiliary_fan: '1', fan_direction: 'both' }), -1)
  assert.equal(coolingDirectionOf({ auxiliary_fan: '1', fan_direction: 'right' }), 1)
  assert.equal(coolingDirectionOf({ auxiliary_fan: '1', fan_direction: 'undefine' }), 0)
  assert.equal(coolingDirectionOf({ auxiliary_fan: '0', fan_direction: 'left' }), 0)
  assert.equal(coolingDirectionOf({ fan_direction: 'left' }), 0)
  assert.equal(coolingDirectionOf(null), 0)
})

test('stored project settings that do not parse read as absent', () => {
  assert.deepEqual(parseProjectSettings('{"auxiliary_fan":"1"}'), { auxiliary_fan: '1' })
  assert.equal(parseProjectSettings('{'), null)
  assert.equal(parseProjectSettings(null), null)
})

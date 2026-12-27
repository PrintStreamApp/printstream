import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  copyablePartSettings, copyableSettings, partSettingsClearedByPaste, partSettingsToPaste, settingsClearedByPaste
} from './settingsClipboard'

test('only a single object or part with settings of its own can be copied', () => {
  assert.deepEqual(copyableSettings([{ wall_loops: '4' }]), { wall_loops: '4' })
  assert.equal(copyableSettings([{}]), null)
  assert.equal(copyableSettings([{ wall_loops: '4' }, { wall_loops: '4' }]), null)
  assert.equal(copyableSettings([]), null)
})

test('a paste removes what the targets had and the source does not', () => {
  assert.deepEqual(
    settingsClearedByPaste([{ wall_loops: '2', brim_type: 'no_brim' }, { seam_position: 'back' }], { wall_loops: '4' }),
    ['brim_type', 'seam_position']
  )
})

test('a part is copied with the settings it takes from its object', () => {
  assert.deepEqual(copyablePartSettings([{ sparse_infill_density: '50%' }], { wall_loops: '5', enable_support: '1' }),
    { wall_loops: '5', sparse_infill_density: '50%' }, 'support belongs to objects only')
  assert.deepEqual(copyablePartSettings([{ wall_loops: '2' }], { wall_loops: '5' }), { wall_loops: '2' })
  assert.equal(copyablePartSettings([{}], {}), null)
  assert.equal(copyablePartSettings([{}, {}], { wall_loops: '5' }), null)
})

test('a pasted part prints like the copied one in another object, and keeps its material', () => {
  const project: Record<string, string> = { wall_loops: '2', sparse_infill_density: '15%', top_shell_layers: '5' }
  const projectValue = (key: string) => project[key]
  const copied = { wall_loops: '5', sparse_infill_density: '50%' }

  assert.deepEqual(partSettingsToPaste(copied, {}, projectValue), copied)
  // This object already gives 5 walls, and its 9 top layers are not what the copied part had.
  const pasted = partSettingsToPaste(copied, { wall_loops: '5', top_shell_layers: '9' }, projectValue)
  assert.deepEqual(pasted, { sparse_infill_density: '50%', top_shell_layers: '5' })
  assert.deepEqual(partSettingsToPaste(copied, { top_shell_layers: '9' }, () => undefined), copied, 'nothing is made up while the project loads')

  assert.deepEqual(partSettingsClearedByPaste([{ extruder: '2', wall_filament: '3', wall_loops: '4' }], pasted), ['wall_loops'])
})

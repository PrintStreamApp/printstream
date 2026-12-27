import assert from 'node:assert/strict'
import test from 'node:test'
import { excessPaintDepths } from './process-setting-limits.js'
import { linkedProcessEdits, processSettingQuestion } from './process-setting-questions.js'
import {
  applyProcessConfigDefaults,
  computeProcessFieldStates,
  defaultProcessVisibilityContext,
  getProcessFieldState,
  type ProcessConfig
} from './process-settings.js'

/** The question raised by setting `key`, on top of the catalogue's defaults and `others`. */
function ask(key: string, value: string | string[], others: ProcessConfig = {}, printerModel = 'X1C', defaults: ProcessConfig | null = null, before: ProcessConfig = {}) {
  const previous = { ...applyProcessConfigDefaults({}), ...others, ...before }
  return processSettingQuestion({ key, config: { ...previous, [key]: value }, previous, defaults, printerModel })
}

test('spiral vase asks for exactly the settings that differ, and is dropped when declined', () => {
  const question = ask('spiral_mode', '1', { wall_loops: '3', top_shell_layers: '0', sparse_infill_density: '15%', detect_thin_wall: '0' })
  assert.deepEqual(question?.acceptChanges, { wall_loops: '1', sparse_infill_density: '0%', ensure_vertical_shell_thickness: 'enabled' })
  assert.deepEqual(question?.declineChanges, { spiral_mode: '0' })
  assert.equal(ask('spiral_mode', '1', { wall_loops: '1', top_shell_layers: '0', sparse_infill_density: '0%' }), null)
  assert.equal(ask('spiral_mode', '0'), null)
})

test('the alternate extra wall can stay without its recommended settings, but not with spiral vase', () => {
  const recommended = ask('alternate_extra_wall', '1', { wall_loops: '4' })
  assert.equal(recommended?.acceptChanges.wall_loops, '2')
  assert.deepEqual(recommended?.declineChanges, {})
  assert.deepEqual(ask('alternate_extra_wall', '1', { spiral_mode: '1' })?.declineChanges, { alternate_extra_wall: '0' })
})

test('support ironing needs a solid interface, and only asks when there is one to iron', () => {
  const sparse = { enable_support: '1', support_interface_top_layers: '2', support_interface_spacing: '0.5' }
  assert.deepEqual(ask('enable_support_ironing', '1', sparse)?.acceptChanges, { support_interface_spacing: '0' })
  assert.equal(ask('enable_support_ironing', '1', { ...sparse, support_interface_pattern: 'grid' })?.acceptChanges.support_interface_pattern, 'auto')
  assert.equal(ask('enable_support_ironing', '1', { ...sparse, enable_support: '0' }), null)
})

test('full density asks only for patterns that cannot fill a layer', () => {
  const question = ask('sparse_infill_density', '100%', { sparse_infill_pattern: 'gyroid' }, 'X1C', { sparse_infill_density: '20%' })
  assert.deepEqual([question?.acceptChanges, question?.declineChanges], [{ sparse_infill_pattern: 'zig-zag' }, { sparse_infill_density: '20%' }])
  assert.equal(ask('sparse_infill_density', '100%', { sparse_infill_pattern: 'concentric' }), null)
})

test('turning the prime tower off asks when this print or printer needs it', () => {
  assert.equal(ask('enable_prime_tower', '0'), null)
  assert.equal(ask('enable_prime_tower', '0', {}, 'H3C')?.message.key, 'process.question.tower-nozzles')
  assert.equal(ask('enable_prime_tower', '0', { timelapse_type: '1' })?.message.key, 'process.question.tower-timelapse')
  assert.deepEqual(ask('timelapse_type', '1', { enable_prime_tower: '0' })?.acceptChanges, { enable_prime_tower: '1' })
  assert.equal(ask('timelapse_type', '1', { enable_prime_tower: '1' }), null)
})

test('printing by object asks on printers that move the bed', () => {
  assert.deepEqual(ask('print_sequence', 'by object', {}, 'A1mini')?.declineChanges, { print_sequence: 'by layer' })
  assert.equal(ask('print_sequence', 'by object', {}, 'X1C'), null)
})

test('ironing slows only the top surfaces that are too fast, leaving unset columns alone', () => {
  assert.deepEqual(ask('ironing_type', 'top', { top_surface_speed: ['200', 'nil', '80'] })?.acceptChanges, { top_surface_speed: ['100', 'nil', '80'] })
  assert.equal(ask('ironing_type', 'top', { top_surface_speed: ['100'] }), null)
})

test('density, support and support type take their companions along', () => {
  assert.deepEqual(linkedProcessEdits('sparse_infill_density', { sparse_infill_density: '30%' }), { skin_infill_density: '30%', skeleton_infill_density: '30%' })
  assert.deepEqual(linkedProcessEdits('enable_support', { enable_support: '0' }), {})
  assert.deepEqual(linkedProcessEdits('support_type', { support_type: 'tree(auto)' }), { support_style: 'default' })
})

test('paint stays inside the solid layers, counted by layers or thickness, whichever is more', () => {
  const shell = { layer_height: '0.2', top_shell_layers: '3', top_shell_thickness: '1', top_color_penetration_layers: '7' }
  assert.deepEqual(excessPaintDepths(shell), { top_color_penetration_layers: '5' })
  assert.deepEqual(excessPaintDepths({ ...shell, top_shell_thickness: '0' }), { top_color_penetration_layers: '3' })
  assert.deepEqual(excessPaintDepths({ ...shell, top_shell_layers: '0' }), {}, 'an open top has nothing to stay inside')
})

test('a print with several nozzle sizes shows the project support gaps in place of the preset ones', () => {
  const config = applyProcessConfigDefaults({ enable_support: '1' })
  const shown = (mixesNozzleSizes: boolean) => {
    const { states } = computeProcessFieldStates(config, { ...defaultProcessVisibilityContext, mixesNozzleSizes })
    return ['support_top_z_distance', 'project_support_top_z_distance'].map((key) => getProcessFieldState(states, key).visible)
  }
  assert.deepEqual([shown(false), shown(true)], [[true, false], [false, true]])
  assert.equal(config.project_support_top_z_distance, '-1')
  assert.deepEqual(linkedProcessEdits('project_support_top_z_distance', { project_support_top_z_distance: '-0.4' }), { project_support_top_z_distance: '-1' })
})

test('a conflict is asked about whichever of its settings is edited', () => {
  const vase = { spiral_mode: '1', wall_loops: '1', top_shell_layers: '0', sparse_infill_density: '0%', detect_thin_wall: '0' }
  for (const [key, value] of [['wall_loops', '3'], ['enable_support', '1'], ['sparse_infill_density', '15%']] as const) {
    assert.deepEqual(ask(key, value, vase)?.declineChanges, { spiral_mode: '0' }, key)
  }
  const ironing = { enable_support_ironing: '1', support_interface_spacing: '0.5', support_interface_top_layers: '2' }
  assert.equal(ask('enable_support', '1', ironing)?.message.key, 'process.question.support-ironing')
  assert.equal(ask('raft_layers', '2', ironing)?.message.key, 'process.question.support-ironing')
})

test('an extra wall kept without its recommended settings is not questioned again', () => {
  const good = { alternate_extra_wall: '1', wall_loops: '2', ensure_vertical_shell_thickness: 'partial', sparse_infill_density: '15%' }
  assert.equal(ask('wall_loops', '3', good)?.acceptChanges.wall_loops, '2')
  assert.equal(ask('wall_loops', '4', { ...good, wall_loops: '3' }), null)
})

test('a smooth timelapse and a tower with layers left out are not used together', () => {
  const partial = { enable_prime_tower: '1', wipe_tower_no_sparse_layers: '1' }
  const chosen = ask('timelapse_type', '1', partial)
  assert.deepEqual(chosen?.acceptChanges, { wipe_tower_no_sparse_layers: '0' })
  assert.deepEqual(chosen?.declineChanges, { timelapse_type: '0' })
  assert.deepEqual(ask('wipe_tower_no_sparse_layers', '1', { enable_prime_tower: '1', timelapse_type: '1' })?.acceptChanges, { timelapse_type: '0' })
  assert.equal(ask('timelapse_type', '0', partial), null)
})

/** Synthetic dual-nozzle layouts reproduce the CHM comparison without retaining customer data. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { alignProcessConfigToLayout, layProcessOverrideOnto, processOverrideWasWritten, readProcessVariantLayoutFromJson } from './process-variant-layout.js'
import { diffProcessConfig, resolvedProcessConfigBaselines, resolvedProcessModifiedKeys, resolvedProcessPresetOverrideKeys } from './process-settings.js'
import { extractProjectProcessConfig } from './three-mf-project-config.js'
import { applyProcessPresetBinding } from './process-preset-binding.js'

const standard = 'Direct Drive Standard'
const high = 'Direct Drive High Flow'
const e3d = 'Direct Drive E3D High Flow'
const tpu = 'Direct Drive TPU High Flow'
const preset = {
  print_extruder_id: ['1', '1', '1', '2', '2', '2', '2'],
  print_extruder_variant: [standard, high, e3d, standard, high, tpu, e3d],
  initial_layer_speed: ['50', '50', '50', '50', '50', '50', '50'],
  outer_wall_speed: ['200', '500', '500', '210', '510', '520', '530'],
  support_interface_speed: ['80', '80', '80', '80', '80', '80', '80'],
  post_process: ['a', 'b', 'c', 'd', 'e', 'f', 'g']
}
const layout = {
  print_extruder_id: ['1', '2'],
  print_extruder_variant: [standard, standard]
}

test('selects matching nozzle and flow columns rather than comparing raw vector width', () => {
  const aligned = alignProcessConfigToLayout(preset, layout)
  assert.deepEqual(aligned.initial_layer_speed, ['50', '50'])
  assert.deepEqual(aligned.outer_wall_speed, ['200', '210'])
  assert.deepEqual(aligned.print_extruder_id, ['1', '2'])
  assert.deepEqual(aligned.post_process, preset.post_process, 'ordinary ordered arrays never move')
  assert.equal(preset.initial_layer_speed.length, 7, 'the installed preset remains complete')
  assert.deepEqual(alignProcessConfigToLayout({ ...preset, initial_layer_speed: ['50'] }, layout).initial_layer_speed, ['50', '50'])
  assert.deepEqual(diffProcessConfig({ post_process: ['same', 'same'] }, { post_process: ['same'] }), { post_process: ['same'] }, 'uniform ordered lists are still distinct')
  assert.deepEqual(alignProcessConfigToLayout(preset, {
    print_extruder_id: ['2', '1'], print_extruder_variant: [standard, high]
  }).outer_wall_speed, ['210', '500'], 'reordering is semantic, and duplicate variant names retain nozzle identity')
})

test('incomplete, ambiguous and unknown layouts cannot authorize a guessed column mapping', () => {
  for (const target of [
    { print_extruder_variant: [standard, standard] },
    { ...layout, print_extruder_id: ['1'] },
    { ...layout, print_extruder_id: ['1', '1'] },
    { ...layout, print_extruder_variant: [standard, 'Unknown flow'] }
  ]) assert.equal(alignProcessConfigToLayout(preset, target), preset)
  assert.equal(alignProcessConfigToLayout({ outer_wall_speed: ['200'] }, layout).outer_wall_speed.length, 1)
})

test('project extraction retains column identity; markers, transfer and reset agree on actual changes', () => {
  const project = extractProjectProcessConfig({
    ...layout, print_settings_id: 'Synthetic custom H2D',
    initial_layer_speed: ['50', '50'], outer_wall_speed: ['200', '210'], support_interface_speed: ['50', '50']
  })!
  assert.deepEqual(project.config.print_extruder_id, layout.print_extruder_id)
  const changes = diffProcessConfig(preset, project.config)
  assert.deepEqual(changes, { support_interface_speed: ['50', '50'] })
  const response = { config: project.config, baseConfig: preset, overriddenKeys: [] }
  assert.deepEqual(resolvedProcessConfigBaselines(response).baseline.outer_wall_speed, ['200', '210'], 'the dialog reset/tooltip uses the same aligned baseline as the badge')
  assert.deepEqual(resolvedProcessModifiedKeys(response), ['support_interface_speed'])
  assert.deepEqual(resolvedProcessModifiedKeys(response, { outer_wall_speed: ['200', '220'] }), ['outer_wall_speed', 'support_interface_speed'])
  const baseline = alignProcessConfigToLayout(preset, project.config)
  assert.deepEqual(diffProcessConfig(baseline, { ...project.config, support_interface_speed: baseline.support_interface_speed }), {})
})

test('custom-parent emphasis and native metadata exclude unused nozzle variants but retain real edits', () => {
  const config = { ...layout, initial_layer_speed: ['50', '50'], outer_wall_speed: ['200', '210'], support_interface_speed: ['50', '50'] }
  assert.deepEqual(resolvedProcessPresetOverrideKeys({ config, baseConfig: preset, parentConfig: { ...preset, outer_wall_speed: ['200', '900', '900', '210', '900', '900', '900'] } }), [])
  const record: Record<string, unknown> = { ...config, filament_colour: ['#FFFFFF'], inherits_group: ['', 'Material', 'Machine'], different_settings_to_system: ['', 'filament_flow_ratio', 'machine_start_gcode'] }
  applyProcessPresetBinding(record, preset, { name: 'Synthetic custom H2D', parentName: 'Standard', parentConfig: preset })
  assert.equal((record.different_settings_to_system as string[])[0], 'support_interface_speed')
  assert.deepEqual((record.different_settings_to_system as string[]).slice(1), ['filament_flow_ratio', 'machine_start_gcode'])
})

// An X1C project's process override carried onto an X2D. Verbatim, the 2-column X1C vector left
// the X2D's Bowden columns out of range, and the engine read the X1C value (150) where the X2D
// preset says 50. Studio transfers by variant name and keeps the preset elsewhere.
const X1C_LAYOUT = {
  print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'],
  print_extruder_id: ['1', '1']
}
const X2D_PRESET = {
  print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive E3D High Flow', 'Bowden Standard', 'Bowden High Flow', 'Bowden E3D High Flow'],
  print_extruder_id: ['1', '1', '1', '2', '2', '2'],
  outer_wall_speed: ['200', '500', '500', '50', '50', '50']
}

test('a carried override transfers by variant, and the preset keeps every other column', () => {
  assert.deepEqual(
    layProcessOverrideOnto(['150', '350'], X1C_LAYOUT, X2D_PRESET, 'outer_wall_speed'),
    ['150', '350', '500', '50', '50', '50']
  )
})

test('an override already in the target layout, or a non-variant key, is written as authored', () => {
  const sixWide = ['1', '2', '3', '4', '5', '6']
  assert.equal(layProcessOverrideOnto(sixWide, X1C_LAYOUT, X2D_PRESET, 'outer_wall_speed'), sixWide)
  assert.deepEqual(layProcessOverrideOnto(['3'], X1C_LAYOUT, X2D_PRESET, 'wall_loops'), ['3'])
})

test('with no known authoring layout the override keeps its columns and the preset fills the tail', () => {
  assert.deepEqual(
    layProcessOverrideOnto(['150', '350'], null, X2D_PRESET, 'outer_wall_speed'),
    ['150', '350', '500', '50', '50', '50']
  )
  assert.deepEqual(layProcessOverrideOnto(['150'], null, X2D_PRESET, 'outer_wall_speed'), ['150'], 'a single value is the engine\'s broadcast form')
})

test('an override counts as written when the record holds its Studio-style transfer', () => {
  const written = { ...X2D_PRESET, outer_wall_speed: ['150', '350', '500', '50', '50', '50'] }
  assert.equal(processOverrideWasWritten(written, 'outer_wall_speed', ['150', '350'], X1C_LAYOUT), true)
  assert.equal(processOverrideWasWritten(written, 'outer_wall_speed', ['150', '999'], X1C_LAYOUT), false)
  assert.equal(processOverrideWasWritten({ wall_loops: '3' }, 'wall_loops', '3', null), true)
  assert.equal(processOverrideWasWritten({ wall_loops: '2' }, 'wall_loops', '3', null), false)
})

test('a source layout is read from raw project settings, and unreadable text gives null', () => {
  assert.deepEqual(readProcessVariantLayoutFromJson(JSON.stringify(X1C_LAYOUT)), X1C_LAYOUT)
  assert.equal(readProcessVariantLayoutFromJson('{not json'), null)
  assert.equal(readProcessVariantLayoutFromJson(null), null)
})

// Studio copies a variant edit to EVERY column with the same variant name, on either extruder
// (`Tab::remap_variant_cache`): a single-nozzle wall speed reaches both H2D direct-drive nozzles.
test('a carried override reaches every target nozzle with the same variant, as Studio transfers it', () => {
  const h2d = {
    print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard', 'Direct Drive High Flow'],
    print_extruder_id: ['1', '1', '2', '2'],
    outer_wall_speed: ['200', '300', '200', '300']
  }
  assert.deepEqual(
    layProcessOverrideOnto(['150', '350'], X1C_LAYOUT, h2d, 'outer_wall_speed'),
    ['150', '350', '150', '350']
  )
  const singleVariant = { print_extruder_variant: ['Direct Drive Standard'], print_extruder_id: ['1'] }
  assert.deepEqual(
    layProcessOverrideOnto(['150'], singleVariant, X2D_PRESET, 'outer_wall_speed'),
    ['150', '500', '500', '50', '50', '50'],
    'a variant the source never had keeps the preset'
  )
})

// Studio's `best_source_idx`: when a dual-nozzle source holds DIFFERENT values for one variant
// name, the master extruder's value is the one carried (the H2D and H2C declare extruder 2).
test('a per-nozzle source carries its master extruder value where same-named columns disagree', () => {
  const h2dSource = {
    print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard', 'Direct Drive High Flow'],
    print_extruder_id: ['1', '1', '2', '2']
  }
  const x1c = { ...X1C_LAYOUT, outer_wall_speed: ['200', '300'] }
  assert.deepEqual(
    layProcessOverrideOnto(['100', '110', '120', '130'], { ...h2dSource, master_extruder_id: '2' }, x1c, 'outer_wall_speed'),
    ['120', '130']
  )
  assert.deepEqual(
    layProcessOverrideOnto(['100', '110', '120', '130'], { ...h2dSource, master_extruder_id: '1' }, x1c, 'outer_wall_speed'),
    ['100', '110']
  )
  assert.deepEqual(readProcessVariantLayoutFromJson(JSON.stringify({ ...h2dSource, master_extruder_id: '2' }))?.master_extruder_id, '2')
})

test('a supplied layout that shares no variant with the written file proves nothing and is refused', () => {
  const written = { ...X2D_PRESET, outer_wall_speed: ['1', '2', '3', '4', '5', '6'] }
  const forged = { print_extruder_variant: ['zz', 'yy'], print_extruder_id: ['9', '9'] }
  assert.equal(processOverrideWasWritten(written, 'outer_wall_speed', ['250', '320'], forged), false)
})

// Equal width is not the same columns: an H2D at 0.2 mm and an X2D at 0.2 mm both have 4, and the
// verbatim write put the left nozzle's direct-drive speeds onto the X2D's Bowden columns.
test('an override of the same width but different columns is still transferred by variant', () => {
  const h2dSmall = { print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard', 'Direct Drive High Flow'], print_extruder_id: ['1', '1', '2', '2'] }
  const x2dSmall = {
    print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Bowden Standard', 'Bowden High Flow'],
    print_extruder_id: ['1', '1', '2', '2'],
    outer_wall_speed: ['200', '500', '50', '50']
  }
  assert.deepEqual(layProcessOverrideOnto(['251', '301', '251', '301'], h2dSmall, x2dSmall, 'outer_wall_speed'), ['251', '301', '50', '50'])
  assert.equal(processOverrideWasWritten({ ...x2dSmall, outer_wall_speed: ['251', '301', '251', '301'] }, 'outer_wall_speed', ['251', '301', '251', '301'], h2dSmall), true,
    'a verbatim match is still accepted: that is what an older bake wrote')
})

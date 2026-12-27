import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  processSettingAdvice,
  FILAMENT_INDEX_PROCESS_KEYS,
  PER_OBJECT_PROCESS_KEYS,
  PER_PART_PROCESS_KEYS,
  parseStoredProcessSettings,
  serializeProcessSettingValue,
  applyProcessConfigDefaults,
  computeProcessFieldStates,
  defaultProcessVisibilityContext,
  diffProcessConfig,
  getProcessFieldState,
  isProcessOptionVisibleInMode,
  processConfigValuesEqual,
  processSettingsCatalog,
  processSettingOverridesSchema,
  validateProcessConfig,
  type ProcessConfig
} from './process-settings.js'

test('catalog has pages and every line key resolves to an option', () => {
  assert.ok(processSettingsCatalog.pages.length >= 5)
  for (const page of processSettingsCatalog.pages) {
    for (const group of page.groups) {
      for (const line of group.lines) {
        for (const key of line.keys) {
          assert.ok(processSettingsCatalog.options[key], `missing option metadata for ${key}`)
        }
      }
    }
  }
})

test('enum options have matching value/label counts', () => {
  for (const [key, option] of Object.entries(processSettingsCatalog.options)) {
    if (option.type === 'enum' && option.enumValues && option.enumLabels) {
      assert.equal(option.enumValues.length, option.enumLabels.length, `enum parity mismatch for ${key}`)
    }
  }
})

test('enum options carry a default resolved from the BambuStudio key maps', () => {
  // Regression: enum defaults (e.g. ironing_pattern, brim_type) were dropped by
  // the generator, leaving them blank in the editor. They must now be present
  // and be a valid enum value for the option.
  const cases: Record<string, string> = {
    ironing_pattern: 'zig-zag',
    brim_type: 'auto_brim',
    wall_sequence: 'inner wall/outer wall',
    ensure_vertical_shell_thickness: 'enabled',
    slicing_mode: 'regular',
    timelapse_type: '0'
  }
  for (const [key, expected] of Object.entries(cases)) {
    const option = processSettingsCatalog.options[key]
    assert.ok(option, `missing option ${key}`)
    assert.equal(option.default, expected, `unexpected default for ${key}`)
    assert.ok(option.enumValues?.includes(expected), `default not in enumValues for ${key}`)
  }
})

test('applyProcessConfigDefaults fills unset keys without overriding preset values', () => {
  const resolved: ProcessConfig = { layer_height: '0.2', brim_type: 'no_brim' }
  const full = applyProcessConfigDefaults(resolved)
  // Preset values win.
  assert.equal(full.layer_height, '0.2')
  assert.equal(full.brim_type, 'no_brim')
  // Unset keys are filled from the catalog defaults.
  assert.equal(full.ironing_pattern, 'zig-zag')
  assert.equal(full.slice_closing_radius, '0.049')
  assert.equal(full.ensure_vertical_shell_thickness, 'enabled')
  // Original object is not mutated.
  assert.equal(resolved.ironing_pattern, undefined)
})

test('infill detail fields hidden when sparse_infill_density is zero', () => {
  const off: ProcessConfig = { sparse_infill_density: '0%', sparse_infill_pattern: 'grid' }
  const on: ProcessConfig = { sparse_infill_density: '20%', sparse_infill_pattern: 'grid' }
  const offStates = computeProcessFieldStates(off)
  const onStates = computeProcessFieldStates(on)
  assert.equal(getProcessFieldState(offStates.states, 'sparse_infill_pattern').visible, false)
  assert.equal(getProcessFieldState(onStates.states, 'sparse_infill_pattern').visible, true)
})

test('fill_multiline visible only for supported infill patterns', () => {
  const grid = computeProcessFieldStates({ sparse_infill_density: '20%', sparse_infill_pattern: 'grid' })
  const concentric = computeProcessFieldStates({ sparse_infill_density: '20%', sparse_infill_pattern: 'concentric' })
  assert.equal(getProcessFieldState(grid.states, 'fill_multiline').visible, true)
  assert.equal(getProcessFieldState(concentric.states, 'fill_multiline').visible, false)
})

test('wall fields disabled when no walls', () => {
  const noWalls = computeProcessFieldStates({ wall_loops: '0' })
  const walls = computeProcessFieldStates({ wall_loops: '2' })
  assert.equal(getProcessFieldState(noWalls.states, 'seam_position').enabled, false)
  assert.equal(getProcessFieldState(walls.states, 'seam_position').enabled, true)
})

test('jerk lines hidden for Bambu Lab printers and shown otherwise', () => {
  const bbl = computeProcessFieldStates({}, { ...defaultProcessVisibilityContext, isBBL: true })
  const generic = computeProcessFieldStates({}, { ...defaultProcessVisibilityContext, isBBL: false })
  assert.equal(getProcessFieldState(bbl.states, 'default_jerk').visible, false)
  assert.equal(getProcessFieldState(generic.states, 'default_jerk').visible, true)
})

test('support_style enum restricted by support family', () => {
  const normal = computeProcessFieldStates({ enable_support: '1', support_type: 'normal(auto)' })
  const tree = computeProcessFieldStates({ enable_support: '1', support_type: 'tree(auto)' })
  assert.deepEqual(normal.enumRestrictions.get('support_style'), ['default', 'grid', 'snug'])
  assert.deepEqual(tree.enumRestrictions.get('support_style'), ['default', 'tree_slim', 'tree_strong', 'tree_hybrid', 'tree_organic'])
})

test('arachne-only wall transition lines gated by wall_generator', () => {
  const classic = computeProcessFieldStates({ wall_generator: 'classic' })
  const arachne = computeProcessFieldStates({ wall_generator: 'arachne' })
  assert.equal(getProcessFieldState(classic.states, 'wall_transition_length').visible, false)
  assert.equal(getProcessFieldState(arachne.states, 'wall_transition_length').visible, true)
})

test('validation clamps out-of-range layer height to 0.2', () => {
  assert.deepEqual(validateProcessConfig({ layer_height: '0' }).map((issue) => issue.fix), [{ layer_height: '0.2' }])
  const heightAfter = (layer_height: string, nozzleDiameter: string | null, preset?: string) =>
    validateProcessConfig({ layer_height }, { nozzleDiameter, defaults: preset ? { layer_height: preset } : null })[0]?.fix.layer_height ?? layer_height
  assert.equal(heightAfter('0.5', '0.4', '0.24'), '0.24', 'back to the preset')
  assert.equal(heightAfter('0.5', '0.4', '0.5'), '0.2', 'unless the preset is too thick as well')
  assert.equal(heightAfter('0.64', '0.8'), '0.64', 'a wide nozzle prints thick layers')
  assert.equal(heightAfter('0.8', null), '0.8', 'nothing to judge by')
  assert.equal(validateProcessConfig({ layer_height: '0.2' }).length, 0)
})

test('validation resets invalid support style for support family', () => {
  const issues = validateProcessConfig({ enable_support: '1', support_type: 'normal(auto)', support_style: 'tree_organic' })
  assert.equal(issues.length, 1)
  assert.deepEqual(issues[0]?.fix, { support_style: 'default' })
})

test('validation resets skirt height when printing by object', () => {
  const issues = validateProcessConfig({ print_sequence: 'by object', skirt_height: '3', skirt_loops: '1' })
  assert.deepEqual(issues.map((issue) => issue.fix), [{ skirt_height: '1' }])
})

test('diffProcessConfig returns only changed keys including vectors', () => {
  const base: ProcessConfig = { layer_height: '0.2', wall_loops: '2', line_width: ['0.4', '0.4'] }
  const edited: ProcessConfig = { layer_height: '0.3', wall_loops: '2', line_width: ['0.45', '0.4'] }
  assert.deepEqual(diffProcessConfig(base, edited), { layer_height: '0.3', line_width: ['0.45', '0.4'] })
})

test('value equality is option-aware: serialized form does not make a change', () => {
  const percent = processSettingsCatalog.options.monotonic_travel_into_wall
  const floatOrPercent = processSettingsCatalog.options.sparse_infill_anchor
  const float = processSettingsCatalog.options.layer_height
  const enumOption = processSettingsCatalog.options.sparse_infill_pattern

  // A preset JSON writes "45.0"; the same setting in a 3MF's project config is "45%". BambuStudio
  // ignores the suffix on a percent option, so both are 45% and neither is a user change.
  assert.equal(processConfigValuesEqual('45.0', '45%', percent), true)
  assert.equal(processConfigValuesEqual('45', '45.0', percent), true)
  assert.equal(processConfigValuesEqual('45%', '50%', percent), false)
  // floatOrPercent keeps the suffix meaningful: 400 mm is not 400% of the line width.
  assert.equal(processConfigValuesEqual('400', '400%', floatOrPercent), false)
  assert.equal(processConfigValuesEqual('400%', '400.0%', floatOrPercent), true)
  assert.equal(processConfigValuesEqual('0.2', '0.20', float), true)
  // Non-numeric types stay exact, and an unparseable numeric value never compares equal.
  assert.equal(processConfigValuesEqual('grid', 'Grid', enumOption), false)
  assert.equal(processConfigValuesEqual('nil', 'nan', float), false)
  // Without option metadata the comparison degrades to raw strings.
  assert.equal(processConfigValuesEqual('45.0', '45%'), false)
  // Vectors compare element-wise under the same rule.
  assert.equal(processConfigValuesEqual(['45.0', '45%'], ['45%', '45'], percent), true)
  // A scalar is BambuStudio's shorthand for "the same on every extruder", so it equals a uniform
  // per-extruder array. A single-extruder project ("50") vs a dual-nozzle preset (["50","50"])
  // is the same value and must not read as changed (the "Initial layer 50 -> 50" phantom on H2D).
  assert.equal(processConfigValuesEqual('50', ['50', '50'], float), true)
  assert.equal(processConfigValuesEqual(['50', '50'], '50', float), true)
  assert.equal(processConfigValuesEqual('50', ['50'], float), true)
  // A genuinely non-uniform array still differs from the scalar.
  assert.equal(processConfigValuesEqual('50', ['50', '60'], float), false)
  assert.equal(processConfigValuesEqual(['50', '60'], '50', float), false)
  // A scalar against an empty array is a real difference, not a uniform match.
  assert.equal(processConfigValuesEqual('50', [], float), false)
})

test('an absent value equals an empty one, so a blank never reads as changed', () => {
  // Builtin process presets never mention post_process, but BambuStudio's project config always
  // serializes the full option set and writes `"post_process": []`.
  const strings = processSettingsCatalog.options.post_process
  const text = processSettingsCatalog.options.process_notes
  assert.equal(processConfigValuesEqual(undefined, [], strings), true)
  assert.equal(processConfigValuesEqual(undefined, '', text), true)
  assert.equal(processConfigValuesEqual([''], [], strings), true)
  // A real value on either side is still a change.
  assert.equal(processConfigValuesEqual(undefined, ['/tmp/fix.py'], strings), false)
  assert.equal(processConfigValuesEqual(['/tmp/fix.py'], [], strings), false)
  assert.deepEqual(diffProcessConfig({ wall_loops: '2' }, { post_process: [], wall_loops: '2' }), {})
})

test('catalog defaults keep the percent flag on floatOrPercent options', () => {
  // BambuStudio's `ConfigOptionFloatOrPercent(400, true)` means 400% of the line width; emitting a
  // bare "400" made the dialog's reset target 400 mm.
  assert.equal(processSettingsCatalog.options.sparse_infill_anchor?.default, '400%')
  assert.equal(processSettingsCatalog.options.spiral_mode_max_xy_smoothing?.default, '200%')
})

test('diffProcessConfig ignores a percent value that only differs in serialized form', () => {
  const base: ProcessConfig = { monotonic_travel_into_wall: '45.0', wall_loops: '2' }
  const edited: ProcessConfig = { monotonic_travel_into_wall: '45%', wall_loops: '3' }
  assert.deepEqual(diffProcessConfig(base, edited), { wall_loops: '3' })
})

test('override schema accepts scalars and string vectors only', () => {
  assert.ok(processSettingOverridesSchema.safeParse({ layer_height: '0.2', line_width: ['0.4'] }).success)
  assert.equal(processSettingOverridesSchema.safeParse({ layer_height: 0.2 }).success, false)
})

test('developer-mode gate hides develop-tier options unless developer mode is on', () => {
  const options = Object.values(processSettingsCatalog.options)
  const developOption = options.find((option) => option.mode === 'develop')
  const advancedOption = options.find((option) => option.mode !== 'develop')
  assert.ok(developOption, 'catalog should carry at least one develop-tier option')
  assert.ok(advancedOption, 'catalog should carry non-develop options')

  // Develop-tier options are hidden by default, revealed only under developer mode.
  assert.equal(isProcessOptionVisibleInMode(developOption!, false), false)
  assert.equal(isProcessOptionVisibleInMode(developOption!, true), true)
  // Non-develop options are always visible regardless of the flag.
  assert.equal(isProcessOptionVisibleInMode(advancedOption!, false), true)
  assert.equal(isProcessOptionVisibleInMode(advancedOption!, true), true)
})

test('resolvedProcessModifiedKeys counts final-vs-baseline diffs, healed by overrides', async () => {
  const { resolvedProcessModifiedKeys } = await import('./process-settings.js')
  const response = {
    config: { layer_height: '0.28', wall_loops: '2' },
    baseConfig: { layer_height: '0.2', wall_loops: '2' },
    overriddenKeys: []
  }
  assert.deepEqual(resolvedProcessModifiedKeys(response), ['layer_height'])
  // A session override back to the baseline value heals the badge to zero.
  assert.deepEqual(resolvedProcessModifiedKeys(response, { layer_height: '0.2' }), [])
  // The 3MF record stands in when the baseline could not resolve. The route sends `baseConfig` as a
  // stand-in copy of `config` there, which is byte-identical to a project that changed nothing,
  // so `baselineResolved: false` is what tells the two apart. Without it, a stock project's
  // declared-but-unchanged keys were reported as changes nobody could reset.
  assert.deepEqual(
    resolvedProcessModifiedKeys({
      config: { layer_height: '0.28' },
      baseConfig: { layer_height: '0.28' },
      overriddenKeys: ['layer_height'],
      baselineResolved: false
    }),
    ['layer_height']
  )
  // ...and with a resolved baseline the same payload is what a STOCK project looks like: declared,
  // but equal to the preset, so nothing is modified and nothing needs resetting.
  assert.deepEqual(
    resolvedProcessModifiedKeys({
      config: { layer_height: '0.28' },
      baseConfig: { layer_height: '0.28' },
      overriddenKeys: ['layer_height'],
      declaresOverrides: true
    }),
    []
  )
})

// Regression: the material picker used to key off the catalogue's `i_enum_open` gui type.
// BambuStudio shares that widget with numeric settings that ship preset choices, so
// "Top interface layers" (a LAYER COUNT defaulting to 3) rendered as a material select and
// showed material 3. The filament-index list must stay exactly the settings whose value IS a
// filament index, and every one of them must be an int with no enum choices of its own.
test('the filament-index process keys are filament indices, not numeric settings sharing the widget', async () => {
  const { processSettingsCatalog } = await import('./generated/process-settings.generated.js')
  const catalog = processSettingsCatalog.options as unknown as Record<string, { type: string; enumValues?: string[]; guiType?: string }>

  for (const key of FILAMENT_INDEX_PROCESS_KEYS) {
    const option = catalog[key]
    assert.ok(option, `${key} is missing from the catalog`)
    assert.equal(option.type, 'int', `${key} must be an int filament index`)
    assert.ok(!option.enumValues?.length, `${key} carries enum choices, so it is a numeric setting, not a filament index`)
  }

  // Layer counts share `i_enum_open` but must never be treated as materials.
  for (const key of ['support_interface_top_layers', 'support_interface_bottom_layers']) {
    assert.ok(!FILAMENT_INDEX_PROCESS_KEYS.includes(key), `${key} is a layer count, not a filament index`)
  }
})

// I8 (badge == dialog): the pre-open badge must count only the rows the dialog will show. A
// setting whose controlling toggle is OFF is hidden by the conditional field-state engine, and
// counting it left a "2" beside a dialog listing one changed row.
test('resolvedVisibleProcessModifiedKeys drops modified-but-hidden keys', async () => {
  const { resolvedProcessModifiedKeys, resolvedVisibleProcessModifiedKeys } = await import('./process-settings.js')
  // wall_loops is always visible; prime_tower_width is visible ONLY while enable_prime_tower is on.
  const response = {
    config: { wall_loops: '4', enable_prime_tower: '0', prime_tower_width: '60' },
    baseConfig: { wall_loops: '2', enable_prime_tower: '0', prime_tower_width: '35' },
    overriddenKeys: []
  }
  assert.deepEqual(
    resolvedProcessModifiedKeys(response).sort(),
    ['prime_tower_width', 'wall_loops'],
    'both keys really differ from the preset'
  )
  assert.deepEqual(
    resolvedVisibleProcessModifiedKeys(response).sort(),
    ['wall_loops'],
    'the tower width is hidden while the tower is off, so it must not inflate the badge'
  )
  // Turn the toggle on and the same key becomes countable again.
  const towerOn = { ...response, config: { ...response.config, enable_prime_tower: '1' } }
  assert.ok(resolvedVisibleProcessModifiedKeys(towerOn).includes('prime_tower_width'))
})

test('resolvedVisibleProcessModifiedKeys honours the per-object allowed-key subset', async () => {
  const { resolvedVisibleProcessModifiedKeys } = await import('./process-settings.js')
  const response = {
    config: { wall_loops: '4', sparse_infill_density: '25%' },
    baseConfig: { wall_loops: '2', sparse_infill_density: '15%' },
    overriddenKeys: []
  }
  assert.deepEqual(
    resolvedVisibleProcessModifiedKeys(response, {}, { allowedKeys: ['wall_loops'] }),
    ['wall_loops'],
    'a per-object badge counts only keys that dialog can edit'
  )
})

// Mirrors the filament side, because BambuStudio does: `Tab::update_changed_ui` is one non-virtual
// base-class method computing `current_dirty_options` (vs saved) and
// `current_different_from_parent_options` (vs parent) for EVERY preset type, with `deep_compare`
// true for both PRINT and FILAMENT. Only the former drives its modified marker.
test("a process preset's own overrides are attributed to the preset, not to the project", async () => {
  const { resolvedProcessModifiedKeys, resolvedProcessPresetOverrideKeys } = await import('./process-settings.js')
  // A workspace custom process preset in use, untouched: its values ARE the baseline, and the extra
  // wall loop it carries belongs to the preset (its parent says 2).
  const response = {
    config: { wall_loops: '3', layer_height: '0.2' },
    baseConfig: { wall_loops: '3', layer_height: '0.2' },
    parentConfig: { wall_loops: '2', layer_height: '0.2' },
    overriddenKeys: []
  }
  assert.deepEqual(resolvedProcessModifiedKeys(response), [], 'nothing has been changed HERE')
  assert.deepEqual(resolvedProcessPresetOverrideKeys(response), ['wall_loops'], 'the preset carries it')
  // Changing it in the project is a project change, and stays distinct from the preset's override.
  assert.deepEqual(resolvedProcessModifiedKeys(response, { wall_loops: '4' }), ['wall_loops'])
})

test('a process preset with no parent attributes nothing to the preset', async () => {
  const { resolvedProcessModifiedKeys, resolvedProcessPresetOverrideKeys } = await import('./process-settings.js')
  const response = { config: { wall_loops: '3' }, baseConfig: { wall_loops: '3' }, overriddenKeys: [] }
  assert.deepEqual(resolvedProcessPresetOverrideKeys(response), [])
  assert.deepEqual(resolvedProcessModifiedKeys(response), [], 'a preset cannot differ from itself')
})

// A key here that the catalog does not carry renders NOTHING in the per-object panel: no control,
// no error, no typecheck failure, because the list is plain strings. So the list and the catalog
// have to be checked against each other rather than trusted.
test('every per-object key resolves to a real catalog option', () => {
  assert.ok(PER_OBJECT_PROCESS_KEYS.length > 0)
  for (const key of PER_OBJECT_PROCESS_KEYS) {
    assert.ok(processSettingsCatalog.options[key], `PER_OBJECT_PROCESS_KEYS names ${key}, which the catalog has no option for`)
  }
  assert.equal(new Set(PER_OBJECT_PROCESS_KEYS).size, PER_OBJECT_PROCESS_KEYS.length, 'duplicate key')
})

// BambuStudio offers these three on an OBJECT (its "Flush options" bundle writes them through
// `select_object_config`), and the engine backs that up: they live in PrintObjectConfig, not the
// global PrintConfig. Ours were global-only, so a user could not say "do not flush into THIS
// object" the way Studio can.
test('the flush-into options are available per object, as BambuStudio has them', () => {
  for (const key of ['flush_into_infill', 'flush_into_objects', 'flush_into_support']) {
    assert.ok(PER_OBJECT_PROCESS_KEYS.includes(key), `${key} should be overridable per object`)
    assert.equal(processSettingsCatalog.options[key]?.type, 'bool')
  }
})


test('an empty native changed record does not hide effective project edits when the leaf resolves', async () => {
  const { resolvedProcessModifiedKeys } = await import('./process-settings.js')
  assert.deepEqual(resolvedProcessModifiedKeys({ config: { layer_height: '0.28' }, baseConfig: { layer_height: '0.2' },
    declaresOverrides: true, overriddenKeys: [] }), ['layer_height'])
})

// An X1C wall speed carried onto an X2D preset that already holds those values is not a change.
// Merged verbatim, the 2-column override never equalled the 6-column baseline and always read as
// modified after a printer switch.
test('a carried per-nozzle override equal to the new preset is not counted as modified', async () => {
  const { resolvedProcessModifiedKeys } = await import('./process-settings.js')
  const x2d = {
    print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive E3D High Flow', 'Bowden Standard', 'Bowden High Flow', 'Bowden E3D High Flow'],
    print_extruder_id: ['1', '1', '1', '2', '2', '2'],
    outer_wall_speed: ['200', '500', '500', '50', '50', '50']
  }
  const response = { config: x2d, baseConfig: x2d }
  assert.deepEqual(resolvedProcessModifiedKeys(response, { outer_wall_speed: ['200', '500'] }), [])
  assert.deepEqual(resolvedProcessModifiedKeys(response, { outer_wall_speed: ['250', '500'] }), ['outer_wall_speed'])
})

test('new settings stay out of the way until the setting or part they belong to is chosen', () => {
  const visible = (config: Record<string, string>, key: string, context: Parameters<typeof computeProcessFieldStates>[1] = defaultProcessVisibilityContext) =>
    getProcessFieldState(computeProcessFieldStates(applyProcessConfigDefaults(config), context).states, key).visible
  const zag = { sparse_infill_pattern: 'crosszag', sparse_infill_density: '15%' }
  assert.equal(visible({ ...zag, sparse_infill_pattern: 'gyroid' }, 'conformal_infill'), false)
  assert.equal(visible(zag, 'conformal_infill'), true)
  assert.equal(visible(zag, 'conformal_ray_count'), false)
  assert.equal(visible({ ...zag, conformal_infill: '1' }, 'conformal_ray_count'), true)

  const tower = { enable_prime_tower: '1' }
  assert.equal(visible(tower, 'prime_tower_side_scrape_speed'), false)
  assert.equal(visible(tower, 'wipe_tower_no_sparse_layers'), true)
  assert.equal(visible({ enable_prime_tower: '0' }, 'wipe_tower_no_sparse_layers'), false)
  assert.equal(visible({ ...tower, prime_tower_side_scrape: '1' }, 'prime_tower_side_scrape_speed'), true)
  const on = (printerModel: string) => ({ ...defaultProcessVisibilityContext, printerModel })
  assert.equal(visible(tower, 'prime_tower_tail_speed_factor', on('X1C')), false)
  assert.equal(visible(tower, 'prime_tower_tail_speed_factor', on('P3C')), true)
  assert.equal(visible({}, 'enable_wrapping_detection', on('H2D')), true)
  assert.equal(visible({}, 'enable_wrapping_detection', on('H3C')), false)
  assert.equal(visible({ enable_wrapping_detection: '1' }, 'enable_wrapping_detection', on('H3C')), true, 'left on by another printer')

  const part = (partKind: 'modifier' | 'model' | null) => ({ ...defaultProcessVisibilityContext, isGlobalConfig: false, partKind })
  assert.equal(visible({}, 'periodic_modifier'), false, 'the project itself is not a modifier')
  assert.equal(visible({}, 'periodic_modifier', part('modifier')), true)
  assert.equal(visible({}, 'periodic_modifier_skip_layers', part('modifier')), false)
  assert.equal(visible({ periodic_modifier: '1' }, 'periodic_modifier_skip_layers', part('modifier')), true)
  assert.equal(visible({}, 'cross_part_color_penetration', part('modifier')), false)
  assert.equal(visible({}, 'cross_part_color_penetration', part('model')), true)
})

test('loud infill is pointed out only on racked-hotend printers at high acceleration', () => {
  const advice = (config: Record<string, string>, printerModel = 'H3C') => processSettingAdvice({
    sparse_infill_density: '15%', sparse_infill_pattern: 'gyroid', default_acceleration: '20000', sparse_infill_acceleration: '100%', ...config
  }, { printerModel }).map((entry) => entry.key)
  assert.deepEqual(advice({}), ['process.advice.noisy-infill'])
  assert.deepEqual(advice({}, 'P3C'), ['process.advice.noisy-infill'])
  assert.deepEqual(advice({}, 'H2C'), [])
  assert.deepEqual(advice({ sparse_infill_pattern: 'grid' }), [])
  assert.deepEqual(advice({ sparse_infill_density: '0%' }), [])
  assert.deepEqual(advice({ sparse_infill_acceleration: '40%' }), [])
  assert.deepEqual(advice({ sparse_infill_acceleration: '8001' }), ['process.advice.noisy-infill'])
})

test('objects take every setting the engine reads from one, and parts only what applies to part of an object', () => {
  for (const key of ['seam_gap', 'outer_wall_speed', 'support_interface_filament', 'layer_height']) {
    assert.ok(PER_OBJECT_PROCESS_KEYS.includes(key), key)
  }
  for (const key of ['enable_prime_tower', 'spiral_mode', 'travel_speed']) assert.ok(!PER_OBJECT_PROCESS_KEYS.includes(key), key)
  assert.ok(PER_PART_PROCESS_KEYS.includes('interlocking_beam') && PER_PART_PROCESS_KEYS.includes('wall_loops'))
  for (const key of ['layer_height', 'enable_support', 'wall_filament']) assert.ok(!PER_PART_PROCESS_KEYS.includes(key), key)
})

test('a value per extruder is stored with commas, which the engine splits, and reads back as a list', () => {
  assert.equal(serializeProcessSettingValue('outer_wall_speed', ['200', '150']), '200,150')
  assert.equal(serializeProcessSettingValue('wall_loops', '3'), '3')
  assert.deepEqual(
    parseStoredProcessSettings({ outer_wall_speed: '200,150', inner_wall_speed: '200;150', wall_loops: '3', brim_type: 'no_brim' }),
    { outer_wall_speed: ['200', '150'], inner_wall_speed: ['200', '150'], wall_loops: '3', brim_type: 'no_brim' }
  )
})

test('a periodic modifier is not offered under spiral vase, but can still be turned off there', () => {
  const isEnabled = (config: Record<string, string>): boolean =>
    getProcessFieldState(computeProcessFieldStates(config).states, 'periodic_modifier').enabled
  assert.equal(isEnabled({ spiral_mode: '0', periodic_modifier: '0' }), true)
  assert.equal(isEnabled({ spiral_mode: '1', periodic_modifier: '0' }), false)
  assert.equal(isEnabled({ spiral_mode: '1', periodic_modifier: '1' }), true)
})

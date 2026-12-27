import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applySupportRecommendationChanges,
  decideSupportBaseChange,
  decideSupportInterfaceChange,
  isSolubleFilament,
  isSupportMaterialFilament,
  recommendSupportSettingsForInterfaceFilament,
  type ProcessConfig,
  type SupportRecommendationFilament
} from './index.js'
import { renderText } from './messages/catalogs.js'

/** A process config far enough from every recommendation that each recommended key moves. */
function defaultConfig(overrides: ProcessConfig = {}): ProcessConfig {
  return {
    support_top_z_distance: '0.2',
    support_bottom_z_distance: '0.2',
    support_interface_spacing: '0.5',
    support_object_xy_distance: '0.35',
    support_interface_pattern: 'auto',
    independent_support_layer_height: '1',
    support_interface_top_layers: '2',
    support_type: 'tree(auto)',
    tree_support_wall_count: '-1',
    support_interface_speed: ['80'],
    support_filament: '0',
    support_interface_filament: '0',
    thick_bridges: '0',
    ...overrides
  }
}

function filament(
  id: number,
  filamentType: string,
  extra: Partial<SupportRecommendationFilament> = {}
): SupportRecommendationFilament {
  return { id, filamentType, filamentName: null, ...extra }
}

const ZERO_GAP_INTERFACE = {
  support_top_z_distance: '0',
  support_interface_spacing: '0',
  support_interface_pattern: 'rectilinear_interlaced',
  independent_support_layer_height: '0'
}

test('a soluble interface recommends an XY distance of 0.2 and takes over the support base', () => {
  const result = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'PLA'), filament(2, 'BVOH')],
    modelFilamentIds: [1],
    config: defaultConfig()
  })
  assert.deepEqual(result?.changes, { ...ZERO_GAP_INTERFACE, support_object_xy_distance: '0.2', support_filament: '2' })
  assert.equal(renderText('en-US', result!.reason), 'The support interface uses a soluble material.')

  const dedicated = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'ABS'), filament(2, 'ABS-S')],
    modelFilamentIds: [1],
    config: defaultConfig()
  })
  assert.deepEqual(dedicated?.changes, ZERO_GAP_INTERFACE)
  assert.equal(renderText('en-US', dedicated!.reason), 'The support interface uses a dedicated support material.')
})

test('PVA adds normal supports, one wall and a zero bottom gap', () => {
  const result = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'PETG'), filament(2, 'PVA')],
    modelFilamentIds: [1],
    config: defaultConfig()
  })
  assert.deepEqual(result?.changes, {
    ...ZERO_GAP_INTERFACE,
    support_object_xy_distance: '0.2',
    support_type: 'normal(auto)',
    tree_support_wall_count: '1',
    support_bottom_z_distance: '0',
    support_filament: '2'
  })
})

test('the printer decides which entry a pairing gets', () => {
  const input = {
    interfaceFilamentId: 2,
    filaments: [filament(1, 'PETG'), filament(2, 'PLA', { filamentName: 'Bambu Support For PLA/PETG @BBL H3C', isSupport: true })],
    modelFilamentIds: [1],
    config: defaultConfig()
  }
  const onH3c = recommendSupportSettingsForInterfaceFilament({ ...input, printerModel: 'H3C' })
  assert.deepEqual(onH3c?.changes, { ...ZERO_GAP_INTERFACE, support_interface_speed: '20' })
  assert.equal(renderText('en-US', onH3c!.reason), 'Bambu Support For PLA/PETG is being used to support PETG.')

  const onA1 = recommendSupportSettingsForInterfaceFilament({ ...input, printerModel: 'A1' })
  assert.deepEqual(onA1?.changes, ZERO_GAP_INTERFACE)

  const onX2d = recommendSupportSettingsForInterfaceFilament({ ...input, printerModel: 'X2D' })
  assert.equal(onX2d?.changes.support_style, 'tree_hybrid')
  assert.equal(onX2d?.changes.support_interface_speed, '50')
})

test('PLA under a TPU print zeroes the side and bottom gaps and becomes the support base', () => {
  const result = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'TPU'), filament(2, 'PLA')],
    modelFilamentIds: [1],
    config: defaultConfig()
  })
  assert.deepEqual(result?.changes, {
    ...ZERO_GAP_INTERFACE,
    support_object_xy_distance: '0',
    support_bottom_z_distance: '0',
    support_filament: '2'
  })
})

test('a derived support type is matched as its base polymer', () => {
  // Our "PLA-S" is Studio's PLA plus a flag, so it reaches the PLA-for-TPU entry, which outranks
  // the plain "any support material" entry.
  const result = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'TPU'), filament(2, 'PLA-S')],
    modelFilamentIds: [1],
    config: defaultConfig()
  })
  assert.equal(result?.changes.support_object_xy_distance, '0')
})

test('every model material has to form a combination', () => {
  const filaments = [filament(1, 'TPU'), filament(2, 'PLA'), filament(3, 'PETG'), filament(4, 'ABS')]
  const both = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2, filaments, modelFilamentIds: [1, 3], config: defaultConfig()
  })
  // PETG's entry is the lower priority one and does not make PLA the base, so neither does the pair.
  assert.deepEqual(both?.changes, ZERO_GAP_INTERFACE)
  assert.equal(renderText('en-US', both!.reason), 'PLA is being used to support PETG.')

  const withAbs = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2, filaments, modelFilamentIds: [1, 4], config: defaultConfig()
  })
  assert.equal(withAbs, null)
})

test('the support filament is not counted among the model materials it supports', () => {
  // A host without per-plate knowledge lists every project material, the picked slot included.
  const result = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'TPU'), filament(2, 'PLA')],
    modelFilamentIds: [1, 2],
    config: defaultConfig()
  })
  assert.equal(result?.changes.support_object_xy_distance, '0')

  // Another slot of the same material is still a model material, and forms no combination.
  const twoPla = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'TPU'), filament(2, 'PLA'), filament(3, 'PLA')],
    modelFilamentIds: [1, 2, 3],
    config: defaultConfig()
  })
  assert.equal(twoPla, null)

  // A project of one material, supporting itself: nothing left to ask about.
  const alone = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 1,
    filaments: [filament(1, 'PLA')],
    modelFilamentIds: [1],
    config: defaultConfig()
  })
  assert.equal(alone, null)
})

test('nothing is recommended without interface layers, an interface, or model materials', () => {
  const base = {
    interfaceFilamentId: 2,
    filaments: [filament(1, 'PLA'), filament(2, 'PVA')],
    modelFilamentIds: [1],
    config: defaultConfig()
  }
  assert.ok(recommendSupportSettingsForInterfaceFilament(base))
  assert.equal(recommendSupportSettingsForInterfaceFilament({ ...base, config: defaultConfig({ support_interface_top_layers: '0' }) }), null)
  assert.equal(recommendSupportSettingsForInterfaceFilament({ ...base, interfaceFilamentId: 0 }), null)
  assert.equal(recommendSupportSettingsForInterfaceFilament({ ...base, interfaceFilamentId: 9 }), null)
  assert.equal(recommendSupportSettingsForInterfaceFilament({ ...base, modelFilamentIds: [] }), null)
  assert.equal(recommendSupportSettingsForInterfaceFilament({ ...base, modelFilamentIds: undefined }), null)
})

test('only the keys that would change are proposed, and none means no prompt', () => {
  const input = {
    interfaceFilamentId: 2,
    filaments: [filament(1, 'PLA'), filament(2, 'PETG')],
    modelFilamentIds: [1]
  }
  const partial = recommendSupportSettingsForInterfaceFilament({
    ...input,
    config: defaultConfig({ support_top_z_distance: '0.00', support_interface_spacing: '0' })
  })
  assert.deepEqual(partial?.changes, { support_interface_pattern: 'rectilinear_interlaced', independent_support_layer_height: '0' })

  const settled = recommendSupportSettingsForInterfaceFilament({ ...input, config: defaultConfig(ZERO_GAP_INTERFACE) })
  assert.equal(settled, null)
})

test('thick bridges are switched off in the same suggestion when the top gap will be zero', () => {
  const result = recommendSupportSettingsForInterfaceFilament({
    interfaceFilamentId: 2,
    filaments: [filament(1, 'PLA'), filament(2, 'PETG')],
    modelFilamentIds: [1],
    config: defaultConfig({ thick_bridges: '1' })
  })
  assert.deepEqual(result?.changes, { ...ZERO_GAP_INTERFACE, thick_bridges: '0' })
})

test('the project flags override the name and type heuristics in both directions', () => {
  assert.equal(isSupportMaterialFilament(filament(1, 'PLA-S')), true)
  assert.equal(isSupportMaterialFilament(filament(1, 'PLA', { filamentName: 'Bambu Support For PLA' })), true)
  assert.equal(isSupportMaterialFilament(filament(1, 'PLA-S', { isSupport: false })), false)
  assert.equal(isSupportMaterialFilament(filament(1, 'PLA', { isSupport: true })), true)
  assert.equal(isSolubleFilament(filament(1, 'PVA')), true)
  assert.equal(isSolubleFilament(filament(1, 'PVA', { isSoluble: false })), false)
  assert.equal(isSolubleFilament(filament(1, 'PLA', { isSoluble: true })), true)
  assert.equal(isSolubleFilament(filament(1, 'PLA')), false)
})

// --- The interface change as a whole: recommend, or offer the defaults back ---

const PLA_AND_PVA = [filament(1, 'PLA'), filament(2, 'PVA'), filament(3, 'PLA')]

/** A config after the PVA recommendation for slot 2 was accepted. */
function configWithPvaApplied(overrides: ProcessConfig = {}): ProcessConfig {
  return defaultConfig({
    ...ZERO_GAP_INTERFACE,
    support_object_xy_distance: '0.2',
    support_type: 'normal(auto)',
    tree_support_wall_count: '1',
    support_bottom_z_distance: '0',
    support_filament: '2',
    support_interface_filament: '2',
    ...overrides
  })
}

test('choosing a combination filament is a recommendation', () => {
  const decision = decideSupportInterfaceChange({
    filaments: PLA_AND_PVA,
    modelFilamentIds: [1],
    previousConfig: defaultConfig(),
    config: defaultConfig({ support_interface_filament: '2' }),
    defaults: defaultConfig()
  })
  assert.equal(decision?.kind, 'recommend')
})

test('leaving a combination offers back the settings still at their recommended value', () => {
  const previousConfig = configWithPvaApplied()
  for (const nextInterface of ['0', '3']) {
    const decision = decideSupportInterfaceChange({
      filaments: PLA_AND_PVA,
      modelFilamentIds: [1],
      previousConfig,
      config: { ...previousConfig, support_interface_filament: nextInterface },
      defaults: defaultConfig()
    })
    assert.deepEqual(decision, {
      kind: 'restore',
      restore: {
        support_top_z_distance: '0.2',
        support_interface_spacing: '0.5',
        support_interface_pattern: 'auto',
        independent_support_layer_height: '1',
        support_object_xy_distance: '0.35',
        support_type: 'tree(auto)',
        tree_support_wall_count: '-1',
        support_bottom_z_distance: '0.2',
        support_filament: '0'
      }
    }, `interface ${nextInterface}`)
  }
})

test('a setting changed by hand since, or already at its default, is not offered back', () => {
  const previousConfig = configWithPvaApplied({ support_object_xy_distance: '0.5', support_filament: '1' })
  const decision = decideSupportInterfaceChange({
    filaments: PLA_AND_PVA,
    modelFilamentIds: [1],
    previousConfig,
    config: { ...previousConfig, support_interface_filament: '0' },
    // The preset itself already uses a zero top gap and normal supports.
    defaults: defaultConfig({ support_top_z_distance: '0', support_type: 'normal(auto)' })
  })
  assert.equal(decision?.kind, 'restore')
  const restore = decision?.kind === 'restore' ? decision.restore : {}
  assert.equal('support_object_xy_distance' in restore, false)
  assert.equal('support_filament' in restore, false)
  assert.equal('support_top_z_distance' in restore, false)
  assert.equal('support_type' in restore, false)
  assert.equal(restore.support_bottom_z_distance, '0.2')
})

test('a vector setting is restored as the whole default vector', () => {
  const filaments = [filament(1, 'PETG'), filament(2, 'PLA', { filamentName: 'Bambu Support For PLA/PETG', isSupport: true })]
  const previousConfig = defaultConfig({ ...ZERO_GAP_INTERFACE, support_interface_speed: ['20', '20'], support_interface_filament: '2' })
  const decision = decideSupportInterfaceChange({
    filaments,
    modelFilamentIds: [1],
    printerModel: 'H3C',
    previousConfig,
    config: { ...previousConfig, support_interface_filament: '0' },
    defaults: defaultConfig({ support_interface_speed: ['80', '100'] })
  })
  assert.deepEqual(decision?.kind === 'restore' ? decision.restore.support_interface_speed : null, ['80', '100'])
})

test('moving between two ordinary filaments, or with nothing left to restore, asks nothing', () => {
  const ordinary = decideSupportInterfaceChange({
    filaments: PLA_AND_PVA,
    modelFilamentIds: [1],
    previousConfig: defaultConfig({ support_interface_filament: '3' }),
    config: defaultConfig({ support_interface_filament: '0' }),
    defaults: defaultConfig()
  })
  assert.equal(ordinary, null)

  // The previous filament was a combination, but its recommendation was never taken.
  const declined = decideSupportInterfaceChange({
    filaments: PLA_AND_PVA,
    modelFilamentIds: [1],
    previousConfig: defaultConfig({ support_interface_filament: '2' }),
    config: defaultConfig({ support_interface_filament: '0' }),
    defaults: defaultConfig()
  })
  assert.equal(declined, null)
})

// --- The support base ---

test('a filament fit for the support base is recommended and takes over the interface', () => {
  const decision = decideSupportBaseChange({
    filaments: [filament(1, 'TPU'), filament(2, 'PLA')],
    modelFilamentIds: [1],
    // No interface layers: the base check is made regardless.
    config: defaultConfig({ support_filament: '2', support_interface_top_layers: '0' })
  })
  assert.equal(decision?.kind, 'recommend')
  const changes = decision?.kind === 'recommend' ? decision.recommendation.changes : {}
  assert.equal(changes.support_interface_filament, '2')
  assert.equal(changes.support_object_xy_distance, '0')
  assert.equal('support_filament' in changes, false)
})

test('a combination that does not suit the support base is warned against', () => {
  const petgUnderPla = decideSupportBaseChange({
    filaments: [filament(1, 'PLA'), filament(2, 'PETG')],
    modelFilamentIds: [1],
    config: defaultConfig({ support_filament: '2' })
  })
  assert.deepEqual(petgUnderPla, { kind: 'notRecommended' })

  // Studio warns for ANY combination without the base permission, a dedicated support material included.
  const supportMaterial = decideSupportBaseChange({
    filaments: [filament(1, 'PLA'), filament(2, 'PLA', { filamentName: 'Bambu Support For PLA', isSupport: true })],
    modelFilamentIds: [1],
    config: defaultConfig({ support_filament: '2' })
  })
  assert.deepEqual(supportMaterial, { kind: 'notRecommended' })
})

test('an ordinary support base, or Default, asks nothing', () => {
  const filaments = [filament(1, 'PLA'), filament(2, 'PLA')]
  assert.equal(decideSupportBaseChange({ filaments, modelFilamentIds: [1], config: defaultConfig({ support_filament: '2' }) }), null)
  assert.equal(decideSupportBaseChange({ filaments, modelFilamentIds: [1], config: defaultConfig({ support_filament: '0' }) }), null)
})

// --- Applying ---

test('applySupportRecommendationChanges fills every element of a vector value', () => {
  // support_interface_speed is per-extruder (coFloats); Studio's table writes the value
  // uniformly, so a dual-nozzle config must not keep a stale second element.
  const next = applySupportRecommendationChanges(
    { support_interface_speed: ['80', '120'], support_top_z_distance: '0.2' },
    { support_interface_speed: '50', support_top_z_distance: '0' }
  )
  assert.deepEqual(next.support_interface_speed, ['50', '50'])
  assert.equal(next.support_top_z_distance, '0')
})

test('applySupportRecommendationChanges leaves untouched keys alone', () => {
  const config = { support_interface_spacing: '0.5', other_key: 'x' }
  const next = applySupportRecommendationChanges(config, { support_interface_spacing: '0' })
  assert.equal(next.other_key, 'x')
  assert.equal(config.support_interface_spacing, '0.5')
})

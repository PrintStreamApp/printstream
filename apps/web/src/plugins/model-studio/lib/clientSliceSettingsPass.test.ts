/** Browser slice authoring must describe the frozen target, not preserve save-time settings. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { processOverrideWasWritten, readProcessVariantLayoutFromJson, type SceneEdit, type SlicingTarget } from '@printstream/shared'
import { THREE_MF_MODEL_SETTINGS_ENTRY, THREE_MF_PROJECT_SETTINGS_ENTRY, THREE_MF_SLICE_INFO_ENTRY } from '@printstream/shared/three-mf'
import { applyClientSliceSettings } from './clientSliceSettingsPass'
import type { RetargetResolvers } from './browserMachineRetarget'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

test('authors a selected process even when the printer did not change', async () => {
  const abort = new AbortController()
  const seenSignals: Array<AbortSignal | undefined> = []
  const resolvers: RetargetResolvers = {
    canResolve: () => true,
    machine: async (_id, _target, options) => {
      seenSignals.push(options?.signal)
      return {
        name: 'Selected Machine',
        config: {
          printer_model: 'Test Printer',
          printer_settings_id: 'Selected Machine',
          inherits: 'System Test Printer 0.4 nozzle',
          printable_area: ['0x0', '200x0', '200x200', '0x200']
        }
      }
    },
    process: async (_id, _target, options) => {
      seenSignals.push(options?.signal)
      return {
        config: {
          name: 'Selected Fine',
          layer_height: '0.12',
          sparse_infill_density: '15%'
        },
        baseConfig: {},
        overriddenKeys: []
      }
    },
    filament: async () => { throw new Error('not used') }
  }
  const target: SlicingTarget = {
    mode: 'manualProfile',
    printerProfileId: 'custom:selected',
    printerModel: 'Test Printer',
    processProfileId: 'process:selected',
    processSettingOverrides: { sparse_infill_density: '28%' },
    plateType: 'textured_pei_plate',
    filamentMappings: []
  }
  const output = {
    [THREE_MF_PROJECT_SETTINGS_ENTRY]: encoder.encode(JSON.stringify({
      printer_model: 'Test Printer',
      printer_settings_id: 'Selected Machine',
      print_settings_id: 'Old Draft',
      layer_height: '0.28',
      sparse_infill_density: '5%',
      filament_settings_id: ['Generic PLA'],
      filament_colour: ['#FFFFFF'],
      inherits_group: ['Old process parent', 'Old filament parent', 'Old machine parent']
    })),
    [THREE_MF_SLICE_INFO_ENTRY]: encoder.encode(
      '<config>\n  <metadata key="printer_model_id" value="OLD"/>\n  <plate><filament id="1" group_id="0"/></plate>\n</config>'
    )
  }

  await applyClientSliceSettings(output, { plates: [] } as unknown as SceneEdit, {
    target,
    slicerTargetId: 'engine-1',
    resolvers,
    signal: abort.signal
  })

  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>
  assert.equal(settings.print_settings_id, 'Selected Fine')
  assert.equal(settings.layer_height, '0.12')
  assert.equal(settings.sparse_infill_density, '28%')
  assert.equal(settings.curr_bed_type, 'Textured PEI Plate')
  assert.deepEqual(settings.inherits_group, ['', 'Old filament parent', 'System Test Printer 0.4 nozzle'])
  assert.doesNotMatch(decoder.decode(output[THREE_MF_SLICE_INFO_ENTRY]), /printer_model_id/)
  assert.doesNotMatch(decoder.decode(output[THREE_MF_SLICE_INFO_ENTRY]), /group_id/)
  assert.deepEqual(seenSignals, [abort.signal, abort.signal])
})

test('authors per-slot filament selection and lets slot overrides beat slice-wide overrides', async () => {
  const resolvers: RetargetResolvers = {
    canResolve: () => true,
    machine: async () => ({
      name: 'Dual Machine',
      config: {
        printer_model: 'Dual Printer',
        printer_settings_id: 'Dual Machine',
        physical_extruder_map: ['1', '0'],
        extruder_nozzle_stats: ['Standard#1', 'Standard#1']
      }
    }),
    process: async () => ({ config: {}, baseConfig: {}, overriddenKeys: [] }),
    filament: async () => ({
      config: {
        filament_settings_id: ['Selected PETG'],
        filament_type: ['PETG'],
        nozzle_temperature: ['245']
      },
      baseConfig: {},
      overriddenKeys: []
    })
  }
  const target: SlicingTarget = {
    mode: 'manualProfile',
    printerProfileId: 'machine:dual',
    printerModel: 'Dual Printer',
    processProfileId: null,
    filamentSettingOverrides: { nozzle_temperature: '250' },
    filamentMappings: [{
      projectFilamentId: 1,
      profileId: 'filament:petg',
      source: 'manual',
      toolheadId: 'nozzle-1',
      settingOverrides: { nozzle_temperature: '255' }
    }]
  }
  const edit = {
    plates: [],
    // The frozen target below moves this slot to nozzle 1. The edit's older value must not win.
    filaments: [{ color: '#ffffff', type: 'PETG', settingsId: 'Old PLA', nozzleId: 0 }]
  } as unknown as SceneEdit
  const output = {
    [THREE_MF_PROJECT_SETTINGS_ENTRY]: encoder.encode(JSON.stringify({
      filament_settings_id: ['Old PLA'],
      filament_type: ['PLA'],
      nozzle_temperature: ['210']
    })),
    [THREE_MF_MODEL_SETTINGS_ENTRY]: encoder.encode('<config><plate><metadata key="filament_map_mode" value="Auto For Flush"/></plate></config>')
  }

  await applyClientSliceSettings(output, edit, { target, slicerTargetId: null, resolvers })

  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>
  assert.deepEqual(settings.filament_settings_id, ['Selected PETG'])
  assert.deepEqual(settings.filament_type, ['PETG'])
  assert.deepEqual(settings.nozzle_temperature, ['255'])
  assert.deepEqual(settings.filament_nozzle_map, ['1'])
  assert.equal(settings.filament_map_mode, 'Manual')
  assert.deepEqual(settings.filament_map, ['1'])
  assert.match(decoder.decode(output[THREE_MF_MODEL_SETTINGS_ENTRY]), /filament_map_mode" value="Manual"/)
  assert.match(decoder.decode(output[THREE_MF_MODEL_SETTINGS_ENTRY]), /filament_maps" value="1"/)
})

test('clears an inherited manual map when retargeting to a single-nozzle machine', async () => {
  const resolvers: RetargetResolvers = {
    canResolve: () => true,
    machine: async () => ({
      name: 'Single Machine',
      config: {
        printer_model: 'Single Printer',
        printer_settings_id: 'Single Machine',
        physical_extruder_map: ['0'],
        extruder_nozzle_stats: ['Standard#1']
      }
    }),
    process: async () => ({ config: {}, baseConfig: {}, overriddenKeys: [] }),
    filament: async () => { throw new Error('not used') }
  }
  const target: SlicingTarget = {
    mode: 'manualProfile',
    printerProfileId: 'machine:single',
    printerModel: 'Single Printer',
    filamentMappings: [{ projectFilamentId: 1, source: 'manual' }]
  }
  const output = {
    [THREE_MF_PROJECT_SETTINGS_ENTRY]: encoder.encode(JSON.stringify({
      filament_settings_id: ['PLA'],
      filament_type: ['PLA'],
      filament_colour: ['#FFFFFF'],
      filament_map_mode: 'Manual',
      filament_map: ['2']
    })),
    [THREE_MF_MODEL_SETTINGS_ENTRY]: encoder.encode(
      '<config><plate><metadata key="filament_map_mode" value="Manual"/><metadata key="filament_maps" value="2"/></plate></config>'
    )
  }

  await applyClientSliceSettings(output, { plates: [], filaments: [{ color: '#FFFFFF', type: 'PLA' }] } as unknown as SceneEdit, {
    target,
    slicerTargetId: null,
    resolvers
  })

  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>
  assert.equal('filament_map_mode' in settings, false)
  assert.equal('filament_map' in settings, false)
  assert.doesNotMatch(decoder.decode(output[THREE_MF_MODEL_SETTINGS_ENTRY]), /filament_map/)
})

// A BambuStudio project with Custom grouping on a rack printer says "Nozzle Manual", which the
// engine refuses unless five maps come with it. The slice pass must not hand that through.
test('a Nozzle Manual grouping never reaches the engine from the browser-prepared route', async () => {
  const resolversFor = (physicalExtruderMap: string[]): RetargetResolvers => ({
    canResolve: () => true,
    machine: async () => ({
      name: 'Rack Machine',
      config: { printer_model: 'Rack Printer', printer_settings_id: 'Rack Machine', physical_extruder_map: physicalExtruderMap }
    }),
    process: async () => ({ config: {}, baseConfig: {}, overriddenKeys: [] }),
    filament: async () => { throw new Error('not used') }
  })
  const plate = '<config><plate><metadata key="filament_map_mode" value="Nozzle Manual"/><metadata key="filament_maps" value="1 1"/></plate></config>'
  const prepare = async (physicalExtruderMap: string[], filamentMap: string[], toolheadIds: Array<string | undefined>) => {
    const output = {
      [THREE_MF_PROJECT_SETTINGS_ENTRY]: encoder.encode(JSON.stringify({
        filament_settings_id: ['PLA', 'PLA'], filament_type: ['PLA', 'PLA'], filament_colour: ['#FFFFFF', '#000000'],
        physical_extruder_map: physicalExtruderMap, filament_map_mode: 'Nozzle Manual', filament_map: filamentMap
      })),
      [THREE_MF_MODEL_SETTINGS_ENTRY]: encoder.encode(plate)
    }
    const target: SlicingTarget = {
      mode: 'manualProfile', printerProfileId: 'machine:rack', printerModel: 'Rack Printer',
      filamentMappings: toolheadIds.map((toolheadId, index) => ({ projectFilamentId: index + 1, source: 'manual' as const, toolheadId }))
    }
    await applyClientSliceSettings(output, { plates: [], filaments: [{ color: '#FFFFFF', type: 'PLA' }, { color: '#000000', type: 'PLA' }] } as unknown as SceneEdit, {
      target, slicerTargetId: null, resolvers: resolversFor(physicalExtruderMap)
    })
    return {
      settings: JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>,
      plates: decoder.decode(output[THREE_MF_MODEL_SETTINGS_ENTRY])
    }
  }

  // One extruder (H3C, P3C): nothing we can express, so the engine groups.
  const oneExtruder = await prepare(['0'], ['1', '1'], [undefined, undefined])
  assert.equal('filament_map_mode' in oneExtruder.settings, false)
  assert.doesNotMatch(oneExtruder.plates, /filament_map/)

  // Two extruders (H2C), nozzles named: an extruder-level Manual grouping replaces it.
  const kept = await prepare(['1', '0'], ['2', '1'], ['nozzle-0', 'nozzle-1'])
  assert.equal(kept.settings.filament_map_mode, 'Manual')
  assert.match(kept.plates, /key="filament_map_mode" value="Manual"/)
  assert.doesNotMatch(kept.plates, /Nozzle Manual/)

  // Two extruders, grouping handed back to the slicer: no mode survives on project or plates.
  const handedBack = await prepare(['1', '0'], ['2', '1'], [undefined, undefined])
  assert.equal('filament_map_mode' in handedBack.settings, false)
  assert.doesNotMatch(handedBack.plates, /filament_map/)
})

for (const sessionIds of [[2, 3], [3, 2]]) {
  test(`prepares surviving session materials ${sessionIds.join(',')} in saved-slot order`, async () => {
    const { slicingTargetWithSavedMaterials } = await import('../../../lib/slicingTargetMaterials')
    const { inspectProjectFilamentPhysics } = await import('@printstream/shared')
    const names: Record<number, string> = { 2: 'Selected Metal', 3: 'Selected PETG' }
    const densities: Record<number, string> = { 2: '1.3', 3: '1.4' }
    const target: SlicingTarget = {
      mode: 'manualProfile', printerModel: 'Single Printer', printerProfileId: 'machine:single',
      filamentMappings: [2, 3].map((id) => ({
        projectFilamentId: id, source: 'manual', profileId: String(id),
        settingOverrides: { filament_density: densities[id]! }
      }))
    }
    const settings = {
      filament_settings_id: sessionIds.map((id) => names[id]),
      filament_colour: ['#444444', '#FFFFFF'], filament_type: ['PLA', 'PETG'],
      filament_density: ['1.2', '1.2'], filament_diameter: ['1.75', '1.75'],
      filament_flow_ratio: ['1', '1'], nozzle_temperature: ['220', '240'],
      nozzle_temperature_initial_layer: ['220', '240']
    }
    const output = { [THREE_MF_PROJECT_SETTINGS_ENTRY]: encoder.encode(JSON.stringify(settings)) }
    const frozenTarget = slicingTargetWithSavedMaterials(target, sessionIds)
    await applyClientSliceSettings(output, {
      plates: [], filaments: sessionIds.map(() => ({ color: '#FFFFFF' }))
    } as unknown as SceneEdit, {
      target: frozenTarget, slicerTargetId: null,
      resolvers: {
        canResolve: () => true,
        machine: async () => ({ name: 'Single Machine', config: {
          printer_model: 'Single Printer', physical_extruder_map: ['0'], extruder_nozzle_stats: ['Standard#1']
        } }),
        process: async () => ({ config: {}, baseConfig: {}, overriddenKeys: [] }),
        filament: async (id) => ({
          config: { name: names[Number(id)]!, filament_density: [densities[Number(id)]!] },
          baseConfig: {}, overriddenKeys: []
        })
      }
    })
    const json = decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])
    const authored = JSON.parse(json)
    assert.deepEqual(authored.filament_settings_id, sessionIds.map((id) => names[id]))
    assert.deepEqual(authored.filament_density, sessionIds.map((id) => densities[id]))
    assert.equal(inspectProjectFilamentPhysics(json)?.inconsistent, false)
    assert.deepEqual(target.filamentMappings?.map((mapping) => mapping.projectFilamentId), [2, 3], 'session target remains unchanged')
  })
}

function dualMachineResolvers(config: Record<string, unknown>): RetargetResolvers {
  return {
    canResolve: () => true,
    machine: async () => ({ name: 'Bambu Lab X2D 0.4 nozzle', config }),
    process: async () => { throw new Error('not used') },
    filament: async () => { throw new Error('not used') }
  }
}

const X2D_CONFIG = {
  printer_model: 'Bambu Lab X2D',
  printer_settings_id: 'Bambu Lab X2D 0.4 nozzle',
  nozzle_diameter: ['0.4', '0.4'],
  physical_extruder_map: ['1', '0'],
  default_nozzle_volume_type: ['Standard', 'Standard'],
  extruder_max_nozzle_count: ['1', '1'],
  machine_start_gcode: ';===== machine: X2D ===== M620 S[initial_no_support_filament_id]A H[initial_no_support_hotend] B'
}

function p1pProject(extra: Record<string, unknown> = {}): Record<string, Uint8Array> {
  return {
    [THREE_MF_PROJECT_SETTINGS_ENTRY]: encoder.encode(JSON.stringify({
      printer_model: 'Bambu Lab P1P',
      printer_settings_id: 'Bambu Lab P1P 0.4 nozzle',
      nozzle_diameter: ['0.4'],
      filament_settings_id: ['Generic PLA', 'Generic PETG'],
      filament_colour: ['#FFFFFF', '#000000'],
      filament_type: ['PLA', 'PETG'],
      flush_volumes_matrix: ['0', '280', '280', '0'],
      machine_start_gcode: ';===== machine: P1P ===== M620 S[initial_extruder]A T[initial_extruder]',
      ...extra
    }))
  }
}

const X2D_TARGET: SlicingTarget = {
  mode: 'manualProfile',
  printerProfileId: 'machine:x2d',
  printerModel: 'X2D',
  processProfileId: null,
  machineSettingOverrides: {},
  filamentMappings: []
}

// The reported print: a P1P project switched to an X2D sliced with the P1P's start G-code, which
// never selects a hotend. With the switch no longer carrying the P1P's printer changes, the X2D's
// own start sequence is what the engine gets.
test('a P1P project sliced for an X2D gets the X2D start G-code', async () => {
  const output = p1pProject()
  await applyClientSliceSettings(output, { plates: [] } as unknown as SceneEdit, {
    target: X2D_TARGET,
    slicerTargetId: null,
    resolvers: dualMachineResolvers(X2D_CONFIG)
  })
  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>
  assert.match(String(settings.machine_start_gcode), /machine: X2D/)
})

test('the nozzle flows picked for the new printer are written into the prepared project', async () => {
  const config = {
    ...X2D_CONFIG,
    extruder_variant_list: ['Direct Drive Standard,Direct Drive High Flow', 'Bowden Standard,Bowden High Flow'],
    printer_extruder_id: ['1', '1', '2', '2'],
    printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Bowden Standard', 'Bowden High Flow']
  }
  const flows = async (toolheads: SlicingTarget['toolheads']) => {
    const output = p1pProject({ nozzle_volume_type: ['High Flow'] })
    await applyClientSliceSettings(output, { plates: [] } as unknown as SceneEdit, {
      target: { ...X2D_TARGET, toolheads }, slicerTargetId: null, resolvers: dualMachineResolvers(config)
    })
    return (JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>).nozzle_volume_type
  }
  assert.deepEqual(await flows([{ id: 'nozzle-1', label: 'Left', nozzleFlow: 'standard' }, { id: 'nozzle-0', label: 'Right', nozzleFlow: 'high' }]), ['Standard', 'High Flow'])
  assert.deepEqual(await flows(undefined), ['Standard', 'Standard'], 'the P1P nozzle does not come along')
})

// The purge grid is edited for the SELECTED printer (two blocks on an X2D) while the scene bake
// checks it against the opened P1P file (one block) and drops it. It must land after the retarget.
test('a purge grid edited for the selected dual-nozzle printer survives the retarget', async () => {
  const output = p1pProject()
  const grid = [[[0, 111], [222, 0]], [[0, 333], [444, 0]]]
  await applyClientSliceSettings(output, { plates: [], flushVolumes: { matrix: grid, multiplier: [1, 1] } } as unknown as SceneEdit, {
    target: X2D_TARGET,
    slicerTargetId: null,
    resolvers: dualMachineResolvers(X2D_CONFIG)
  })
  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>
  assert.deepEqual(settings.flush_volumes_matrix, ['0', '111', '222', '0', '0', '333', '444', '0'])
})

// The reported refusal, end to end: a P-series project with a tuned wall speed, sliced for an X2D.
// The bake lays the carried override onto the X2D's six nozzle columns; the server's proof check
// must accept exactly what the bake wrote, given the layout the browser sends beside the project.
test('a per-nozzle override the bake re-lays for an X2D passes the prepared-project check', async () => {
  const sourceLayout = {
    print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'],
    print_extruder_id: ['1', '1']
  }
  const output = p1pProject({ ...sourceLayout, outer_wall_speed: ['200', '300'] })
  const sourceLayoutSent = readProcessVariantLayoutFromJson(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY]))
  const x2dMachine = {
    ...X2D_CONFIG,
    extruder_variant_list: ['Direct Drive Standard,Direct Drive High Flow,Direct Drive E3D High Flow', 'Bowden Standard,Bowden High Flow,Bowden E3D High Flow']
  }
  const resolvers: RetargetResolvers = {
    ...dualMachineResolvers(x2dMachine),
    process: async () => ({
      config: {
        name: '0.20mm Standard @BBL X2D',
        print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive E3D High Flow', 'Bowden Standard', 'Bowden High Flow', 'Bowden E3D High Flow'],
        print_extruder_id: ['1', '1', '1', '2', '2', '2'],
        outer_wall_speed: ['200', '500', '500', '50', '50', '50']
      },
      baseConfig: {},
      overriddenKeys: []
    })
  }
  const authored = ['250', '320']
  await applyClientSliceSettings(output, { plates: [] } as unknown as SceneEdit, {
    target: { ...X2D_TARGET, processProfileId: 'process:x2d', processSettingOverrides: { outer_wall_speed: authored } },
    slicerTargetId: null,
    resolvers
  })
  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>

  assert.deepEqual(settings.outer_wall_speed, ['250', '320', '500', '50', '50', '50'], 'tuning lands on the matching X2D nozzle columns')
  assert.deepEqual(sourceLayoutSent, sourceLayout)
  assert.equal(processOverrideWasWritten(settings, 'outer_wall_speed', authored, sourceLayoutSent), true)
})

// A project whose last slot has no mapping (a mixed-filament recipe slot is never mapped). The
// rebind list was sized from the highest MAPPED slot, the shared rebind refuses a list that does not
// cover every project slot, and so no material preset was written at all and the slice was refused.
test('a material preset is written even when the last project slot has no mapping', async () => {
  const output = p1pProject()
  const resolvers: RetargetResolvers = {
    ...dualMachineResolvers(X2D_CONFIG),
    filament: async () => ({
      config: { name: 'Bambu PLA Basic @BBL X2D', filament_type: ['PLA'], nozzle_temperature: ['220'] },
      baseConfig: {},
      overriddenKeys: []
    })
  }
  await applyClientSliceSettings(output, { plates: [] } as unknown as SceneEdit, {
    target: {
      ...X2D_TARGET,
      filamentMappings: [{ projectFilamentId: 1, profileId: 'filament:pla', materialType: 'PLA', color: '#FFFFFF', source: 'manual' }]
    },
    slicerTargetId: null,
    resolvers
  })
  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>
  assert.deepEqual(settings.filament_settings_id, ['Bambu PLA Basic @BBL X2D', 'Generic PETG'], 'slot 1 rebound, slot 2 kept')
})

// With no resolvable process preset (a preset saved inside the project) the overrides were written
// verbatim after the machine switch: a P-series speed kept 2 columns under the X2D's 6.
test('without a resolvable process preset, a per-nozzle override is still laid onto the new columns', async () => {
  const sourceLayout = {
    print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'],
    print_extruder_id: ['1', '1']
  }
  const output = p1pProject({ ...sourceLayout, outer_wall_speed: ['200', '300'] })
  const x2dMachine = {
    ...X2D_CONFIG,
    extruder_variant_list: ['Direct Drive Standard,Direct Drive High Flow,Direct Drive E3D High Flow', 'Bowden Standard,Bowden High Flow,Bowden E3D High Flow']
  }
  const base = dualMachineResolvers(x2dMachine)
  await applyClientSliceSettings(output, { plates: [] } as unknown as SceneEdit, {
    target: { ...X2D_TARGET, processProfileId: 'project:process', processSettingOverrides: { outer_wall_speed: ['250', '320'] } },
    slicerTargetId: null,
    resolvers: { ...base, canResolve: (id) => !id.startsWith('project:') }
  })
  const settings = JSON.parse(decoder.decode(output[THREE_MF_PROJECT_SETTINGS_ENTRY])) as Record<string, unknown>
  const written = settings.outer_wall_speed as string[]
  assert.equal(written.length, 6, 'one value per X2D column')
  assert.deepEqual(written.slice(0, 2), ['250', '320'])
  assert.equal(processOverrideWasWritten(settings, 'outer_wall_speed', ['250', '320'], sourceLayout), true)
})

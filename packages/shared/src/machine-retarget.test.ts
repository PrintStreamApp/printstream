import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyMachineRetargetToProjectSettings,
  applyMachineSettingOverrides,
  applyProcessProfileToProjectSettings,
  declaredPrintersAcceptMachine,
  processPresetFitsMachine,
  projectProcessSystemName,
  resolveRetargetProcessReplacement,
  retargetProjectSettingsToMachine,
  stripSliceInfoPrinterModelId,
  type ProfileRecord
} from './machine-retarget.js'
import { readMachineInheritsSlot } from './three-mf-project-config.js'

// A single-extruder A1-mini-ish project (only the fields that matter here).
const a1Project = {
  printer_settings_id: 'Bambu Lab A1 mini 0.4 nozzle',
  printer_model: 'Bambu Lab A1 mini',
  printable_area: ['0x0', '180x0', '180x180', '0x180'],
  nozzle_diameter: ['0.4'],
  physical_extruder_map: ['0'],
  extruder_variant_list: ['Direct Drive Standard'],
  filament_type: ['PLA', 'PLA'],
  // The array BambuStudio counts to locate the machine slot in `inherits_group` /
  // `different_settings_to_system` (`PresetBundle.cpp:3751`), so a fixture without it states no
  // filament count at all and every slot assertion below would be vacuous.
  filament_colour: ['#F2754E', '#FFFFFF'],
  filament_settings_id: ['Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M'],
  nozzle_temperature: ['220', '220'],
  filament_nozzle_map: ['0', '0']
}

// A resolved dual-extruder H2D-ish machine profile.
const h2dMachine = {
  name: 'Bambu Lab H2D 0.4 nozzle',
  type: 'machine',
  inherits: 'fdm_machine_common',
  printer_model: 'Bambu Lab H2D',
  printable_area: ['0x0', '325x0', '325x320', '0x320'],
  nozzle_diameter: ['0.4', '0.4'],
  physical_extruder_map: ['1', '0'],
  extruder_variant_list: ['Direct Drive High Flow', 'Direct Drive High Flow'],
  default_nozzle_volume_type: ['High Flow', 'High Flow'],
  extruder_max_nozzle_count: ['1', '1']
}

/** The process that takes over, or null when the project keeps its own. */
const fallbackFor = async (input: Parameters<typeof resolveRetargetProcessReplacement>[0]) =>
  (await resolveRetargetProcessReplacement(input))?.process ?? null

test('retargets project_settings to the target machine, preserving filaments + layout fields', () => {
  const out = retargetProjectSettingsToMachine(a1Project, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })

  // Machine identity + machine-owned fields switch to H2D.
  assert.equal(out.printer_settings_id, 'Bambu Lab H2D 0.4 nozzle')
  assert.equal(out.printer_model, 'Bambu Lab H2D')
  assert.deepEqual(out.printable_area, ['0x0', '325x0', '325x320', '0x320'])
  assert.deepEqual(out.nozzle_diameter, ['0.4', '0.4'])
  assert.deepEqual(out.physical_extruder_map, ['1', '0'])

  // Dependent runtime maps are re-derived for the new (dual-extruder) topology. The per-FILAMENT
  // nozzle map keeps each slot's own assignment when the target still has that nozzle, both
  // filaments were on nozzle 0 and H2D has one, so they stay there. (This assertion used to expect
  // `physical_extruder_map` copied in verbatim, which only looked right because a 2-filament project
  // and a 2-extruder machine have the same length: it silently split the two filaments across
  // nozzles, and for any other filament count it produced a WRONG-LENGTH map that BambuStudio read
  // out of bounds. See the per-filament tests below.)
  assert.deepEqual(out.filament_nozzle_map, ['0', '0'])
  assert.ok(Array.isArray(out.filament_volume_map) && (out.filament_volume_map as string[]).length === 2)

  // Filament selection + the project's own filament settings are untouched.
  assert.deepEqual(out.filament_settings_id, ['Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M'])
  assert.deepEqual(out.nozzle_temperature, ['220', '220'])

  // Printer-compatibility is re-declared for the target so stale source-printer chips don't linger.
  assert.deepEqual(out.print_compatible_printers, ['Bambu Lab H2D 0.4 nozzle'])
  // The project carried no compatible_printers, so none is added (matches BambuStudio).
  assert.equal(out.compatible_printers, undefined)

  // Profile metadata never leaks into project_settings.
  assert.equal(out.name, undefined)
  assert.equal(out.type, undefined)
  assert.equal(out.inherits, undefined)
})

test('retarget rewrites a project’s stale printer-compatibility declarations to the target', () => {
  const out = retargetProjectSettingsToMachine(
    { ...a1Project, print_compatible_printers: ['Bambu Lab A1 mini 0.4 nozzle'], compatible_printers: ['Bambu Lab A1 mini 0.4 nozzle'] },
    h2dMachine,
    { printerSettingsId: 'Bambu Lab H2D 0.4 nozzle', printerModel: 'Bambu Lab H2D' }
  )
  assert.deepEqual(out.print_compatible_printers, ['Bambu Lab H2D 0.4 nozzle'])
  assert.deepEqual(out.compatible_printers, ['Bambu Lab H2D 0.4 nozzle'])
})

test('applyProcessProfileToProjectSettings brings the process over, sets print_settings_id, and applies overrides', () => {
  const project = {
    print_settings_id: '0.20mm Standard @BBL A1M',
    layer_height: '0.2',
    wall_loops: '2',
    sparse_infill_density: '15%',
    filament_settings_id: ['Bambu PLA Basic @BBL A1M']
  }
  const h2dProcess = {
    name: '0.20mm Standard @BBL H2D',
    type: 'process',
    inherits: 'fdm_process_common',
    layer_height: '0.2',
    wall_loops: '3',
    compatible_printers: ['Bambu Lab H2D 0.4 nozzle']
  }
  const out = applyProcessProfileToProjectSettings(project, h2dProcess, { sparse_infill_density: '20%' })

  assert.equal(out.print_settings_id, '0.20mm Standard @BBL H2D')
  assert.equal(out.wall_loops, '3') // overwritten from the target process
  assert.equal(out.sparse_infill_density, '20%') // user override wins
  assert.equal(out.compatible_printers, undefined) // compatibility declaration is not a setting
  assert.deepEqual(out.filament_settings_id, ['Bambu PLA Basic @BBL A1M']) // filament selection untouched
  assert.equal(out.name, undefined)
})

test('retarget blanks the inherited machine parent so the CLI derives the system printer from the new id', () => {
  // A project saved with a CUSTOM machine preset carries its parent in inherits_group's
  // machine (last) slot; 2.7.1+ CLIs validate loaded filaments against that name, so a
  // stale "Bambu Lab P1P 0.4 nozzle" fails the slice after the retarget.
  const out = retargetProjectSettingsToMachine({
    ...a1Project,
    // Four entries because `a1Project` declares TWO filaments: `[process, f1, f2, machine]`. The
    // machine slot is found at `filamentCount + 1`, so a fixture whose width disagrees with its own
    // filament arrays would assert against a slot the engine never reads.
    inherits_group: ['0.20mm Standard @BBL A1M', 'Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M', 'Bambu Lab P1P 0.4 nozzle']
  }, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(out.inherits_group, ['0.20mm Standard @BBL A1M', 'Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M', ''])
})

test('retarget keeps a custom machine linked to its system parent', () => {
  const out = retargetProjectSettingsToMachine({
    ...a1Project,
    inherits_group: ['0.20mm Standard @BBL A1M', 'PLA parent 1', 'PLA parent 2', 'Old machine']
  }, {
    ...h2dMachine,
    name: 'Custom H2D'
  }, {
    printerSettingsId: 'Custom H2D',
    printerModel: 'Bambu Lab H2D',
    printerPresetInherits: 'Bambu Lab H2D 0.4 nozzle'
  })

  assert.deepEqual(out.inherits_group, [
    '0.20mm Standard @BBL A1M',
    'PLA parent 1',
    'PLA parent 2',
    'Bambu Lab H2D 0.4 nozzle'
  ])
})

test('the machine parent is cleared at the filament-count index, not at the array end', () => {
  // Regression: derived from `inherits_group.length - 1`, this blanked whatever entry happened to
  // sit last. On a project carrying a LONG record (a stale slot left by an earlier save) that is
  // junk the engine never reads, so the stale machine parent survived the retarget and the CLI's
  // compatibility check overrode the `printer_settings_id` just written.
  const out = retargetProjectSettingsToMachine({
    ...a1Project,
    inherits_group: ['0.20mm Standard @BBL A1M', 'Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M', 'Bambu Lab P1P 0.4 nozzle', 'left over']
  }, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(
    out.inherits_group,
    ['0.20mm Standard @BBL A1M', 'Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M', '', 'left over'],
    'slot 3 is the machine slot for a 2-filament project; the trailing junk is left for the repair stage'
  )
})

test('applyProcessProfileToProjectSettings blanks the inherited process parent alongside print_settings_id', () => {
  const out = applyProcessProfileToProjectSettings({
    ...a1Project,
    inherits_group: ['0.20mm Custom Standard', 'Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M', '']
  }, {
    name: '0.20mm Standard @BBL H2D',
    type: 'process',
    layer_height: '0.2'
  })
  assert.equal(out.print_settings_id, '0.20mm Standard @BBL H2D')
  assert.deepEqual(out.inherits_group, ['', 'Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M', ''])
})

test('retarget to a dual-nozzle machine resizes flush_volumes_matrix for the new extruder count', () => {
  // Regression: `flush_volumes_matrix` is a PROJECT key, so the machine-profile overwrite never
  // touched it and a single-nozzle-sized matrix survived onto a 2-extruder machine. BambuStudio
  // then read the missing second block out of bounds and segfaulted at ~71% (CLI exit 139):
  // reproduced on real projects retargeted onto both dual-nozzle machine families.
  const singleFilamentProject = { ...a1Project, filament_colour: ['#F2754E'], flush_volumes_matrix: ['0'] }
  const out = retargetProjectSettingsToMachine(singleFilamentProject, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(out.flush_volumes_matrix, ['0', '0'])
})

test('retarget preserves an already correctly sized flush_volumes_matrix', () => {
  const twoFilamentProject = {
    ...a1Project,
    filament_colour: ['#000000', '#FFFFFF'],
    flush_volumes_matrix: ['0', '632', '136', '0', '0', '632', '136', '0']
  }
  const out = retargetProjectSettingsToMachine(twoFilamentProject, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(out.flush_volumes_matrix, ['0', '632', '136', '0', '0', '632', '136', '0'])
})

test('retarget to a dual-nozzle machine resizes flush_multiplier for the new extruder count', () => {
  // Regression (prod, exit 156): the engine validates the matrix against `flush_multiplier.size()`,
  // so a repaired 2-block matrix beside the source machine's one-entry multiplier fails every
  // multi-filament slice at "Generating G-code" with "Flush volumes matrix do not match to the
  // correct size!". A/B-reproduced against BambuStudio 2.7.1.62.
  const project = {
    ...a1Project,
    filament_colour: ['#000000', '#FFFFFF'],
    flush_volumes_matrix: ['0', '632', '136', '0'],
    flush_multiplier: ['1']
  }
  const out = retargetProjectSettingsToMachine(project, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(out.flush_multiplier, ['1', '1'])
  // A legacy bare-scalar multiplier (old single-nozzle saves) resizes the same way.
  const scalar = retargetProjectSettingsToMachine({ ...project, flush_multiplier: '1' }, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(scalar.flush_multiplier, ['1', '1'])
  // An absent multiplier is authored outright: the engine's default is one entry, which fails the
  // same check on a two-extruder machine.
  const absent = retargetProjectSettingsToMachine({ ...project, flush_multiplier: undefined }, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(absent.flush_multiplier, ['1', '1'])
})

test('retarget resizes flush_multiplier_fast only when the project carries it', () => {
  const base = {
    ...a1Project,
    filament_colour: ['#000000', '#FFFFFF'],
    flush_volumes_matrix: ['0', '632', '136', '0'],
    flush_multiplier: ['1']
  }
  const withFast = retargetProjectSettingsToMachine({ ...base, flush_multiplier_fast: ['1.2'] }, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(withFast.flush_multiplier_fast, ['1.2', '1.2'])
  // Genuine Bambu saves routinely omit the fast multiplier; absence is safe (only fast purge mode
  // reads it), so the retarget must not invent the key.
  const withoutFast = retargetProjectSettingsToMachine(base, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.equal(withoutFast.flush_multiplier_fast, undefined)
})

test('retarget to a single-nozzle machine truncates a dual-length flush_multiplier', () => {
  // A resolved single-extruder machine (only the fields that matter here).
  const a1Machine = {
    name: 'Bambu Lab A1 0.4 nozzle',
    type: 'machine',
    printer_model: 'Bambu Lab A1',
    printable_area: ['0x0', '256x0', '256x256', '0x256'],
    nozzle_diameter: ['0.4'],
    physical_extruder_map: ['0'],
    extruder_variant_list: ['Direct Drive Standard']
  }
  const dualProject = {
    ...a1Project,
    printer_settings_id: 'Bambu Lab H2D 0.4 nozzle',
    printer_model: 'Bambu Lab H2D',
    nozzle_diameter: ['0.4', '0.4'],
    filament_colour: ['#000000', '#FFFFFF'],
    flush_volumes_matrix: ['0', '632', '136', '0', '0', '632', '136', '0'],
    flush_multiplier: ['1', '0.9']
  }
  const out = retargetProjectSettingsToMachine(dualProject, a1Machine, {
    printerSettingsId: 'Bambu Lab A1 0.4 nozzle',
    printerModel: 'Bambu Lab A1'
  })
  assert.deepEqual(out.flush_volumes_matrix, ['0', '632', '136', '0'])
  assert.deepEqual(out.flush_multiplier, ['1'])
})

// `filament_nozzle_map` is indexed by FILAMENT, not by extruder. Copying `physical_extruder_map`
// into it produced a wrong-LENGTH map whenever the filament count differed from the extruder count,
// and BambuStudio then read a filament's extruder past the end of that vector: the documented
// "can not be printed on extruder <garbage>" abort / mid-slice SIGSEGV (CLI exit 139).
test('retarget rebuilds filament_nozzle_map per FILAMENT, not per extruder', () => {
  // 3 filaments onto a 2-extruder machine: the map must have 3 entries, not 2.
  const threeFilaments = {
    ...a1Project,
    filament_type: ['PLA', 'PETG', 'PLA'],
    filament_settings_id: ['A', 'B', 'C'],
    filament_nozzle_map: ['0', '0', '0']
  }
  const toH2D = retargetProjectSettingsToMachine(threeFilaments, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.equal((toH2D.filament_nozzle_map as string[]).length, 3, 'one entry per filament')
})

test('a dual -> single-nozzle retarget collapses every filament onto the remaining extruder', () => {
  // The H2D project has a filament assigned to the LEFT nozzle; A1 mini has only extruder 0, so
  // leaving the 1 behind is exactly what made the slice reference a nozzle that does not exist.
  const h2dProject = {
    ...a1Project,
    printer_settings_id: 'Bambu Lab H2D 0.4 nozzle',
    printer_model: 'Bambu Lab H2D',
    nozzle_diameter: ['0.4', '0.4'],
    physical_extruder_map: ['1', '0'],
    filament_type: ['PETG', 'PLA'],
    filament_settings_id: ['A', 'B'],
    filament_nozzle_map: ['1', '0']
  }
  const a1Machine = {
    name: 'Bambu Lab A1 mini 0.4 nozzle',
    type: 'machine',
    printer_model: 'Bambu Lab A1 mini',
    printable_area: ['0x0', '180x0', '180x180', '0x180'],
    nozzle_diameter: ['0.4'],
    physical_extruder_map: ['0'],
    extruder_variant_list: ['Direct Drive Standard'],
    default_nozzle_volume_type: ['Standard'],
    extruder_max_nozzle_count: ['1']
  }
  const next = retargetProjectSettingsToMachine(h2dProject, a1Machine, {
    printerSettingsId: 'Bambu Lab A1 mini 0.4 nozzle',
    printerModel: 'Bambu Lab A1 mini'
  })
  assert.deepEqual(next.filament_nozzle_map, ['0', '0'], 'no filament may reference the gone nozzle')
})

test('a retarget that keeps both nozzles preserves each filament’s own assignment', () => {
  // A coherent H2D project (dual topology + H2D identity) retargeted onto H2D.
  const h2dProject = {
    printer_settings_id: 'Bambu Lab H2D 0.4 nozzle',
    printer_model: 'Bambu Lab H2D',
    printable_area: ['0x0', '325x0', '325x320', '0x320'],
    nozzle_diameter: ['0.4', '0.4'],
    physical_extruder_map: ['1', '0'],
    extruder_variant_list: ['Direct Drive High Flow', 'Direct Drive High Flow'],
    filament_type: ['PETG', 'PLA'],
    filament_settings_id: ['A', 'B'],
    nozzle_temperature: ['255', '220'],
    filament_nozzle_map: ['1', '0']
  }
  const next = retargetProjectSettingsToMachine(h2dProject, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.deepEqual(next.filament_nozzle_map, ['1', '0'], 'valid per-slot choices survive the switch')
})

// ---- The whole operation in one call --------------------------------------
// `applyMachineRetargetToProjectSettings` is what the API's save and the public editor's
// browser-side save both run, so its ORDER is the contract: machine (rebuilds the topology maps
// everything later indexes by), then process, then the filament rebind. Doing the process step
// first would have the machine overwrite re-clobber it.

test('applyMachineRetargetToProjectSettings composes machine, process, and rebind in that order', () => {
  const next = applyMachineRetargetToProjectSettings(
    { ...a1Project, filament_colour: ['#000000', '#FFFFFF'], pre_start_fan_time: ['0', '0'], layer_height: ['0.28'] },
    {
      machineConfig: h2dMachine,
      printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
      printerModel: 'Bambu Lab H2D',
      processConfig: { name: '0.20mm Standard @BBL H2D', layer_height: ['0.2'] },
      processSettingOverrides: { layer_height: '0.16' },
      filamentRebinds: [
        { config: { pre_start_fan_time: ['2'] }, settingsId: 'Bambu PLA Basic @BBL H2D' },
        { config: { pre_start_fan_time: ['2'] }, settingsId: 'Bambu PLA Basic @BBL H2D' }
      ]
    }
  )
  assert.equal(next.printer_model, 'Bambu Lab H2D')
  assert.equal(next.print_settings_id, '0.20mm Standard @BBL H2D')
  assert.deepEqual(next.layer_height, '0.16', 'the session override outranks the resolved process preset')
  assert.deepEqual(next.filament_settings_id, ['Bambu PLA Basic @BBL H2D', 'Bambu PLA Basic @BBL H2D'])
  assert.deepEqual(next.pre_start_fan_time, ['2', '2'], 'the old machine’s fossil rebinds to the new stock')
})

test('applyMachineRetargetToProjectSettings with only a machine leaves process and filaments alone', () => {
  // Both are best-effort: an unresolvable process (a project-embedded preset has no file) must not
  // block the machine retarget, which is the part that makes the project openable on the new printer.
  const next = applyMachineRetargetToProjectSettings(
    { ...a1Project, filament_colour: ['#000000', '#FFFFFF'], layer_height: ['0.28'] },
    { machineConfig: h2dMachine, printerSettingsId: 'Bambu Lab H2D 0.4 nozzle', printerModel: 'Bambu Lab H2D' }
  )
  assert.equal(next.printer_model, 'Bambu Lab H2D')
  assert.deepEqual(next.layer_height, ['0.28'])
  assert.deepEqual(next.filament_settings_id, ['Bambu PLA Basic @BBL A1M', 'Bambu PLA Basic @BBL A1M'])
})

test('stripSliceInfoPrinterModelId drops the previous slice’s printer, and nothing else', () => {
  const xml = [
    '<config>',
    '  <metadata key="printer_model_id" value="BL-P001"/>',
    '  <metadata key="index" value="1"/>',
    '</config>'
  ].join('\n')
  const stripped = stripSliceInfoPrinterModelId(xml)
  assert.doesNotMatch(stripped, /printer_model_id/)
  assert.match(stripped, /key="index" value="1"/)
  // A project that never carried one is untouched rather than reformatted.
  assert.equal(stripSliceInfoPrinterModelId('<config><plate/></config>'), '<config><plate/></config>')
})

/**
 * A machine PRESET and a PROJECT spell the same value differently, so the wholesale copy has to
 * translate. Both cases measured against BambuStudio's own save of a real H2D project, which writes
 * `best_object_pos: "0.3,0.5"` and `enable_long_retraction_when_cut: "2"` where its machine preset
 * holds `"0.3x0.5"` and `["2"]`. Copying either verbatim left the project holding a value
 * BambuStudio never wrote.
 */
test('a point from the machine preset is rewritten in the project\'s serialization', () => {
  const next = retargetProjectSettingsToMachine(
    { best_object_pos: '0.3,0.5' } as never,
    { best_object_pos: '0.3x0.5' } as never,
    { printerSettingsId: 'Bambu Lab H2D 0.4 nozzle', printerModel: 'Bambu Lab H2D' }
  )
  assert.equal(next.best_object_pos, '0.3,0.5')
})

test('a one-element preset vector does not widen a scalar the project holds bare', () => {
  const next = retargetProjectSettingsToMachine(
    { enable_long_retraction_when_cut: '2' } as never,
    { enable_long_retraction_when_cut: ['2'] } as never,
    { printerSettingsId: 'Bambu Lab H2D 0.4 nozzle', printerModel: 'Bambu Lab H2D' }
  )
  assert.equal(next.enable_long_retraction_when_cut, '2')
})

/**
 * `extruder_nozzle_stats` is `VolumeType#count` per extruder, where the count is how many filaments
 * that extruder feeds: the BAKE owns it (it changes with every nozzle assignment). It is NOT
 * `extruder_max_nozzle_count`, which is a different quantity: a real H2D project carries
 * `["Standard#2","Standard#1"]` beside `extruder_max_nozzle_count: ["1","1"]`, so recomputing it
 * here flattened the project's own correct value to `["Standard#1","Standard#1"]` on every save.
 */
test('extruder_nozzle_stats survives a retarget that cannot derive it', () => {
  const next = retargetProjectSettingsToMachine(
    { extruder_nozzle_stats: ['Standard#2', 'Standard#1'] } as never,
    { extruder_max_nozzle_count: ['1', '1'], nozzle_volume_type: ['Standard', 'Standard'] } as never,
    { printerSettingsId: 'Bambu Lab H2D 0.4 nozzle', printerModel: 'Bambu Lab H2D' }
  )
  assert.deepEqual(next.extruder_nozzle_stats, ['Standard#2', 'Standard#1'])
})

/**
 * A resolved machine profile carries LEGACY keys BambuStudio has since renamed or dropped, and the
 * retarget used to copy every key it found. That wrote four keys into every retargeted project that
 * neither the source file nor a BambuStudio save of the same project contains: measured on a real
 * repaired project. One of them, `deretract_speed_extruder_change`, arrived as a 5-entry array on a
 * 2-extruder machine: a per-extruder vector at the wrong length is the shape that makes BambuStudio
 * read out of bounds mid-slice.
 */
test('legacy machine keys BambuStudio does not carry never reach the project', () => {
  const withLegacy = {
    ...h2dMachine,
    z_lift_type: 'NormalLift',
    extruder_height_gap: '5',
    extruder_clearance_radius: '49',
    deretract_speed_extruder_change: ['15', '15', '15', '15', '15']
  }
  const out = retargetProjectSettingsToMachine(a1Project, withLegacy, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })

  for (const key of ['z_lift_type', 'extruder_height_gap', 'extruder_clearance_radius', 'deretract_speed_extruder_change']) {
    assert.equal(out[key], undefined, `${key} is not a BambuStudio printer option and must not be authored`)
  }
  // ...while the real machine keys still land. `nozzle_diameter` in particular reaches the allow-list
  // only through the EXTRUDER vector of `Preset::printer_options()`, so a list built from the literal
  // `s_Preset_printer_options` alone would silently drop the target machine's nozzle.
  assert.deepEqual(out.nozzle_diameter, ['0.4', '0.4'])
  assert.deepEqual(out.physical_extruder_map, ['1', '0'])
  assert.deepEqual(out.printable_area, ['0x0', '325x0', '325x320', '0x320'])
})

/**
 * `filament_volume_map` is indexed by FILAMENT, exactly like `filament_nozzle_map`. It was written
 * from the machine's `default_nozzle_volume_type`, which is indexed by EXTRUDER, so a 3-filament
 * project on a 2-extruder machine got a 2-entry map, and BambuStudio reads the third filament's
 * entry past the end. Same defect `filament_nozzle_map` already carried a fix for.
 */
test('filament_volume_map is one entry per filament, valued by that filament\'s nozzle', () => {
  const threeOnDual = {
    ...a1Project,
    filament_type: ['PLA', 'PLA', 'PETG'],
    filament_settings_id: ['a', 'b', 'c'],
    filament_colour: ['#1', '#2', '#3'],
    // Slots 1+3 print on nozzle 0, slot 2 on nozzle 1.
    filament_nozzle_map: ['0', '1', '0']
  }
  const machine = { ...h2dMachine, default_nozzle_volume_type: ['Standard', 'High Flow'] }
  const out = retargetProjectSettingsToMachine(threeOnDual, machine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })

  const volumeMap = out.filament_volume_map as string[]
  assert.equal(volumeMap.length, 3, 'one entry per filament, not per extruder')
  // `physical_extruder_map` is ['1','0'], so nozzle 0 is extruder INDEX 1 ("High Flow" = 1) and
  // nozzle 1 is extruder index 0 ("Standard" = 0). Reading the volume types positionally by nozzle
  // id would invert this, which is why the lookup goes through the map.
  assert.deepEqual(volumeMap, ['1', '0', '1'])
})

/**
 * `print_extruder_variant` and `print_extruder_id` are a PAIR. The engine treats a broken one as no
 * topology at all: `ensure_variant_and_get_len` erases BOTH when either is missing
 * (`Preset.cpp:225-228`) and falls back to the default length, so a dual-extruder project comes back
 * behaving single-extruder; and `BambuStudio.cpp:3085-3090` abandons its entire remap when the two
 * lengths disagree. Neither failure says anything to the user.
 */
test('a process variant retarget writes the id alongside the variant', () => {
  const project = {
    ...a1Project,
    print_extruder_variant: ['Direct Drive Standard'],
    print_extruder_id: ['1'],
    // A variant-scoped process key, so the column remap has something to move.
    outer_wall_speed: ['200']
  }
  const out = retargetProjectSettingsToMachine(project, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  const variants = out.print_extruder_variant as string[] | undefined
  const ids = out.print_extruder_id as string[] | undefined
  assert.ok(variants && variants.length > 1, 'the process columns were not widened for the H2D')
  assert.ok(ids, 'the variant list was written with no matching id list, which the engine erases')
  assert.equal(ids.length, variants.length, 'the pair disagrees on length, which abandons the remap')
})

test('an unknown machine topology leaves the pair alone rather than half-writing it', () => {
  // Precondition: NOTHING declares `extruder_variant_list`, so `printer_extruder_id` is never
  // rebuilt and there are no ids to pair a new variant list with. Without the guard this wrote
  // `print_extruder_variant: ["A","B"]` beside `print_extruder_id: ["1"]` -- a pair whose lengths
  // disagree, which makes the engine abandon its whole remap (`BambuStudio.cpp:3085-3090`) while our
  // process columns have already been widened to match the variant list.
  //
  // Every machine profile Bambu bundles does declare `extruder_variant_list`, so this is robustness
  // rather than a live user-facing bug; it is cheap because the answer is simply to do nothing.
  const project = {
    printer_settings_id: 'Bambu Lab A1 mini 0.4 nozzle',
    printer_model: 'Bambu Lab A1 mini',
    nozzle_diameter: ['0.4'],
    physical_extruder_map: ['0'],
    filament_type: ['PLA'],
    filament_settings_id: ['Bambu PLA Basic @BBL A1M'],
    print_extruder_variant: ['Direct Drive Standard'],
    print_extruder_id: ['1'],
    outer_wall_speed: ['200']
  }
  const machineWithoutVariantList = {
    name: 'Mystery 0.4 nozzle',
    type: 'machine',
    printer_model: 'Mystery',
    nozzle_diameter: ['0.4', '0.4'],
    printer_extruder_variant: ['A', 'B']
  }
  const out = retargetProjectSettingsToMachine(project, machineWithoutVariantList, {
    printerSettingsId: 'Mystery 0.4 nozzle',
    printerModel: 'Mystery'
  })
  const variants = out.print_extruder_variant as string[] | undefined
  const ids = out.print_extruder_id as string[] | undefined
  assert.deepEqual(variants, ['Direct Drive Standard'], 'a variant list was written with no ids to match it')
  assert.deepEqual(ids, ['1'])
  assert.equal(variants?.length, ids?.length, 'the pair disagrees on length')
})

// ---- project-local machine overrides ---------------------------------------------------------

test('machine overrides win over the resolved preset, because they are the same keys', () => {
  const base = { ...a1Project, filament_colour: ['#fff', '#000'] }
  const retargeted = retargetProjectSettingsToMachine(base, h2dMachine, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  // Applied AFTER the machine step: the preset has just written its own printable_area, and the
  // project's modified printer must sit on top of it rather than under it.
  const overridden = applyMachineSettingOverrides(retargeted, { printable_area: ['0x0', '300x0', '300x300', '0x300'] })
  assert.deepEqual(overridden.printable_area, ['0x0', '300x0', '300x300', '0x300'])
  assert.equal(overridden.printer_settings_id, 'Bambu Lab H2D 0.4 nozzle', 'the preset identity is untouched')
})

test('an override that changes extruder count re-derives the flush sizing (exit 139 / exit 156)', () => {
  // Two filaments on a two-extruder machine: matrix is filaments^2 * extruders = 8 entries.
  const twoExtruder = {
    ...a1Project,
    filament_colour: ['#fff', '#000'],
    nozzle_diameter: ['0.4', '0.4'],
    flush_volumes_matrix: ['0', '280', '280', '0', '0', '280', '280', '0'],
    flush_multiplier: ['1', '1']
  }
  // The user edits the printer down to a single extruder. Left alone, the matrix would keep two
  // blocks and flush_multiplier two entries, which is the shape the engine indexes out of bounds.
  const collapsed = applyMachineSettingOverrides(twoExtruder, { nozzle_diameter: ['0.4'] })
  assert.deepEqual(collapsed.nozzle_diameter, ['0.4'])
  assert.equal((collapsed.flush_volumes_matrix as string[]).length, 4, 'filaments^2 * 1 extruder')
  assert.equal((collapsed.flush_multiplier as string[]).length, 1, 'one entry per extruder')

  // And the widening direction, which is the one that segfaulted in the field.
  const widened = applyMachineSettingOverrides(
    { ...twoExtruder, nozzle_diameter: ['0.4'], flush_volumes_matrix: ['0', '280', '280', '0'], flush_multiplier: ['1'] },
    { nozzle_diameter: ['0.4', '0.4'] }
  )
  assert.equal((widened.flush_volumes_matrix as string[]).length, 8, 'a second extruder needs a second block')
  assert.equal((widened.flush_multiplier as string[]).length, 2)
})

test('machine overrides drop engine-hostile values and no-op when empty', () => {
  const base = { ...a1Project, filament_colour: ['#fff'] }
  assert.equal(applyMachineSettingOverrides(base, {}), base, 'empty is identity, not a rewrite')
  // An empty numeric makes the engine silently abandon every key after it, so it is dropped here
  // exactly as the process path drops it.
  const guarded = applyMachineSettingOverrides(base, { machine_max_acceleration_x: '' })
  assert.equal(guarded.machine_max_acceleration_x, undefined)
})

test('machine overrides are recorded at the slot the ENGINE reads, and never truncate the record', () => {
  // BambuStudio resizes `different_settings_to_system` and `inherits_group` to filament_count + 2
  // INDEPENDENTLY and reads the printer slot at filament_count + 1 (BambuStudio.cpp:3200-3215,
  // PresetBundle.cpp:3885). Deriving the slot from `inherits_group.length - 1` instead filed machine
  // keys into a FILAMENT slot and truncated the record, destroying the other slots' entries -- and a
  // filament slot's record is what a machine switch uses to keep the user's own values.
  const project = {
    ...a1Project,
    filament_colour: ['#fff', '#000'],
    filament_settings_id: ['A', 'B'],
    filament_type: ['PLA', 'PLA'],
    // Deliberately SHORT, which is what the Repair stage routinely leaves behind: it fixes
    // inherits_group and leaves this record alone.
    inherits_group: ['0.20mm Standard', 'Bambu PLA Basic'],
    different_settings_to_system: ['wall_loops', 'nozzle_temperature', 'filament_flow_ratio', 'printable_height']
  }

  const applied = applyMachineSettingOverrides(project, { support_air_filtration: '1' })
  const record = applied.different_settings_to_system as string[]
  assert.deepEqual(
    record.slice(0, 3),
    ['wall_loops', 'nozzle_temperature', 'filament_flow_ratio'],
    'every other slot survives untouched: truncating them destroys the records a machine switch reads'
  )
  assert.deepEqual(
    record[3]!.split(';').sort(),
    ['printable_height', 'support_air_filtration'],
    'slot 3 = filamentCount + 1, and the already-recorded printable_height is KEPT: no preset was '
      + 'passed, so its value cannot be restored and un-recording it would leave the file lying'
  )
  assert.equal(record.length, 4)
})

test('resetting an override un-records it AND puts the preset value back', () => {
  // The map is a COMPLETE diff, so a key missing from it was reset. Merging into the record could
  // not express that, and leaving the value behind kept the engine slicing with an override the UI
  // no longer showed.
  const project = {
    ...a1Project,
    filament_colour: ['#fff'],
    filament_settings_id: ['A'],
    filament_type: ['PLA'],
    printable_height: '300',
    support_air_filtration: '1',
    different_settings_to_system: ['', '', 'printable_height;support_air_filtration']
  }
  const preset = { printable_height: '250', support_air_filtration: '0' }

  const applied = applyMachineSettingOverrides(project, { printable_height: '300' }, preset)
  assert.deepEqual(applied.different_settings_to_system, ['', '', 'printable_height'], 'the reset key stops being recorded')
  assert.equal(applied.support_air_filtration, '0', 'and its value returns to the preset')
  assert.equal(applied.printable_height, '300', 'the kept override is untouched')
})

test('clearing every override is a real edit, not a no-op', () => {
  const project = {
    ...a1Project,
    filament_colour: ['#fff'],
    filament_settings_id: ['A'],
    filament_type: ['PLA'],
    support_air_filtration: '1',
    different_settings_to_system: ['', '', 'support_air_filtration']
  }
  const applied = applyMachineSettingOverrides(project, {}, { support_air_filtration: '0' })
  assert.notEqual(applied, project, 'an empty map on a project that RECORDS overrides must still rewrite')
  assert.deepEqual(applied.different_settings_to_system, ['', '', ''])
  assert.equal(applied.support_air_filtration, '0')
})

test('a project recording nothing and overriding nothing is left exactly alone', () => {
  const project = { ...a1Project, filament_colour: ['#fff'], filament_settings_id: ['A'], filament_type: ['PLA'] }
  assert.equal(applyMachineSettingOverrides(project, {}), project)
})

test('projectProcessSystemName reads the parent slot, falling back to the leaf like the engine does', () => {
  // `BambuStudio.cpp:2012-2017`: slot 0 when filled, else `print_settings_id`, because an empty slot
  // means the process IS a system preset.
  assert.equal(projectProcessSystemName({
    print_settings_id: '0.20mm Speed - Tablet Mount',
    inherits_group: ['0.20mm Strength @BBL P1P', '', '']
  }), '0.20mm Strength @BBL P1P')
  assert.equal(projectProcessSystemName({
    print_settings_id: '0.20mm Standard @BBL X2D',
    inherits_group: ['', '', '']
  }), '0.20mm Standard @BBL X2D')
  assert.equal(projectProcessSystemName({}), null)
})

test('the retarget switches process when the project\'s own parent refuses the target machine', async () => {
  // Prod, 7 Sep 2026: a P1P project retargeted onto an X2D kept a process whose parent lists only
  // the P1P, and the engine refused every slice of it (exit 239, CLI_PROCESS_NOT_COMPATIBLE). The
  // retarget had re-declared `print_compatible_printers` for the X2D, which is the one field that
  // decision does not read.
  const asked: string[] = []
  // `name` is not decoration on these fixtures: `applyProcessProfileToProjectSettings` writes
  // `print_settings_id` and blanks `inherits_group[0]` only when the resolved preset carries one,
  // and blanking that slot is what actually fixes exit 239. A catalogue without it would let this
  // test pass while the retarget left the project naming the OLD printer's process.
  const catalogue: Record<string, ProfileRecord> = {
    '0.20mm Strength @BBL P1P': { name: '0.20mm Strength @BBL P1P', compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] },
    '0.20mm Standard @BBL X2D': { name: '0.20mm Standard @BBL X2D', compatible_printers: ['Bambu Lab X2D 0.4 nozzle'], layer_height: '0.2' }
  }
  const project = { print_settings_id: '0.20mm Speed - Tablet Mount', inherits_group: ['0.20mm Strength @BBL P1P', '', ''] }

  const fallback = await fallbackFor({
    projectSettings: project,
    machineConfig: { default_print_profile: '0.20mm Standard @BBL X2D' },
    printerSettingsId: 'Bambu Lab X2D 0.4 nozzle',
    resolveSystemProcess: async (name) => { asked.push(name); return catalogue[name] ?? null }
  })

  assert.deepEqual(asked, ['0.20mm Strength @BBL P1P', '0.20mm Standard @BBL X2D'],
    'the machine default is only looked up once the project\'s own parent has refused')
  assert.equal(fallback?.name, '0.20mm Standard @BBL X2D')

  // Through the applier, because the plan field alone proves nothing about the file that results.
  const out = applyProcessProfileToProjectSettings(project, fallback!)
  assert.equal(out.print_settings_id, '0.20mm Standard @BBL X2D')
  assert.deepEqual(out.inherits_group, ['', '', ''], 'the stale parent is gone, which is the fix')
  assert.equal(out.layer_height, '0.2')
})

test('a replacement carrying no name is refused, since it cannot clear the stale parent', async () => {
  // The hop this whole fallback exists for is `applyProcessProfileToProjectSettings` blanking
  // `inherits_group[0]`, and that is gated on the preset's `name`. A nameless config would copy
  // values over the project while leaving it pointing at the OLD printer's process, i.e. exit 239
  // with the settings changed underneath the user: strictly worse than doing nothing.
  const fallback = await fallbackFor({
    projectSettings: { inherits_group: ['0.20mm Strength @BBL P1P', '', ''] },
    machineConfig: { default_print_profile: '0.20mm Standard @BBL X2D' },
    printerSettingsId: 'Bambu Lab X2D 0.4 nozzle',
    resolveSystemProcess: async (name) => name === '0.20mm Strength @BBL P1P'
      ? { name, compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] }
      : { compatible_printers: ['Bambu Lab X2D 0.4 nozzle'] }
  })
  assert.equal(fallback, null)
})

test('a parent that accepts the target, or one nobody can resolve, changes nothing', async () => {
  // The two ways this must stay out of the way. A fitting parent is not a mismatch, and an unknown
  // one is not evidence of one -- a project can name a preset from the user's own BambuStudio.
  const accepted = await fallbackFor({
    projectSettings: { inherits_group: ['0.20mm Strength @BBL P1P', '', ''] },
    machineConfig: { default_print_profile: '0.20mm Standard @BBL P1P' },
    printerSettingsId: 'Bambu Lab P1P 0.4 nozzle',
    resolveSystemProcess: async (name) => ({ name, compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] })
  })
  assert.equal(accepted, null)

  const unknown = await fallbackFor({
    projectSettings: { inherits_group: ['a preset this catalogue never shipped', '', ''] },
    machineConfig: { default_print_profile: '0.20mm Standard @BBL X2D' },
    printerSettingsId: 'Bambu Lab X2D 0.4 nozzle',
    resolveSystemProcess: async () => null
  })
  assert.equal(unknown, null)
})

test('a replacement that does not itself fit is refused, rather than authored because it was offered', async () => {
  // The machine's `default_print_profile` is the seed, not an override of the same rule it enforces:
  // a stale or wrong default must leave the project's process alone, which is the pre-existing
  // behaviour and therefore never worse than before.
  const fallback = await fallbackFor({
    projectSettings: { inherits_group: ['0.20mm Strength @BBL P1P', '', ''] },
    machineConfig: { default_print_profile: 'Something For Another Printer' },
    printerSettingsId: 'Bambu Lab X2D 0.4 nozzle',
    resolveSystemProcess: async (name) => name === '0.20mm Strength @BBL P1P'
      ? { name, compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] }
      : { name, compatible_printers: ['Bambu Lab H2D 0.4 nozzle'] }
  })
  assert.equal(fallback, null)
})

// A dual-nozzle Manual map named an extruder a single-nozzle target lacks; the browser slice
// cleared it, the save and the slicer's legacy path kept it.
test('a retarget to a single-nozzle machine clears a dual-nozzle Manual filament map', () => {
  const next = retargetProjectSettingsToMachine({
    printer_settings_id: 'Bambu Lab H2D 0.4 nozzle',
    nozzle_diameter: ['0.4', '0.4'],
    physical_extruder_map: ['1', '0'],
    filament_type: ['PLA'],
    filament_colour: ['#FFFFFF'],
    filament_map_mode: 'Manual',
    filament_map: ['2']
  }, { printer_model: 'Bambu Lab P1P', nozzle_diameter: ['0.4'], physical_extruder_map: ['0'] }, {
    printerSettingsId: 'Bambu Lab P1P 0.4 nozzle',
    printerModel: 'Bambu Lab P1P'
  })
  assert.equal(next.filament_map_mode, undefined)
  assert.equal(next.filament_map, undefined)
})

// Bambu Studio replaces the whole printer preset on a switch, so an option only the old machine
// defined does not survive: an H2D's "by_highest_temp" bed formula and master extruder 2 stayed on
// a P1P.
test('an option only the old machine defined reverts to its default on a retarget', () => {
  const next = retargetProjectSettingsToMachine({
    printer_settings_id: 'Bambu Lab H2D 0.4 nozzle',
    nozzle_diameter: ['0.4', '0.4'],
    filament_type: ['PLA'],
    filament_colour: ['#FFFFFF'],
    bed_temperature_formula: 'by_highest_temp',
    master_extruder_id: '2',
    printable_height: '325'
  }, { printer_model: 'Bambu Lab P1P', nozzle_diameter: ['0.4'], printable_height: '250' }, {
    printerSettingsId: 'Bambu Lab P1P 0.4 nozzle',
    printerModel: 'Bambu Lab P1P'
  })
  assert.equal(next.bed_temperature_formula, 'by_first_filament')
  assert.equal(next.master_extruder_id, '1')
  assert.equal(next.printable_height, '250', 'an option the new machine defines comes from it')
})

test('retargeting onto the project\'s own printer never resets an option its preset omits', () => {
  const next = retargetProjectSettingsToMachine({
    printer_settings_id: 'Bambu Lab H2D 0.4 nozzle',
    nozzle_diameter: ['0.4', '0.4'],
    filament_type: ['PLA'],
    filament_colour: ['#FFFFFF'],
    bed_temperature_formula: 'by_highest_temp',
    printing_by_object_gcode: 'G1 Z10 ; mine'
  }, { printer_model: 'Bambu Lab H2D', nozzle_diameter: ['0.4', '0.4'] }, {
    printerSettingsId: 'Bambu Lab H2D 0.4 nozzle',
    printerModel: 'Bambu Lab H2D'
  })
  assert.equal(next.bed_temperature_formula, 'by_highest_temp')
  assert.equal(next.printing_by_object_gcode, 'G1 Z10 ; mine')
})

test('compatible_printers containment: empty, own name, custom parent, never a system parent', () => {
  const stock = ['Bambu Lab P1P 0.4 nozzle']
  // Empty declaration accepts everything.
  assert.equal(declaredPrintersAcceptMachine([], 'Anything'), true)
  // A custom machine inheriting the stock printer accepts a process declaring the stock printer.
  assert.equal(declaredPrintersAcceptMachine(stock, 'Mike P1P', 'Bambu Lab P1P 0.4 nozzle'), true)
  // A system machine (no parent passed) is not accepted through any parent.
  assert.equal(declaredPrintersAcceptMachine(stock, 'Bambu Lab P1S 0.4 nozzle', null), false)
  // Declaring neither the name nor the parent is rejected.
  assert.equal(declaredPrintersAcceptMachine(stock, 'Mike A1', 'Bambu Lab A1 0.4 nozzle'), false)
  // The slicing CLI never tests a custom preset's own name, so naming only it is refused here too.
  assert.equal(declaredPrintersAcceptMachine(['Mike P1P'], 'Mike P1P', 'Bambu Lab P1P 0.4 nozzle'), false)
  // A custom machine with no recorded parent falls back to its own name.
  assert.equal(declaredPrintersAcceptMachine(['Mike P1P'], 'Mike P1P', null), true)
  assert.equal(processPresetFitsMachine({ compatible_printers: stock }, 'Mike P1P', 'Bambu Lab P1P 0.4 nozzle'), true)
  assert.equal(processPresetFitsMachine({ compatible_printers: stock }, 'Mike P1P'), false)
})

test('a custom machine whose parent still accepts the process keeps it; a system machine reselects', async () => {
  const catalogue: Record<string, ProfileRecord> = {
    '0.20mm Strength @BBL P1P': { name: '0.20mm Strength @BBL P1P', compatible_printers: ['Bambu Lab P1P 0.4 nozzle'] }
  }
  const run = (printerPresetInherits: string | null) => fallbackFor({
    projectSettings: { print_settings_id: 'x', printer_model: 'Bambu Lab A1', inherits_group: ['0.20mm Strength @BBL P1P', '', ''] },
    machineConfig: { printer_model: 'Bambu Lab P1P', default_print_profile: 'missing' },
    printerSettingsId: 'Mine P1P',
    printerPresetInherits,
    resolveSystemProcess: async (name) => catalogue[name] ?? null
  })
  assert.equal(await run('Bambu Lab P1P 0.4 nozzle'), null, 'parent accepted: nothing to switch away from')
  assert.equal(await run(null), null, 'refused and no replacement resolves: kept, never guessed')
})

test('readMachineInheritsSlot reads the custom parent, and is null when the slot is blank or not writable', () => {
  assert.equal(readMachineInheritsSlot({ filament_colour: ['#fff'], inherits_group: ['', '', 'Bambu Lab P1P 0.4 nozzle'] }), 'Bambu Lab P1P 0.4 nozzle')
  assert.equal(readMachineInheritsSlot({ filament_colour: ['#fff'], inherits_group: ['', '', ''] }), null)
  assert.equal(readMachineInheritsSlot({}), null)
  assert.equal(readMachineInheritsSlot({ filament_colour: ['#fff'], inherits_group: [] }), null)
  assert.equal(readMachineInheritsSlot({ inherits_group: ['', '', 'Bambu Lab P1P 0.4 nozzle'] }), null, 'no filament count: cannot be located')
})

test('compatible_printers containment never consults a grandparent', () => {
  // Studio checks the DIRECT parent only (Preset.cpp: "FIXME only check the parent now").
  assert.equal(declaredPrintersAcceptMachine(['Bambu Lab P1P 0.4 nozzle'], 'Mine', 'My other custom printer'), false)
})

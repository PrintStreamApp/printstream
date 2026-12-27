import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildMachinePresetConfig,
  diffMachineConfig,
  isMachineSettingVisible,
  machineColumnValue,
  machineColumnsForPage,
  machineExtruderCount,
  machineSettingsCatalog,
  machineSupportsSilentMode,
  machineVariantRow,
  setMachineColumnValue
} from './machine-settings.js'
import { applyRectangularMachineBuildVolume } from './machine-build-volume.js'
import { clearPortableMachineBedAsset, setPortableMachineBedAsset } from './machine-bed-assets.js'
import type { ProcessConfig } from './process-settings.js'
import { renderText } from './messages/catalogs.js'
import type { MachineSettingColumn } from './machine-settings.js'

/** Columns with their labels rendered in English, as the user reads them. */
function inEnglish(columns: readonly MachineSettingColumn[]): Array<{ index: number; label?: string }> {
  return columns.map((column) => (column.label ? { index: column.index, label: renderText('en-US', column.label) } : { index: column.index }))
}

/** A two-extruder printer, as an H2D preset resolves. */
function dualExtruderConfig(extra: ProcessConfig = {}): ProcessConfig {
  return {
    nozzle_diameter: ['0.4', '0.4'],
    retraction_length: ['0.8', '1.2'],
    extruder_offset: ['0x0', '20x0'],
    ...extra
  }
}

test('catalog pages exist and every line key resolves to an option', () => {
  assert.ok(machineSettingsCatalog.pages.length >= 5)
  for (const page of machineSettingsCatalog.pages) {
    for (const group of page.groups) {
      for (const line of group.lines) {
        for (const key of line.keys) {
          assert.ok(machineSettingsCatalog.options[key], `${key} on ${page.id} has no option`)
        }
      }
    }
  }
})

test('extruder count comes from nozzle_diameter, defaulting to one', () => {
  assert.equal(machineExtruderCount(dualExtruderConfig()), 2)
  assert.equal(machineExtruderCount({ nozzle_diameter: ['0.4'] }), 1)
  // A preset that stored it as a scalar, or not at all, is still a printer with one extruder.
  assert.equal(machineExtruderCount({ nozzle_diameter: '0.4' }), 1)
  assert.equal(machineExtruderCount({}), 1)
})

test('the extruder page gives one labelled column per extruder', () => {
  const columns = machineColumnsForPage('retraction_length', 'extruder', dualExtruderConfig())
  assert.deepEqual(inEnglish(columns), [
    { index: 0, label: 'Extruder 1' },
    { index: 1, label: 'Extruder 2' }
  ])
})

test('a single-extruder printer gets one unlabelled column', () => {
  // BambuStudio names the page "Extruder" with no number when there is only one, so the control
  // needs no name of its own either: the line label already says what it is.
  const columns = machineColumnsForPage('retraction_length', 'extruder', { nozzle_diameter: ['0.4'] })
  assert.deepEqual(columns, [{ index: 0 }])
})

test('motion limits are Normal/Silent columns, and Silent only when the machine has it', () => {
  const quiet = { ...dualExtruderConfig(), silent_mode: '1' }
  assert.equal(machineSupportsSilentMode(quiet), true)
  assert.deepEqual(inEnglish(machineColumnsForPage('machine_max_speed_x', 'motion-ability', quiet)), [
    { index: 0, label: 'Normal' },
    { index: 1, label: 'Silent' }
  ])
  // Two extruders must NOT turn the motion limits into two extruder columns: those elements are
  // print modes, not toolheads (`TabPrinter::build_kinematics_page`).
  assert.deepEqual(machineColumnsForPage('machine_max_speed_x', 'motion-ability', dualExtruderConfig()), [{ index: 0 }])
})

test('a vector option outside those pages stays a single column', () => {
  // `thumbnail_size` is a vector, but its Basic information line is an `append_single_option_line`
  // with no extruder index, so BambuStudio shows the first element alone.
  assert.ok(machineSettingsCatalog.options.thumbnail_size?.vector)
  assert.deepEqual(machineColumnsForPage('thumbnail_size', 'basic-information', dualExtruderConfig()), [{ index: 0 }])
})

test('a non-vector option is a single column even on the extruder page', () => {
  assert.deepEqual(machineColumnsForPage('printable_height', 'extruder', dualExtruderConfig()), [{ index: 0 }])
})

test('a column reads its own element, falling back to the first', () => {
  assert.equal(machineColumnValue(['0.8', '1.2'], 1), '1.2')
  assert.equal(machineColumnValue('0.8', 0), '0.8')
  // A vector shorter than the extruder count is normal, BambuStudio resizes lazily, and must read
  // as the first extruder's value, not as blank.
  assert.equal(machineColumnValue(['0.8'], 1), '0.8')
  assert.equal(machineColumnValue(undefined, 0), '')
})

test('editing one extruder leaves the others alone', () => {
  // The regression this whole column model exists for: collapsing a vector to element 0 (what the
  // process dialog's scalar accessor does) would write extruder 2's edit into extruder 1.
  const edited = setMachineColumnValue(['0.8', '1.2'], 1, '2.4')
  assert.deepEqual(edited, ['0.8', '2.4'])
  const first = setMachineColumnValue(['0.8', '1.2'], 0, '0.2')
  assert.deepEqual(first, ['0.2', '1.2'])
})

test('editing a later extruder widens a short vector by repeating the first value', () => {
  // Padding with blanks instead would leave extruder 1 with no retraction length at all.
  assert.deepEqual(setMachineColumnValue(['0.8'], 1, '1.2'), ['0.8', '1.2'])
  assert.deepEqual(setMachineColumnValue('0.8', 1, '1.2'), ['0.8', '1.2'])
  assert.deepEqual(setMachineColumnValue(undefined, 1, '1.2'), ['', '1.2'])
})

test('editing column 0 of a scalar keeps it scalar', () => {
  // A preset that never stored a vector here must not grow one just because it was edited.
  assert.equal(setMachineColumnValue('0.4', 0, '0.6'), '0.6')
})

test('diffMachineConfig compares through the catalog option', () => {
  const base: ProcessConfig = { printable_height: '250' }
  assert.deepEqual(diffMachineConfig(base, { printable_height: '250' }), {})
  assert.deepEqual(diffMachineConfig(base, { printable_height: '240' }), { printable_height: '240' })
})

test('saving a printer preset preserves the keys the editor cannot show', () => {
  // The bed shape, printable area and model identity are edited in BambuStudio through bespoke
  // widgets this dialog does not have, so they are absent from the catalog. A save assembled from
  // the editable keys alone would drop them and rebuild the preset around a different bed.
  const resolved: ProcessConfig = {
    printable_area: ['0x0', '256x0', '256x256', '0x256'],
    bed_exclude_area: ['0x0', '18x0', '18x28', '0x28'],
    printer_model: 'Bambu Lab X1 Carbon',
    printer_variant: '0.4',
    printable_height: '250',
    nozzle_diameter: ['0.4']
  }
  const baseline: ProcessConfig = { ...resolved }
  const saved = buildMachinePresetConfig({
    resolved,
    baseline,
    edited: { ...baseline, printable_height: '240' },
    name: 'X1C tall bed'
  })

  assert.deepEqual(saved.printable_area, ['0x0', '256x0', '256x256', '0x256'])
  assert.deepEqual(saved.bed_exclude_area, ['0x0', '18x0', '18x28', '0x28'])
  assert.equal(saved.printer_model, 'Bambu Lab X1 Carbon')
  assert.equal(saved.printer_variant, '0.4')
  assert.equal(saved.printable_height, '240')
  assert.equal(saved.name, 'X1C tall bed')
  assert.equal(saved.type, 'machine')
})

test('a preset copied from a built-in inherits from the selected preset rather than its parent', () => {
  const saved = buildMachinePresetConfig({
    resolved: {
      inherits: 'Bambu Lab P1P 0.4 nozzle',
      machine_unload_filament_time: '28'
    },
    baseline: { machine_unload_filament_time: '28' },
    edited: { machine_unload_filament_time: '28' },
    name: 'Bambu Lab P1S 0.4 nozzle (custom)',
    inheritFrom: 'Bambu Lab P1S 0.4 nozzle'
  })

  assert.equal(saved.inherits, 'Bambu Lab P1S 0.4 nozzle')
})

test('saving a printer preset carries an edited rectangular build volume', () => {
  const resolved: ProcessConfig = {
    printable_area: ['0x0', '256x0', '256x256', '0x256'],
    printable_height: '256',
    bed_custom_model: '/existing/plate.stl',
    bed_custom_texture: '/existing/plate.svg',
    printer_model: 'Bambu Lab A1'
  }
  const edited = applyRectangularMachineBuildVolume(resolved, {
    width: 300,
    depth: 280,
    originX: 150,
    originY: 140,
    height: 320
  })
  const saved = buildMachinePresetConfig({
    resolved,
    baseline: { ...resolved },
    edited,
    name: 'A1 expanded volume'
  })

  assert.deepEqual(saved.printable_area, ['-150x-140', '150x-140', '150x140', '-150x140'])
  assert.equal(saved.printable_height, '320')
  assert.equal(saved.bed_custom_model, '/existing/plate.stl')
  assert.equal(saved.bed_custom_texture, '/existing/plate.svg')
})

test('saving a printer preset carries portable bed assets and explicit removals', () => {
  const resolved: ProcessConfig = { bed_custom_model: '/old/bed.stl', printer_model: 'Custom' }
  const embedded = setPortableMachineBedAsset(resolved, 'model', {
    name: 'portable.stl',
    bytes: Uint8Array.from([1, 2, 3])
  })
  const saved = buildMachinePresetConfig({ resolved, baseline: { ...resolved }, edited: embedded, name: 'Portable' })
  assert.equal(saved.bed_custom_model, 'portable.stl')
  assert.equal(typeof saved.printstream_bed_model_content, 'string')

  const removed = buildMachinePresetConfig({
    resolved: saved,
    baseline: { ...saved },
    edited: clearPortableMachineBedAsset(saved, 'model'),
    name: 'Portable'
  })
  assert.equal(removed.bed_custom_model, undefined)
  assert.equal(removed.printstream_bed_model_content, undefined)
})

test('a saved printer preset carries a per-extruder edit as a full vector', () => {
  const resolved = dualExtruderConfig({ printer_model: 'Bambu Lab H2D' })
  const saved = buildMachinePresetConfig({
    resolved,
    baseline: { ...resolved },
    edited: { ...resolved, retraction_length: setMachineColumnValue(resolved.retraction_length, 1, '2.4') },
    name: 'H2D tuned'
  })
  assert.deepEqual(saved.retraction_length, ['0.8', '2.4'])
  assert.deepEqual(saved.extruder_offset, ['0x0', '20x0'])
})

// Real X2D 0.4 values (BambuStudio 2.8.3.66). Retraction is stored per nozzle-type row, so element 1
// is the left nozzle's High Flow row: the "Extruder 2" column showed 0.8 where the Bowden nozzle
// really retracts 2, and an edit there changed the wrong nozzle.
const X2D_MACHINE = {
  nozzle_diameter: ['0.4', '0.4'],
  printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive E3D High Flow', 'Bowden Standard', 'Bowden High Flow', 'Bowden E3D High Flow'],
  printer_extruder_id: ['1', '1', '1', '2', '2', '2'],
  extruder_type: ['Direct Drive', 'Bowden'],
  default_nozzle_volume_type: ['Standard', 'Standard'],
  retraction_length: ['0.8', '0.8', '0.8', '2', '2', '2'],
  machine_max_speed_x: ['1000', '900', '1000', '900', '1000', '900', '1000', '900', '1000', '900', '1000', '900'],
  silent_mode: '1'
}

test('per-nozzle-type machine settings show and edit the row for each extruder, as Bambu Studio does', () => {
  const columns = machineColumnsForPage('retraction_length', 'extruder', X2D_MACHINE)
  assert.deepEqual(columns.map((column) => column.index), [0, 3])
  assert.equal(machineColumnValue(X2D_MACHINE.retraction_length, columns[1]!.index), '2', 'the Bowden nozzle')
  assert.deepEqual(setMachineColumnValue(X2D_MACHINE.retraction_length, columns[1]!.index, '2.5'), ['0.8', '0.8', '0.8', '2.5', '2', '2'])
  // An extruder-indexed option on the same page keeps the plain extruder index.
  assert.deepEqual(machineColumnsForPage('nozzle_diameter', 'extruder', X2D_MACHINE).map((column) => column.index), [0, 1])
})

test('an installed High Flow nozzle selects its own row, and motion limits read that row Normal then Silent', () => {
  const highFlow = { ...X2D_MACHINE, nozzle_volume_type: ['High Flow', 'Standard'] }
  assert.deepEqual(machineColumnsForPage('retraction_length', 'extruder', highFlow).map((column) => column.index), [1, 3])
  assert.deepEqual(machineColumnsForPage('machine_max_speed_x', 'motion-ability', highFlow).map((column) => column.index), [2, 3])
  assert.equal(machineVariantRow({ nozzle_diameter: ['0.4'] }, 0), null, 'no layout: callers keep the plain index')
})

test('a printer that times each AMS shows those times in place of the single pair', () => {
  const plain: ProcessConfig = { machine_load_filament_time: '28' }
  const a2l: ProcessConfig = { ...plain, ams_filament_load_time_ams: '23' }
  const shown = (config: ProcessConfig) =>
    ['machine_load_filament_time', 'ams_filament_unload_time_ams_lite', 'default_ams_type'].map((key) => isMachineSettingVisible(key, config))
  assert.deepEqual(shown(plain), [true, false, false])
  assert.deepEqual(shown(a2l), [false, true, true])
  assert.equal(machineSettingsCatalog.options.ams_filament_load_time_n3f_s?.label, 'AMS 2 Pro/AMS HT load time')
})

test('the clumping detection G-code is offered only on printers that probe for it', () => {
  const offered = (model: string) => isMachineSettingVisible('wrapping_detection_gcode', { printer_model: model })
  assert.deepEqual(['H2D Pro', 'P2S', 'H2C'].map((model) => offered(`Bambu Lab ${model}`)), [true, true, true])
  assert.deepEqual(['A2L', 'H3C', 'P1S', 'X2D'].map((model) => offered(`Bambu Lab ${model}`)), [false, false, false, false])
})

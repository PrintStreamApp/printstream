import assert from 'node:assert/strict'
import test from 'node:test'
import { keptProcessChanges } from './kept-process-changes.js'
import { applyMachineRetargetToProjectSettings, type MachineRetargetPlan } from './machine-retarget.js'

/** A P1S project whose wall count was changed from its preset. */
const project = {
  printer_model: 'Bambu Lab P1S', printer_settings_id: 'Bambu Lab P1S 0.4 nozzle', print_settings_id: '0.20mm Standard @BBL X1C',
  filament_type: ['PLA'], filament_settings_id: ['My PLA'], filament_colour: ['#FFFFFF'],
  different_settings_to_system: ['wall_loops;print_settings_id', '', ''],
  wall_loops: '6', layer_height: '0.2', prime_tower_width: '35'
}
const plan: MachineRetargetPlan = {
  machineConfig: { name: 'Bambu Lab A1 0.4 nozzle', printer_model: 'Bambu Lab A1', nozzle_diameter: ['0.4'] },
  printerSettingsId: 'Bambu Lab A1 0.4 nozzle',
  printerModel: 'Bambu Lab A1',
  processConfig: { name: '0.20mm Standard @BBL A1', wall_loops: '2', layer_height: '0.24', prime_tower_width: '60' }
}

test('changed settings move onto a process we had to replace, and the rest follows the new printer', () => {
  const next = applyMachineRetargetToProjectSettings(project, { ...plan, replacedProcess: { wall_loops: '2' } })
  assert.deepEqual([next.wall_loops, next.layer_height], ['6', '0.24'])
  assert.equal(next.prime_tower_width, '35', 'the models are arranged around a tower of this size')
  assert.equal(next.print_settings_id, '0.20mm Standard @BBL A1')
})

test('a process the user picked is written as it is, and this session\'s changes win over earlier ones', () => {
  assert.equal(applyMachineRetargetToProjectSettings(project, plan).wall_loops, '2')
  const edited = applyMachineRetargetToProjectSettings(project, { ...plan, replacedProcess: { wall_loops: '2' }, processSettingOverrides: { wall_loops: '3' } })
  assert.equal(edited.wall_loops, '3')
})

test('fields that only name presets are never carried', () => {
  assert.deepEqual(keptProcessChanges({}, project, null), { wall_loops: '6', prime_tower_width: '35' })
  assert.deepEqual(keptProcessChanges({}, {}, null), {})
})

const twoNozzles = { print_extruder_variant: ['Standard', 'High Flow', 'Standard', 'High Flow'], print_extruder_id: ['1', '1', '2', '2'] }
const speeds = (values: string[]) => ({ top_surface_speed: values })

test('only the nozzle whose value was changed keeps it; the others follow the new printer', () => {
  const edited = { ...twoNozzles, ...speeds(['150', '250', '200', '250']), different_settings_to_system: ['top_surface_speed'] }
  const old = { ...twoNozzles, ...speeds(['200', '250', '200', '250']) }
  const written = { ...twoNozzles, ...speeds(['180', '300', '180', '300']) }
  assert.deepEqual(keptProcessChanges(written, edited, old).top_surface_speed, ['150', '300', '180', '300'])
  assert.deepEqual(keptProcessChanges(written, edited, null).top_surface_speed, ['150', '250', '200', '250'], 'nothing to compare with')
})

test('moving to one nozzle takes the main extruder, and to two nozzles fills both', () => {
  const one = { print_extruder_variant: ['Standard', 'High Flow'], print_extruder_id: ['1', '1'] }
  const dual = { ...twoNozzles, ...speeds(['150', '250', '170', '250']), different_settings_to_system: ['top_surface_speed'] }
  const oldDual = { ...twoNozzles, ...speeds(['200', '250', '200', '250']) }
  const toOne = { ...one, ...speeds(['180', '300']) }
  assert.deepEqual(keptProcessChanges(toOne, { ...dual, master_extruder_id: '2' }, oldDual).top_surface_speed, ['170', '300'])

  const single = { ...one, ...speeds(['150', '250']), different_settings_to_system: ['top_surface_speed'] }
  const toDual = { ...twoNozzles, ...speeds(['180', '300', '180', '300']) }
  assert.deepEqual(keptProcessChanges(toDual, single, { ...one, ...speeds(['200', '250']) }).top_surface_speed, ['150', '300', '150', '300'])
})

test('a project from before nozzle types only changes the standard nozzle', () => {
  const layout = { print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'], print_extruder_id: ['1', '1'] }
  const old = { ...layout, outer_wall_speed: ['200', '350'] }
  const written = { ...layout, outer_wall_speed: ['200', '500'] }
  for (const stored of ['150', ['150']]) {
    const project = { outer_wall_speed: stored, different_settings_to_system: ['outer_wall_speed'] }
    assert.deepEqual(keptProcessChanges(written, project, old).outer_wall_speed, ['150', '500'])
  }
})

test('an old preset with fewer columns is compared by nozzle type, not by position', () => {
  const four = { print_extruder_variant: ['Std', 'HF', 'Std', 'HF'], print_extruder_id: ['1', '1', '2', '2'] }
  const six = { print_extruder_variant: ['Std', 'HF', 'TPU', 'Std', 'HF', 'TPU'], print_extruder_id: ['1', '1', '1', '2', '2', '2'] }
  const one = { print_extruder_variant: ['Std', 'HF'], print_extruder_id: ['1', '1'] }
  const project = { ...six, outer_wall_speed: ['150', '500', '50', '200', '500', '50'], different_settings_to_system: ['outer_wall_speed'] }
  const old = { ...four, outer_wall_speed: ['200', '500', '200', '500'] }
  assert.deepEqual(keptProcessChanges({ ...one, outer_wall_speed: ['200', '350'] }, project, old).outer_wall_speed, ['150', '350'])
})

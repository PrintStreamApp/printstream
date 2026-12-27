import assert from 'node:assert/strict'
import test from 'node:test'
import { addChangeWork, changeWorkSeconds, createGcodeChangeTracker, gcodeChangeTimes, noChangeWork } from './gcodeFilamentChanges'

/** The work of a run of changes, each `[filament, nozzle, extruder]`. */
function workOf(changes: ReadonlyArray<[number, number, number]>, hotendsActAsExtruders = false) {
  const tracker = createGcodeChangeTracker()
  const total = noChangeWork()
  for (const [filament, nozzle, extruder] of changes) addChangeWork(total, tracker.change(filament, nozzle, extruder, hotendsActAsExtruders))
  return total
}

test('a printer with one nozzle unloads and loads at every change after the first load', () => {
  assert.deepEqual(workOf([[0, 0, 0], [1, 0, 0], [0, 0, 0]]), { loads: 3, unloads: 2, switches: 0 })
})

test('a printer with two nozzles loads each filament once and then only switches', () => {
  assert.deepEqual(workOf([[0, 1, 1], [1, 0, 0], [0, 1, 1], [1, 0, 0]]), { loads: 2, unloads: 0, switches: 3 })
})

test('a rack printer keeps its hotends loaded, and each pick is a switch', () => {
  // The slicer's own record for a real H3C print: one unload, and a load for each filament.
  assert.deepEqual(workOf([[0, 1, 0], [1, 0, 0], [0, 1, 0], [1, 0, 0]], true), { loads: 2, unloads: 1, switches: 3 })
})

test('an extruder with several nozzles that are not a rack loads again when it changes nozzle', () => {
  assert.deepEqual(workOf([[0, 1, 1], [1, 2, 1], [0, 1, 1]]), { loads: 3, unloads: 2, switches: 0 })
})

test('work turns into seconds with the header\'s times', () => {
  assert.equal(changeWorkSeconds({ loads: 2, unloads: 1, switches: 3 }, { load: 15, unload: 28, switchExtruder: 4 }), 70)
})

test('a profile that names an AMS type is timed by that type, any other by the printer', () => {
  // The A2L's own header, whose profile ships with type 2.
  const a2l = {
    machine_load_filament_time: 11, machine_unload_filament_time: 12, machine_switch_extruder_time: 0,
    ams_filament_load_time_ams: 23, ams_filament_unload_time_ams: 21,
    ams_filament_load_time_ams_lite: 10, ams_filament_unload_time_ams_lite: 9
  }
  assert.deepEqual(gcodeChangeTimes({ ...a2l, default_ams_type: 1 }), { load: 23, unload: 21, switchExtruder: 0 })
  assert.deepEqual(gcodeChangeTimes({ ...a2l, default_ams_type: 2 }), { load: 10, unload: 9, switchExtruder: 0 })
  assert.deepEqual(gcodeChangeTimes({ ...a2l, default_ams_type: -1 }), { load: 11, unload: 12, switchExtruder: 0 })
  assert.deepEqual(gcodeChangeTimes({ ...a2l, default_ams_type: 0 }), { load: 0, unload: 0, switchExtruder: 0 })
  assert.deepEqual(gcodeChangeTimes({}), { load: 0, unload: 0, switchExtruder: 0 })
})

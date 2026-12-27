import assert from 'node:assert/strict'
import test from 'node:test'
import { GCODE_NO_NOZZLE, gcodeNozzleCount, gcodeNozzleExtruder, gcodeNozzleLayout, gcodeNozzlePlace, resolveGcodeMoveNozzle } from './gcodeNozzles'

// Header values copied from files sliced with the 2.9.2.65 engine.
const h3c = gcodeNozzleLayout({
  extruder_max_nozzle_count: [9], extruder_nozzle_count: [9],
  extruder_nozzle_slot: [0, 1, 2, 3, 4, 5, 6, 7, 8], filament_nozzle_map: [1, 0]
})
const h2c = gcodeNozzleLayout({
  extruder_max_nozzle_count: [1, 6], extruder_nozzle_count: [1, 6],
  extruder_nozzle_slot: [0, 1, 2, 3, 4, 5, 6], filament_nozzle_map: [1, 0]
})
const h2d = gcodeNozzleLayout({ extruder_nozzle_count: [1, 1], extruder_nozzle_slot: [0, 1], filament_nozzle_map: [1, 0] })
const single = gcodeNozzleLayout({ extruder_max_nozzle_count: [1] })

test('a nozzle named by the G-code wins only while it is one of the printer\'s', () => {
  assert.equal(resolveGcodeMoveNozzle(h3c, 5, 0), 5)
  assert.equal(resolveGcodeMoveNozzle(h3c, 12, 0), 1)
  assert.equal(resolveGcodeMoveNozzle(h3c, -1, 1), 0)
})

test('without a named nozzle or a mapped filament the nozzle is unknown', () => {
  assert.equal(resolveGcodeMoveNozzle(h3c, -1, null), GCODE_NO_NOZZLE)
  assert.equal(resolveGcodeMoveNozzle(h3c, -1, 7), GCODE_NO_NOZZLE)
  assert.equal(resolveGcodeMoveNozzle(single, -1, 0), GCODE_NO_NOZZLE)
})

test('the counts fall back to the most a printer can hold, and the numbers to their order', () => {
  const layout = gcodeNozzleLayout({ extruder_max_nozzle_count: [1, 6] })
  assert.equal(gcodeNozzleCount(layout), 7)
  assert.deepEqual(layout.nozzleNumbers, [0, 1, 2, 3, 4, 5, 6])
})

test('one extruder names a nozzle by its position', () => {
  assert.deepEqual(gcodeNozzlePlace(h3c, 0), { extruderId: null, position: 1 })
  assert.deepEqual(gcodeNozzlePlace(h3c, 8), { extruderId: null, position: 9 })
})

test('two extruders name the side, left first, and the position only where a side holds several', () => {
  assert.deepEqual(gcodeNozzlePlace(h2d, 0), { extruderId: 1, position: null })
  assert.deepEqual(gcodeNozzlePlace(h2d, 1), { extruderId: 0, position: null })
  assert.deepEqual(gcodeNozzlePlace(h2c, 0), { extruderId: 1, position: null })
  assert.deepEqual(gcodeNozzlePlace(h2c, 3), { extruderId: 0, position: 3 })
})

test('a printer with one nozzle, or a nozzle it does not have, gets no name', () => {
  assert.equal(gcodeNozzlePlace(single, 0), null)
  assert.equal(gcodeNozzlePlace(h3c, GCODE_NO_NOZZLE), null)
})

test('a nozzle is found on its extruder in the slicer\'s order, and an unlisted one on none', () => {
  assert.deepEqual([0, 1, 6].map((nozzle) => gcodeNozzleExtruder(h2c, nozzle)), [0, 1, 1])
  assert.equal(gcodeNozzleExtruder(h3c, 8), 0)
  assert.equal(gcodeNozzleExtruder(single, GCODE_NO_NOZZLE), null)
})

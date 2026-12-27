/**
 * Several lines on a surface: each on its own contour, and BambuStudio's rule for a line whose
 * plane misses the object.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seatTextLines } from './textSurfaceLines'
import type { GlyphFrame } from './textSurfaceProjection'

/**
 * A cone frustum about the Z axis as a triangle soup: radius `bottom` at z = 0, `top` at `height`.
 * Its radius changes with height, so two lines at different heights cannot share one contour.
 */
function frustumSoup(bottom: number, top: number, height: number, sides = 96): Float32Array {
  const soup: number[] = []
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2
    const b = ((i + 1) / sides) * Math.PI * 2
    const low = (angle: number): number[] => [bottom * Math.cos(angle), bottom * Math.sin(angle), 0]
    const high = (angle: number): number[] => [top * Math.cos(angle), top * Math.sin(angle), height]
    soup.push(...low(a), ...low(b), ...high(b), ...low(a), ...high(b), ...high(a))
  }
  return new Float32Array(soup)
}

const UP = { x: 0, y: 0, z: 1 }
const OUT = { x: 1, y: 0, z: 0 }
const radiusOf = (frame: GlyphFrame): number => Math.hypot(frame.position.x, frame.position.y)
const angleOf = (frame: GlyphFrame): number => Math.atan2(frame.position.y, frame.position.x)

test('each line is seated on the contour at its own height', () => {
  // Radius 30 at the bottom narrowing to 10 at z = 40: radius = 30 - z / 2.
  const hostSoup = frustumSoup(30, 10, 40)
  const lines = [{ offset: 6, advances: [4, 4, 4] }, { offset: -6, advances: [4, 4, 4] }]
  const seated = seatTextLines({
    hostSoup, seat: { x: 20, y: 0, z: 20 }, up: UP, outward: OUT, lines, align: 'center'
  })
  assert.ok(seated)
  assert.equal(seated.length, 2)

  const [upper, lower] = seated as GlyphFrame[][]
  for (const frame of upper!) {
    assert.ok(Math.abs(frame.position.z - 26) < 1e-6)
    assert.ok(Math.abs(radiusOf(frame) - 17) < 0.05, 'the upper line is not on the narrower contour')
  }
  for (const frame of lower!) {
    assert.ok(Math.abs(frame.position.z - 14) < 1e-6)
    assert.ok(Math.abs(radiusOf(frame) - 23) < 0.05, 'the lower line is not on the wider contour')
  }
  // Both read left to right (counter-clockwise seen from above, for text facing +X) and are
  // centred on the anchor's side of the cone.
  for (const line of [upper!, lower!]) {
    assert.ok(angleOf(line[0]!) < angleOf(line[1]!) && angleOf(line[1]!) < angleOf(line[2]!))
    assert.ok(Math.abs(angleOf(line[1]!)) < 0.01, 'the middle glyph is not at the anchor')
    for (const frame of line) assert.ok(frame.normal.x > 0.8, 'a normal does not point out of the cone')
  }
})

test('alignment slides each line along its own contour', () => {
  const hostSoup = frustumSoup(20, 20, 40)
  const seat = { x: 20, y: 0, z: 20 }
  const lines = [{ offset: 0, advances: [2, 2, 2, 2] }]
  const arcOf = (align: 'left' | 'center' | 'right'): number[] => {
    const seated = seatTextLines({ hostSoup, seat, up: UP, outward: OUT, lines, align })
    return (seated![0] as GlyphFrame[]).map((frame) => angleOf(frame) * 20)
  }
  // Glyphs sit at the middle of their advances: 1, 3, 5, 7 mm from the line's start.
  arcOf('left').forEach((arc, index) => assert.ok(Math.abs(arc - (1 + 2 * index)) < 0.02, `left ${arc}`))
  arcOf('right').forEach((arc, index) => assert.ok(Math.abs(arc - (-7 + 2 * index)) < 0.02, `right ${arc}`))
  arcOf('center').forEach((arc, index) => assert.ok(Math.abs(arc - (-3 + 2 * index)) < 0.02, `centre ${arc}`))
})

test('a line whose plane misses the object borrows the nearest hit line, lifted to its own height', () => {
  // The cone ends at z = 40. Lines at 34, 44 and 54: the last two are above it.
  const hostSoup = frustumSoup(30, 10, 40)
  const lines = [
    { offset: 0, advances: [3, 3] },
    { offset: 10, advances: [3, 3] },
    { offset: 20, advances: [3, 3] }
  ]
  const seated = seatTextLines({
    hostSoup, seat: { x: 13, y: 0, z: 34 }, up: UP, outward: OUT, lines, align: 'center'
  })
  assert.ok(seated)
  const [hit, firstMiss, secondMiss] = seated as GlyphFrame[][]
  const hitRadius = radiusOf(hit![0]!)
  assert.ok(Math.abs(hitRadius - 13) < 0.05)
  for (const [line, height] of [[firstMiss!, 44], [secondMiss!, 54]] as const) {
    for (const [index, frame] of line.entries()) {
      // Its own height, so the lines do not overlap, on the SHAPE of the line that hit...
      assert.ok(Math.abs(frame.position.z - height) < 1e-6, 'a borrowed line was not lifted')
      assert.ok(Math.abs(radiusOf(frame) - hitRadius) < 1e-6, 'a borrowed line changed shape')
      // ...and with that line's normals, not ones re-read from wherever the lifted curve hangs.
      assert.deepEqual(frame.normal, hit![index]!.normal)
    }
  }
})

test('the nearer hit line is borrowed, and the line above wins a tie', () => {
  // Lines at 50 (miss), 30 (hit), 10 (hit), -10 (miss), around a cone from z = 0 to 40.
  const hostSoup = frustumSoup(30, 10, 40)
  const offsets = [30, 10, -10, -30]
  const seated = seatTextLines({
    hostSoup, seat: { x: 20, y: 0, z: 20 }, up: UP, outward: OUT,
    lines: offsets.map((offset) => ({ offset, advances: [2] })), align: 'center'
  })
  assert.ok(seated)
  const radii = (seated as GlyphFrame[][]).map((line) => radiusOf(line[0]!))
  assert.ok(Math.abs(radii[1]! - 15) < 0.05 && Math.abs(radii[2]! - 25) < 0.05)
  assert.ok(Math.abs(radii[0]! - radii[1]!) < 1e-6, 'the top line did not borrow from the line below it')
  assert.ok(Math.abs(radii[3]! - radii[2]!) < 1e-6, 'the bottom line did not borrow from the line above it')

  // One hit line between two misses is equally near both; a miss between two hits takes the upper.
  const tie = seatTextLines({
    hostSoup, seat: { x: 20, y: 0, z: 20 }, up: UP, outward: OUT,
    lines: [10, 100, -10].map((offset) => ({ offset, advances: [2] })), align: 'center'
  })
  const tieRadii = (tie as GlyphFrame[][]).map((line) => radiusOf(line[0]!))
  assert.ok(Math.abs(tieRadii[1]! - tieRadii[0]!) < 1e-6, 'a tie did not go to the line above')
})

test('with no line on the object the anchor contour carries them all, and without one nothing seats', () => {
  const hostSoup = frustumSoup(20, 20, 40)
  // The anchor is on the cylinder at z = 39; both lines sit above its top.
  const lines = [{ offset: 12, advances: [2, 2] }, { offset: 6, advances: [2, 2] }]
  const seated = seatTextLines({
    hostSoup, seat: { x: 20, y: 0, z: 39 }, up: UP, outward: OUT, lines, align: 'center'
  })
  assert.ok(seated)
  assert.ok(Math.abs((seated[0] as GlyphFrame[])[0]!.position.z - 51) < 1e-6)
  assert.ok(Math.abs((seated[1] as GlyphFrame[])[0]!.position.z - 45) < 1e-6)
  assert.ok(Math.abs(radiusOf((seated[0] as GlyphFrame[])[0]!) - 20) < 0.05)

  const nowhere = seatTextLines({
    hostSoup, seat: { x: 20, y: 0, z: 80 }, up: UP, outward: OUT, lines, align: 'center'
  })
  assert.equal(nowhere, null)
})

test('a line longer than its contour seats nothing, and an empty line takes no frames', () => {
  const hostSoup = frustumSoup(2, 2, 40)
  const tooLong = seatTextLines({
    hostSoup, seat: { x: 2, y: 0, z: 20 }, up: UP, outward: OUT,
    lines: [{ offset: 0, advances: [5, 5, 5] }], align: 'center'
  })
  assert.equal(tooLong, null, 'a line wrapped over itself')

  const withBlank = seatTextLines({
    hostSoup: frustumSoup(20, 20, 40), seat: { x: 20, y: 0, z: 20 }, up: UP, outward: OUT,
    lines: [{ offset: 5, advances: [2] }, { offset: 0, advances: [] }, { offset: -5, advances: [2] }],
    align: 'center'
  })
  assert.ok(withBlank)
  assert.deepEqual(withBlank.map((line) => line.length), [1, 0, 1])
})

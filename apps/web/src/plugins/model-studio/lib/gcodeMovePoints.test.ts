import assert from 'node:assert/strict'
import test from 'node:test'
import { packSegmentEnds, readSegmentEnd } from './gcodeMovePoints'

/** A segment from the origin to the given end point. */
function segmentsEndingAt(ends: Array<[number, number, number]>): Float32Array {
  return new Float32Array(ends.flatMap((end) => [0, 0, 0, ...end]))
}

test('an end point reads back to within the two decimals a position is shown with', () => {
  const ends: Array<[number, number, number]> = [[12.345, 180.004, 0.2], [-3.21, 0, 0.28], [349.999, 319.5, 325]]
  const packed = packSegmentEnds(segmentsEndingAt(ends))
  const point = { x: 0, y: 0, z: 0 }
  ends.forEach((end, segment) => {
    readSegmentEnd(packed, segment, point)
    assert.ok(Math.abs(point.x - end[0]) <= 0.0031, `x of segment ${segment}`)
    assert.ok(Math.abs(point.y - end[1]) <= 0.0031, `y of segment ${segment}`)
    assert.ok(Math.abs(point.z - end[2]) <= 0.0031, `z of segment ${segment}`)
  })
})

test('an axis wider than the fine steps reach still covers its whole span', () => {
  const packed = packSegmentEnds(segmentsEndingAt([[0, 0, 0], [1000, 0, 0]]))
  const point = { x: 0, y: 0, z: 0 }
  readSegmentEnd(packed, 1, point)
  assert.ok(Math.abs(point.x - 1000) < 0.01)
})

test('six bytes a segment, and nothing for an empty list', () => {
  assert.equal(packSegmentEnds(segmentsEndingAt([[1, 2, 3], [4, 5, 6]])).steps.byteLength, 12)
  assert.equal(packSegmentEnds(new Float32Array(0)).steps.length, 0)
})

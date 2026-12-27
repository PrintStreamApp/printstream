import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { brimEarCorners, firstLayerOutline, largestDetectionRadius, type OutlinePoint } from './brimEarPlacement'

function box(width: number, depth: number, x = 0, y = 0): Float32Array {
  const geometry = new THREE.BoxGeometry(width, depth, 10).translate(x, y, 5).toNonIndexed()
  return Float32Array.from(geometry.getAttribute('position').array)
}

const spots = (points: readonly OutlinePoint[]) => points.map(({ x, y }) => `${Math.round(x)},${Math.round(y)}`).sort()

test('a box gets an ear on each of its four corners', () => {
  assert.deepEqual(spots(brimEarCorners(firstLayerOutline([box(20, 10)]), 125, 1)), ['-10,-5', '-10,5', '10,-5', '10,5'])
})

test('an ear sits on the corner itself, not on the point a wall\'s diagonal leaves beside it', () => {
  // At 0.1 mm up a 10 mm wall, the diagonal of its two triangles crosses close to the corner.
  const corners = brimEarCorners(firstLayerOutline([box(30, 30)]), 125, 1)
  assert.equal(corners.length, 4)
  for (const { x, y } of corners) {
    assert.ok(Math.abs(Math.abs(x) - 15) < 0.01 && Math.abs(Math.abs(y) - 15) < 0.01, `${x}, ${y}`)
  }
})

test('parts that touch or overlap are one outline, with no ear where they meet', () => {
  const touching = firstLayerOutline([box(20, 10, -10), box(20, 10, 10)])
  assert.equal(touching.length, 1)
  assert.deepEqual(spots(brimEarCorners(touching, 125, 1)), ['-20,-5', '-20,5', '20,-5', '20,5'])

  const cross = firstLayerOutline([box(40, 10), box(10, 40)])
  assert.equal(brimEarCorners(cross, 125, 1).length, 8, 'the four inner corners point inwards')
})

test('a negative part takes its area out of the outline', () => {
  const notched = firstLayerOutline([box(20, 20)], [box(10, 10, 10, 10)])
  // The corner that was cut away is replaced by the two the notch leaves behind.
  assert.deepEqual(spots(brimEarCorners(notched, 125, 1)), ['-10,-10', '-10,10', '10,-10', '10,5', '5,10'])
})

test('a hole has no corner that points out of the shape', () => {
  const frame = firstLayerOutline([box(40, 40)], [box(10, 10)])
  assert.equal(frame.length, 2)
  assert.equal(brimEarCorners(frame, 125, 1).length, 4)
})

test('a round outline gets none, and the largest angle decides what is sharp', () => {
  const round = new THREE.CylinderGeometry(20, 20, 10, 64).rotateX(Math.PI / 2).translate(0, 0, 5).toNonIndexed()
  assert.equal(brimEarCorners(firstLayerOutline([Float32Array.from(round.getAttribute('position').array)]), 125, 0).length, 0)
  assert.equal(brimEarCorners(firstLayerOutline([box(20, 10)]), 80, 1).length, 0, 'a right angle is not sharper than 80 degrees')
})

test('a model that does not reach the bed has no outline', () => {
  const raised = box(20, 10).map((value, index) => index % 3 === 2 ? value + 5 : value)
  assert.deepEqual(firstLayerOutline([raised]), [])
  assert.equal(largestDetectionRadius([]), 100)
})

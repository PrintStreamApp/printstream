/**
 * Pins the multi-selection rigid-body semantics (BambuStudio Selection::rotate /
 * scale_and_translate parity): offsets orbit the pivot and orientations/scales compose. Where the
 * pivot is for each tool is `selectionPivot.test.ts`.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import {
  isUnchangedDelta,
  minEnclosingSphereCenter,
  selectionDeltaFromProxy,
  selectionDeltaMatrix,
  type SelectionDelta,
  type SelectionProxyPose
} from './multiSelectionTransform'

const IDENTITY_DELTA = (): SelectionDelta => ({
  translation: new THREE.Vector3(),
  rotation: new THREE.Quaternion(),
  scale: new THREE.Vector3(1, 1, 1)
})

function assertVectorNear(actual: THREE.Vector3, expected: [number, number, number], tolerance = 1e-6) {
  for (const [axis, value] of (['x', 'y', 'z'] as const).map((key, index) => [actual[key], expected[index]] as const)) {
    assert.ok(Math.abs(axis - (value ?? 0)) < tolerance, `expected ${JSON.stringify(expected)}, got (${actual.x}, ${actual.y}, ${actual.z})`)
  }
}

/** Where the change takes a point of the bed. */
function moved(mode: 'translate' | 'rotate' | 'scale', delta: Partial<SelectionDelta>, pivot: [number, number, number], point: [number, number, number]) {
  return new THREE.Vector3(...point).applyMatrix4(selectionDeltaMatrix(mode, { ...IDENTITY_DELTA(), ...delta }, new THREE.Vector3(...pivot)))
}

test('translate applies the same world displacement to every member', () => {
  assertVectorNear(moved('translate', { translation: new THREE.Vector3(5, -2, 0) }, [100, 100, 0], [10, 10, 3]), [15, 8, 3])
})

test('rotate turns the bed about the pivot, about any axis (no Z-only special case)', () => {
  const quarterTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)
  assertVectorNear(moved('rotate', { rotation: quarterTurn }, [0, 0, 0], [10, 0, 2]), [0, 10, 2])
  assertVectorNear(moved('rotate', { rotation: quarterTurn }, [10, 0, 0], [10, 0, 2]), [10, 0, 2])
  const halfTurnX = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)
  assertVectorNear(moved('rotate', { rotation: halfTurnX }, [0, 0, 0], [0, 5, 0]), [0, -5, 0])
})

test('scale stretches the bed from the pivot, per axis', () => {
  // Offset (5,4,0) scales to (10,4,0), so (10,4,0) goes to (15,4,0).
  assertVectorNear(moved('scale', { scale: new THREE.Vector3(2, 1, 1) }, [5, 0, 0], [10, 4, 0]), [15, 4, 0])
})

test('a delta counts as unchanged only while nothing moved', () => {
  assert.equal(isUnchangedDelta(IDENTITY_DELTA()), true)
  assert.equal(isUnchangedDelta({ ...IDENTITY_DELTA(), translation: new THREE.Vector3(0, 0, 0.01) }), false)
  assert.equal(isUnchangedDelta({ ...IDENTITY_DELTA(), scale: new THREE.Vector3(1, 1.01, 1) }), false)
  assert.equal(isUnchangedDelta({
    ...IDENTITY_DELTA(), rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.001)
  }), false)
})

test('selectionDeltaFromProxy reads the drag delta relative to the proxy start pose', () => {
  const start: SelectionProxyPose = {
    position: new THREE.Vector3(50, 50, 10),
    quaternion: new THREE.Quaternion(),
    scale: new THREE.Vector3(1, 1, 1)
  }
  const current: SelectionProxyPose = {
    position: new THREE.Vector3(53, 50, 10),
    quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4),
    scale: new THREE.Vector3(2, 2, 2)
  }
  const delta = selectionDeltaFromProxy(current, start)
  assertVectorNear(delta.translation, [3, 0, 0])
  assertVectorNear(delta.scale, [2, 2, 2])
  const euler = new THREE.Euler().setFromQuaternion(delta.rotation)
  assert.ok(Math.abs(euler.z - Math.PI / 4) < 1e-6)
})

test('min sphere of two points is their midpoint', () => {
  const center = minEnclosingSphereCenter([new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0)])
  assertVectorNear(center as THREE.Vector3, [5, 0, 0])
})

test('min sphere of an obtuse triangle is the longest side midpoint, not the circumcentre', () => {
  const center = minEnclosingSphereCenter([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(10, 0, 0),
    new THREE.Vector3(5, 0.5, 0)
  ])
  assertVectorNear(center as THREE.Vector3, [5, 0, 0])
})

test('min sphere of cube corners is the cube centre', () => {
  const corners: THREE.Vector3[] = []
  for (const x of [0, 10]) for (const y of [0, 10]) for (const z of [0, 10]) corners.push(new THREE.Vector3(x, y, z))
  assertVectorNear(minEnclosingSphereCenter(corners) as THREE.Vector3, [5, 5, 5], 1e-4)
})

test('min sphere of coplanar square corners is the square centre', () => {
  const center = minEnclosingSphereCenter([
    new THREE.Vector3(0, 0, 5), new THREE.Vector3(10, 0, 5),
    new THREE.Vector3(10, 10, 5), new THREE.Vector3(0, 10, 5)
  ])
  assertVectorNear(center as THREE.Vector3, [5, 5, 5], 1e-4)
})

test('min sphere of two separated cubes spans the far corner pair', () => {
  const corners: THREE.Vector3[] = []
  for (const base of [0, 10]) {
    for (const x of [base, base + 1]) for (const y of [base, base + 1]) for (const z of [base, base + 1]) {
      corners.push(new THREE.Vector3(x, y, z))
    }
  }
  assertVectorNear(minEnclosingSphereCenter(corners) as THREE.Vector3, [5.5, 5.5, 5.5], 1e-4)
})

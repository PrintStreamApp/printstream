import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { turnObjects } from './editorObjectPose'
import { seatSelectionPivot, selectionPivot } from './selectionPivot'

/** A box from one corner to the other, placed as the editor places a model. */
function box(min: [number, number, number], max: [number, number, number]): THREE.Group {
  const size = new THREE.Vector3(...max).sub(new THREE.Vector3(...min))
  const centre = new THREE.Vector3(...max).add(new THREE.Vector3(...min)).divideScalar(2)
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)
  rotor.add(new THREE.Mesh(new THREE.BoxGeometry(...size.toArray()).translate(...centre.toArray())))
  return group
}

const assertNear = (actual: THREE.Vector3 | null, expected: [number, number, number], within = 1e-4) =>
  assert.ok(actual && actual.distanceTo(new THREE.Vector3(...expected)) < within, `got ${actual?.toArray().join(', ')}`)

test('Move and Scale stand at the middle of the box, Rotate at the middle of the sphere', () => {
  // The antenna lies inside the cube's own sphere, so it pulls the box but not the sphere.
  const groups = [box([0, 0, 0], [100, 100, 100]), box([45, 100, 45], [55, 115, 55])]
  assertNear(selectionPivot(groups, 'translate'), [50, 57.5, 50])
  assertNear(selectionPivot(groups, 'scale'), [50, 57.5, 50])
  assertNear(selectionPivot(groups, 'rotate'), [50, 50, 50], 1e-3)
  assert.equal(selectionPivot([new THREE.Group()], 'scale'), null)
})

test('turning a selection all the way round brings it back to where it was', () => {
  const groups = [box([0, 0, 0], [40, 10, 5]), box([60, 20, 0], [70, 80, 30])]
  const before = groups.map((group) => group.position.clone())
  const step = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 12)
  for (let turn = 0; turn < 24; turn += 1) turnObjects(groups, step)
  for (const [index, group] of groups.entries()) assertNear(group.position, before[index]!.toArray(), 1e-6)
})

test('the gizmo faces like the model only while one object is scaled along its own axes', () => {
  const group = box([0, 0, 0], [40, 10, 5])
  ;(group.userData.rotor as THREE.Group).rotation.z = Math.PI / 6
  const proxy = new THREE.Group()
  const heading = () => new THREE.Euler().setFromQuaternion(proxy.quaternion).z
  seatSelectionPivot(proxy, [group], 'scale', 'object')
  assert.ok(Math.abs(heading() - Math.PI / 6) < 1e-9)
  for (const [groups, mode] of [[[group], 'translate'], [[group, box([0, 0, 0], [1, 1, 1])], 'scale']] as const) {
    seatSelectionPivot(proxy, groups, mode, 'object')
    assert.equal(Math.abs(heading()), 0)
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { printableMeshBox, rotorOf, worldFaceNormal } from '../editorGeometry'
import { placeObjectOnFace } from './editorPlaceOnFace'

/** The lengths of the model's axes and the angles between them, which no turn of the whole model changes. */
function axisProducts(matrix: THREE.Matrix4): number[] {
  const linear = new THREE.Matrix3().setFromMatrix4(matrix)
  return linear.clone().transpose().multiply(linear).elements
}

test('placing an off-centre face keeps the footprint centred and rests printable geometry', () => {
  const group = new THREE.Group()
  group.position.set(30, 40, 8)
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 8, 2))
  mesh.position.set(6, 3, 1)
  rotor.add(mesh)
  group.updateMatrixWorld(true)
  const before = printableMeshBox(group)
  const beforeX = (before.min.x + before.max.x) / 2
  const beforeY = (before.min.y + before.max.y) / 2
  const calls: string[] = []

  const placed = placeObjectOnFace({
    group,
    hit: { object: mesh, face: { normal: new THREE.Vector3(1, 0, 0) } },
    recordHistory: () => { calls.push('history') },
    writeBackGroupTransform: () => { calls.push('write') }
  })

  const after = printableMeshBox(group)
  assert.equal(placed, true)
  assert.deepEqual(calls, ['history', 'write'])
  assert.ok(Math.abs((after.min.x + after.max.x) / 2 - beforeX) < 0.00001)
  assert.ok(Math.abs((after.min.y + after.max.y) / 2 - beforeY) < 0.00001)
  assert.ok(Math.abs(after.min.z) < 0.00001)
  assert.ok(new THREE.Vector3(1, 0, 0).applyQuaternion(rotorOf(group).quaternion).distanceTo(new THREE.Vector3(0, 0, -1)) < 0.00001)
})

test('a hit without a face leaves history and the object untouched', () => {
  const group = new THREE.Group()
  group.position.set(5, 6, 7)
  let calls = 0
  assert.equal(placeObjectOnFace({
    group,
    hit: { object: group, face: null },
    recordHistory: () => { calls += 1 },
    writeBackGroupTransform: () => { calls += 1 }
  }), false)
  assert.equal(calls, 0)
  assert.deepEqual(group.position.toArray(), [5, 6, 7])
})

test('a sloped face ends up flat on the bed, and the model keeps its shape, however it is scaled', () => {
  for (const scale of [[1, 1, 1], [0.51, 0.51, 1.03], [2, 0.5, 1], [-1, 1, 1], [1, 1, -2]] as const) {
    const group = new THREE.Group()
    const rotor = new THREE.Group()
    group.userData.rotor = rotor
    group.add(rotor)
    group.scale.fromArray([...scale])
    rotor.rotation.set(0.3, -0.2, 0.7)
    // An octahedron has only sloped faces, which is where a wrong normal shows.
    const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(10))
    rotor.add(mesh)
    group.updateMatrixWorld(true)
    const shape = axisProducts(rotor.matrixWorld)
    const localNormal = new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('normal'), 0)

    placeObjectOnFace({
      group, hit: { object: mesh, face: { normal: localNormal } },
      recordHistory: () => {}, writeBackGroupTransform: () => {}
    })

    group.updateMatrixWorld(true)
    const corners = [0, 1, 2].map((index) =>
      new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'), index).applyMatrix4(mesh.matrixWorld).z)
    assert.ok(corners.every((z) => Math.abs(z) < 1e-4), `scale ${scale.join(',')}: corners at ${corners.join(', ')}`)
    assert.ok(worldFaceNormal(mesh, localNormal).z < -0.9999)
    axisProducts(rotor.matrixWorld).forEach((value, index) => {
      assert.ok(Math.abs(value - shape[index]!) < 1e-5, `scale ${scale.join(',')}: the model is another shape now`)
    })
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { poseGroupFromInstance } from './editorObjectPose'
import { computeEditorSelectedTransform } from './editorSelectedTransform'

test('object readout uses its rotor and displays degrees and percent', () => {
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.position.set(12, 3, 4)
  group.scale.set(1.5, 0.5, 2)
  rotor.rotation.z = Math.PI / 2

  assert.deepEqual(computeEditorSelectedTransform(group), {
    position: { x: 12, y: 3, z: 4 },
    rotationDeg: { x: 0, y: 0, z: 90 },
    scalePct: { x: 150, y: 50, z: 200 }
  })
})

test('added-part readout uses local placement', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  mesh.userData.addedPartKey = 'added-1'
  mesh.position.set(2, 5, 7)
  mesh.rotation.x = Math.PI / 2

  assert.deepEqual(computeEditorSelectedTransform(mesh), {
    position: { x: 2, y: 5, z: 7 },
    rotationDeg: { x: 90, y: 0, z: 0 },
    scalePct: { x: 100, y: 100, z: 100 }
  })
})

test('baked and imported parts compose drag and baked child matrices', () => {
  for (const identityTag of ['partRef', 'importPartRef']) {
    const group = new THREE.Group()
    group.userData[identityTag] = { componentObjectId: 3, partIndex: 1 }
    group.position.x = 4
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    mesh.position.x = 3
    group.add(mesh)
    const readout = computeEditorSelectedTransform(group)
    assert.deepEqual(readout?.position, { x: 7, y: 0, z: 0 })
    assert.deepEqual(readout?.scalePct, { x: 100, y: 100, z: 100 })
    assert.equal(Math.abs(readout?.rotationDeg.x ?? NaN), 0)
    assert.equal(Math.abs(readout?.rotationDeg.y ?? NaN), 0)
    assert.equal(Math.abs(readout?.rotationDeg.z ?? NaN), 0)
    group.remove(mesh)
    assert.equal(computeEditorSelectedTransform(group), null)
  }
})

test('an object with an exact shape shows its position, its turn from upright and its scale along the bed', () => {
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.add(rotor)
  group.userData.rotor = rotor
  // As BambuStudio stores a block stretched to three times its height and tipped by 40 degrees.
  const turned = new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(40)).multiply(new THREE.Matrix4().makeScale(1, 1, 3)).elements
  const exactMatrix = [0, 1, 2, 4, 5, 6, 8, 9, 10].map((index) => turned[index]!).concat(12, 3, 4)
  poseGroupFromInstance(group, { position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1), exactMatrix })

  const shown = computeEditorSelectedTransform(group)!
  assert.deepEqual(shown.position, { x: 12, y: 3, z: 4 })
  assert.ok(Math.abs(shown.rotationDeg.x - 40) < 1e-9 && Math.abs(shown.rotationDeg.y) < 1e-9 && Math.abs(shown.rotationDeg.z) < 1e-9)
  assert.ok(Math.abs(shown.scalePct.x - 100) < 1e-9 && shown.scalePct.y > 100 && shown.scalePct.z < 300)
})

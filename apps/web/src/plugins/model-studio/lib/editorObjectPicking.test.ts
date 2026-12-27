import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { BRIM_EAR_MARKER_NAME } from '../editorGeometry'
import { pickBrimEarEdit, pickEditorInstanceGroup, pickEditorPartMember } from './editorObjectPicking'

function downRay(): THREE.Raycaster {
  const raycaster = new THREE.Raycaster()
  raycaster.set(new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, -1))
  return raycaster
}

test('object picking resolves a nested mesh to its live instance group', () => {
  const group = new THREE.Group()
  group.userData.instanceKey = 'object-1'
  const rotor = new THREE.Group()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2))
  rotor.add(mesh)
  group.add(rotor)
  group.updateMatrixWorld(true)
  const groups = new Map([['object-1', group]])

  assert.equal(pickEditorInstanceGroup(downRay(), groups), group)
  groups.clear()
  assert.equal(pickEditorInstanceGroup(downRay(), groups), null)

  mesh.geometry.dispose()
})

test('part picking names the nearest part, whichever way it is drawn', () => {
  const group = new THREE.Group()
  const geometry = new THREE.BoxGeometry(2, 2, 2)
  const body = new THREE.Mesh(geometry)
  group.add(body)
  group.updateMatrixWorld(true)
  assert.deepEqual(pickEditorPartMember(downRay(), group), { kind: 'body' })

  const baked = new THREE.Group()
  baked.userData.partRef = { componentObjectId: 4, partIndex: 2 }
  baked.position.z = 2
  baked.add(new THREE.Mesh(geometry))
  group.add(baked)
  group.updateMatrixWorld(true)
  assert.deepEqual(pickEditorPartMember(downRay(), group), { kind: 'baked', partIndex: 2 })

  // A paint overlay hangs under the added volume's own mesh.
  const added = new THREE.Mesh(geometry)
  added.userData.addedPartKey = 'added-1'
  added.position.z = 4
  const overlay = new THREE.Mesh(geometry)
  overlay.position.z = 0.1
  added.add(overlay)
  group.add(added)
  group.updateMatrixWorld(true)
  assert.deepEqual(pickEditorPartMember(downRay(), group), { kind: 'added', key: 'added-1' })

  group.position.x = 50
  group.updateMatrixWorld(true)
  assert.equal(pickEditorPartMember(downRay(), group), null)
  geometry.dispose()
})

test('brim-ear picking removes a marker near the surface and adds on a farther hit', () => {
  const group = new THREE.Group()
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.25))
  marker.name = BRIM_EAR_MARKER_NAME
  marker.userData.brimEarIndex = 3
  marker.position.z = 1
  group.add(marker)
  group.updateMatrixWorld(true)
  const raycaster = downRay()
  const surface = { point: new THREE.Vector3(0, 0, 0) }

  assert.deepEqual(pickBrimEarEdit(raycaster, group, surface), { kind: 'remove', index: 3 })
  marker.position.z = -2
  group.updateMatrixWorld(true)
  assert.deepEqual(pickBrimEarEdit(raycaster, group, surface), {
    kind: 'add', group, worldPoint: surface.point
  })

  marker.geometry.dispose()
})

test('brim-ear picking ignores an unindexed marker and a pointer miss', () => {
  const group = new THREE.Group()
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.25))
  marker.name = BRIM_EAR_MARKER_NAME
  group.add(marker)
  group.updateMatrixWorld(true)

  assert.equal(pickBrimEarEdit(downRay(), group, null), null)
  const surface = { point: new THREE.Vector3(0, 0, 0) }
  assert.deepEqual(pickBrimEarEdit(downRay(), group, surface), {
    kind: 'add', group, worldPoint: surface.point
  })

  marker.geometry.dispose()
})

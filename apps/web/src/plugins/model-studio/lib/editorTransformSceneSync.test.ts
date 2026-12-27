import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import { instanceFromStagedImport, seedEmptyEditorState } from './editorModel'
import { syncEditorTransformScene } from './editorTransformSceneSync'

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } }
const staged: StagedImport = {
  importId: 'solid', name: 'Solid', format: 'stl', triangleCount: 12, bounds,
  parts: [{ name: 'Body', triangleCount: 12, bounds, subtype: null }]
}

test('transform sync updates mounted position, scale, and the inner rotor', () => {
  const state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged)
  instance.position.set(12, 23, 34)
  instance.scale.set(2, 3, 4)
  instance.rotation.set(0.1, 0.2, 0.3)
  state.plates[0]!.instances.push(instance)
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)

  syncEditorTransformScene(state, new Map([[instance.key, group]]))
  assert.deepEqual(group.position.toArray(), [12, 23, 34])
  assert.deepEqual(group.scale.toArray(), [2, 3, 4])
  assert.deepEqual(rotor.rotation.toArray().slice(0, 3), [0.1, 0.2, 0.3])
})

test('an object with an exact matrix is posed in place, and stays exact', () => {
  const state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged)
  instance.exactMatrix = [1, 0, 0, 0.5, 1, 0, 0, 0, 1, 12, 23, 34]
  state.plates[0]!.instances.push(instance)
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)

  syncEditorTransformScene(state, new Map([[instance.key, group]]))
  assert.deepEqual(group.position.toArray(), [12, 23, 34])
  group.updateMatrixWorld(true)
  assert.deepEqual(new THREE.Vector3(0, 2, 0).applyMatrix4(rotor.matrixWorld).toArray(), [13, 25, 34], 'the shear is drawn')

  instance.exactMatrix = undefined
  syncEditorTransformScene(state, new Map([[instance.key, group]]))
  group.updateMatrixWorld(true)
  assert.deepEqual(new THREE.Vector3(0, 2, 0).applyMatrix4(rotor.matrixWorld).x, instance.position.x)
})

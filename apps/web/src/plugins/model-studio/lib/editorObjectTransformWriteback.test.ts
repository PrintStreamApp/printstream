import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { seedEmptyEditorState, type EditorInstance } from './editorModel'
import { poseGroupFromInstance, turnObjects } from './editorObjectPose'
import { writeBackEditorObjectTransform } from './editorObjectTransformWriteback'

function makeInstance(): EditorInstance {
  return {
    key: 'foreign-object',
    source: { kind: 'object' },
    objectId: 7,
    instanceId: 0,
    name: 'Foreign object',
    position: new THREE.Vector3(10, 20, 30),
    rotation: new THREE.Euler(0.1, 0.2, 0.3),
    scale: new THREE.Vector3(2, 3, 4),
    exactMatrix: [1, 0.25, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    filamentId: 1,
    printable: true,
    parts: [],
    color: null
  }
}

/** The live group of an instance, posed as the scene poses it. */
function groupOf(instance: EditorInstance): THREE.Group {
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.add(rotor)
  group.userData.instanceKey = instance.key
  group.userData.rotor = rotor
  poseGroupFromInstance(group, instance)
  return group
}

test('moving an object with an exact matrix moves the matrix and touches nothing else in it', () => {
  const state = seedEmptyEditorState()
  const instance = makeInstance()
  instance.exactMatrix = [1, 0.25, 0, 0.1, 1, 0.3, 0, 0, 1, 10, 20, 30]
  state.plates[0]!.instances.push(instance)
  const group = groupOf(instance)
  assert.equal(group.matrixAutoUpdate, true)

  group.position.set(11, 22, 33)
  writeBackEditorObjectTransform(state, group)
  assert.deepEqual(instance.exactMatrix, [1, 0.25, 0, 0.1, 1, 0.3, 0, 0, 1, 11, 22, 33])
  assert.deepEqual(instance.position.toArray(), [11, 22, 33])
})

test('a group without a matching instance leaves the editor model untouched', () => {
  const state = seedEmptyEditorState()
  const instance = makeInstance()
  state.plates[0]!.instances.push(instance)
  const group = new THREE.Group()
  group.userData.instanceKey = 'removed-object'

  writeBackEditorObjectTransform(state, group)

  assert.ok(instance.exactMatrix)
  assert.deepEqual(instance.position.toArray(), [10, 20, 30])
})

test('an object turned until scale and rotation describe it again gives up its exact matrix', () => {
  const state = seedEmptyEditorState()
  const instance: EditorInstance = {
    ...makeInstance(), exactMatrix: undefined, rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 3)
  }
  state.plates[0]!.instances.push(instance)
  const group = groupOf(instance)

  turnObjects([group], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5))
  writeBackEditorObjectTransform(state, group)
  assert.ok(instance.exactMatrix, 'a stretched block that leans needs one')

  turnObjects([group], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2 - 0.5))
  writeBackEditorObjectTransform(state, group)
  assert.equal(instance.exactMatrix, undefined, 'lying on its side it does not')
  assert.deepEqual(instance.scale.toArray().map((value) => Math.round(value * 1e6) / 1e6), [1, 3, 1])
})

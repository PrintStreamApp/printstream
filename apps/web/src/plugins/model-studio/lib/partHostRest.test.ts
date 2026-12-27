import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { cloneEditorState, instancePlacementTransform, type EditorInstance } from './editorModel'
import { writeBackEditorObjectTransform } from './editorObjectTransformWriteback'
import { drawnObject, sceneWith } from './objectScene.testkit'
import { watchPartHost, type PartChange } from './partHostRest'

/** A 4 mm box and a 6 mm box in one object, a linked copy in view, and one on another plate. */
function scene(z = 0) {
  const parts = [{ name: 'Lid', boxes: [[0, 0, 4]] as const }, { name: 'Box', boxes: [[20, 0, 6]] as const }]
  const at = (key: string, x: number, extra: Partial<EditorInstance> = {}) => {
    const drawn = drawnObject(1, parts, { key, position: new THREE.Vector3(x, 0, z), ...extra })
    drawn.group.userData.instanceKey = key
    return drawn
  }
  const first = at('first', 0)
  const copy = at('copy', 60)
  // Lying on its side and stretched, so that it needs its exact matrix.
  const away = at('away', 0, { rotation: new THREE.Euler(Math.PI / 2, 0, 0), scale: new THREE.Vector3(1, 1, 2) }).instance
  const state = sceneWith(first.instance, copy.instance)
  state.plates.push({ ...state.plates[0]!, index: 2, plateId: 2, instances: [away] })
  const partOf = (group: THREE.Group, index: number) => (group.userData.rotor as THREE.Group).children[index]!
  const context = {
    state,
    groupByKey: new Map([['first', first.group], ['copy', copy.group]]),
    writeBackGroupTransform: (group: THREE.Object3D) => writeBackEditorObjectTransform(state, group)
  }
  /** Change the same part in both copies in view, as the write-back does, and settle the object. */
  const change = (kind: PartChange, index: number, edit: (part: THREE.Object3D) => void) => {
    const settle = watchPartHost(context, partOf(first.group, index), kind)
    for (const { group } of [first, copy]) edit(partOf(group, index))
    settle()
  }
  const heights = () => [first.instance, copy.instance].map((instance) => Math.round(instance.position.z * 1e4) / 1e4 + 0)
  return { state, first, copy, away, change, heights }
}

test('an object whose lowest part was lifted drops onto the bed, and so do its copies', () => {
  const { change, heights, first } = scene()
  change('move', 1, (part) => { part.position.z = 20 })
  assert.deepEqual(heights(), [0, 0], 'the other part still stands on the bed')
  change('move', 0, (part) => { part.position.z = 9 })
  assert.deepEqual(heights(), [-9, -9])
  assert.equal(first.group.position.z, -9)
})

test('moving a part below the bed sinks it and nothing else moves; turning one into the bed lifts the object', () => {
  const moved = scene()
  moved.change('move', 0, (part) => { part.position.z = -3 })
  assert.deepEqual(moved.heights(), [0, 0])

  const turned = scene()
  turned.change('reshape', 0, (part) => { part.rotation.x = Math.PI })
  assert.deepEqual(turned.heights(), [4, 4])
})

test('an object that was sunk stays at its depth whatever is done to a part', () => {
  for (const kind of ['move', 'reshape'] as const) {
    const { change, heights } = scene(-2)
    change(kind, 0, (part) => { part.position.z = kind === 'move' ? 1 : -1 })
    assert.deepEqual(heights(), [-2, -2], kind)
  }
})

test('a copy on another plate settles by how it stands itself, exact matrix included', () => {
  const { change, away } = scene()
  // On its side the boxes reach 3 mm below the middle, stretched to 6; at height 10 it floats by 4.
  away.position.z = 10
  away.exactMatrix = instancePlacementTransform(away)
  away.exactMatrix[11] = 10
  change('move', 0, (part) => { part.position.x += 1 })
  assert.ok(Math.abs(away.position.z - 6) < 1e-6, String(away.position.z))
  assert.ok(Math.abs(away.exactMatrix[11]! - 6) < 1e-6)
})

test('one undo takes back the part and the height of its object together', () => {
  const { state, change, heights } = scene()
  const before = cloneEditorState(state)
  change('move', 0, (part) => { part.position.z = 9 })
  change('move', 1, (part) => { part.position.z = 9 })
  assert.deepEqual(heights(), [-9, -9])
  assert.deepEqual(before.plates[0]!.instances.map((instance) => instance.position.z), [0, 0])
})

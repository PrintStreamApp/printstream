import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import { addedPartHostId, addedPartPaintKey, buildSceneEdit, cloneEditorState, instanceFromStagedImport, instanceVolumeRows, partSlotKey,
  seedEmptyEditorState, supportPaintKey, type EditorAddedPart, type EditorInstance, type EditorState } from './editorModel'
import type { PartMember } from './selectionModel'
import { canSplitPartsToObject, splitPartsToObject } from './splitPartsToObject'

const OBJECT_ID = 7
const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } }

/** An in-project object with three parts: a body, a lid, and a support blocker. */
function savedObject(key: string): EditorInstance {
  const part = (partIndex: number, name: string, subtype: string, filamentId: number | null) => ({
    entryPath: '3D/3dmodel.model', componentObjectId: 20 + partIndex, partIndex, name, filamentId, subtype,
    color: null, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
  })
  return {
    key, source: { kind: 'object' }, objectId: OBJECT_ID, instanceId: 0, name: 'Box',
    position: new THREE.Vector3(30, 40, 5), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    filamentId: 1, printable: true, color: null, heightRanges: [{ minZ: 0, maxZ: 2, settings: { layer_height: '0.1' } }],
    parts: [part(0, 'Body', 'normal_part', null), part(1, 'Lid', 'normal_part', 3), part(2, 'Blocker', 'support_blocker', null)]
  } as EditorInstance
}

function addedPart(key: string): EditorAddedPart {
  return {
    key, importId: `mesh-${key}`, subtype: 'normal_part', name: key, filamentId: 2, position: new THREE.Vector3(),
    rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1), soup: new Float32Array(9), settings: { wall_loops: '5' }
  }
}

function stateWith(...instances: EditorInstance[]): EditorState {
  const state = seedEmptyEditorState()
  state.plates[0]!.instances.push(...instances)
  return state
}

const baked = (partIndex: number): PartMember => ({ kind: 'baked', partIndex })
const request = { groupName: 'New object', dropBy: 5, earMoves: (ear: { x: number }) => ear.x > 0 }

test('a split part keeps its paint, settings and material, and each side loses the other\'s parts', () => {
  const source = savedObject('a')
  const state = stateWith(source, savedObject('linked-copy'))
  state.colorPaint = { [supportPaintKey(OBJECT_ID, 21)]: { 0: '8' } }
  state.partProcessOverrides = { [partSlotKey(OBJECT_ID, 1)]: { wall_loops: '4' } }
  state.brimEars = { [OBJECT_ID]: [{ x: 3, y: 0, z: 0, radius: 4 }, { x: -3, y: 0, z: 0, radius: 4 }] }
  const before = cloneEditorState(state)

  const split = splitPartsToObject(state, { instance: source, members: [baked(1)], ...request })!
  const newId = split.instance.objectId
  const instances = split.state.plates[0]!.instances

  assert.deepEqual(instances.map((item) => item.parts.map((part) => part.name)), [['Body', 'Blocker'], ['Lid'], ['Body', 'Blocker']])
  assert.equal(split.instance.name, 'Lid')
  assert.equal(split.instance.filamentId, 3)
  assert.deepEqual(split.instance.position.toArray(), [30, 40, 0])
  assert.equal(split.instance.heightRanges, undefined)

  const edit = buildSceneEdit(split.state)
  assert.deepEqual(edit.objectClones, [{ objectId: newId, sourceObjectId: OBJECT_ID }])
  assert.deepEqual(edit.removedParts?.filter((entry) => entry.objectId === newId).map((entry) => entry.partIndex), [0, 2])
  assert.deepEqual(edit.removedParts?.filter((entry) => entry.objectId === OBJECT_ID).map((entry) => entry.partIndex), [1])
  assert.ok(edit.colorPaint?.some((entry) => entry.objectId === newId && entry.componentObjectId === 21))
  assert.ok(edit.partProcessOverrides?.some((entry) => entry.objectId === newId && entry.partIndex === 1))
  assert.deepEqual(split.state.brimEars?.[newId]?.map((ear) => ear.x), [3])
  assert.deepEqual(split.state.brimEars?.[OBJECT_ID]?.map((ear) => ear.x), [-3])

  // One recorded step brings the whole object back.
  assert.deepEqual(before.plates[0]!.instances.map((item) => item.parts.length), [3, 3])
})

test('a part that inherits its material keeps it when the new object takes a lower one', () => {
  const source = savedObject('a')
  source.filamentId = 4
  const state = stateWith(source)
  state.addedParts = { [OBJECT_ID]: [addedPart('knob')] }
  const split = splitPartsToObject(state, { instance: source, members: [baked(0), { kind: 'added', key: 'knob' }], ...request })!

  assert.equal(split.instance.name, 'New object')
  assert.equal(split.instance.filamentId, 2)
  assert.deepEqual(split.instance.parts.map((part) => part.filamentId), [4])
})

test('a moved added part keeps the mesh its paint is stored against', () => {
  const source = savedObject('a')
  const state = stateWith(source)
  state.addedParts = { [OBJECT_ID]: [addedPart('knob'), addedPart('pin')] }
  state.colorPaint = { [addedPartPaintKey('mesh-knob')]: { 0: '4' } }
  const split = splitPartsToObject(state, { instance: source, members: [{ kind: 'added', key: 'knob' }], ...request })!

  assert.deepEqual(split.state.addedParts?.[split.instance.objectId]?.map((part) => [part.importId, part.settings]), [['mesh-knob', { wall_loops: '5' }]])
  assert.deepEqual(split.state.addedParts?.[OBJECT_ID]?.map((part) => part.importId), ['mesh-pin'])
  assert.deepEqual(split.instance.parts, [])
})

test('an unsaved import is split only with an import of its own for the new object', () => {
  const staged: StagedImport = { importId: 'cube', name: 'Cube', format: 'stl', triangleCount: 12, bounds,
    parts: [{ name: 'Cube', triangleCount: 12, bounds, subtype: null }] }
  const source = instanceFromStagedImport(staged)
  const state = stateWith(source)
  const hostId = addedPartHostId(source)!
  state.addedParts = { [hostId]: [addedPart('knob')] }
  const members: PartMember[] = [{ kind: 'added', key: 'knob' }]

  assert.equal(splitPartsToObject(state, { instance: source, members, ...request }), null)
  const split = splitPartsToObject(state, { instance: source, members, importCopy: { importId: 'cube-2', meshUrl: '/cube-2' }, ...request })!

  assert.equal(split.instance.bodyRemoved, true)
  assert.deepEqual(buildSceneEdit(split.state).removedObjectBodies, [{ importId: 'cube-2' }])
})

test('both sides must keep something that prints, and cut pieces stay whole', () => {
  const source = savedObject('a')
  const state = stateWith(source)

  assert.equal(canSplitPartsToObject(state, source, [baked(1)]), true)
  assert.equal(canSplitPartsToObject(state, source, [baked(2)]), false, 'only a blocker would move')
  assert.equal(canSplitPartsToObject(state, source, [baked(0), baked(1)]), false, 'only a blocker would stay')
  assert.equal(canSplitPartsToObject(state, { ...source, cutId: 1 }, [baked(1)]), false)
})

test('a new object made only of added parts lists just those, in their own material', () => {
  const source = savedObject('a')
  const state = stateWith(source)
  state.addedParts = { [OBJECT_ID]: [addedPart('peg')] }

  const split = splitPartsToObject(state, { instance: source, members: [{ kind: 'added', key: 'peg' }], ...request })!

  assert.equal(instanceVolumeRows(split.instance, 1).showBodyRow, false, 'nothing is left of the parts it was copied with')
  assert.equal(split.instance.filamentId, 2)
  const edit = buildSceneEdit(split.state)
  assert.equal(edit.removedObjectBodies, undefined, 'the object never had a mesh of its own to remove')
  const removed = (edit.removedParts ?? []).filter((entry) => entry.objectId === split.instance.objectId)
  assert.deepEqual(removed.map((entry) => entry.partIndex).sort(), [0, 1, 2])
})

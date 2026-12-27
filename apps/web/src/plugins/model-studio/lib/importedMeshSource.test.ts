/** Models remember where their file drew them, through import, split, save and reopen, and are replaced by it. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { sceneEditSchema } from '@printstream/shared'
import { shiftedMeshSource } from '@printstream/shared/three-mf'
import { stageAddedPartGeometry } from './addedParts'
import { withCentredOrigin } from './clonePart'
import { replaceEditorGeometry } from './editorGeometryReplacement'
import {
  addedPartHostId, buildSceneEdit, instanceFromStagedImport, seedEmptyEditorState, type EditorAddedPart, type EditorPlate,
  type EditorState
} from './editorModel'
import { objectSourceOffset, rememberImportSource } from './importedMeshSource'
import { createLocalImportStore } from './localImportStore'
import { triangleSoupToBinaryStl } from './meshCut'

/** A box from `min` to `max`, in a file of its own coordinates. */
function boxFile(name: string, min: [number, number, number], max: [number, number, number]): File {
  const size = max.map((value, axis) => value - min[axis]!) as [number, number, number]
  const geometry = new THREE.BoxGeometry(...size)
    .translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
    .toNonIndexed()
  return new File([triangleSoupToBinaryStl(geometry.getAttribute('position').array as Float32Array)], name)
}

async function plateWith(file: File) {
  const store = createLocalImportStore()
  const staged = await store.stageFile(file, 'object')
  const instance = instanceFromStagedImport(staged, store.meshUrl)
  rememberImportSource(instance, staged)
  const state = seedEmptyEditorState()
  state.plates[0]!.instances.push(instance)
  return { store, state, instance }
}

test('a loaded model remembers where its file drew it, and the save says so', async () => {
  const { state, instance } = await plateWith(boxFile('bracket.stl', [100, 0, 5], [120, 10, 15]))
  assert.deepEqual(instance.meshSource, { file: 'bracket.stl', offset: { x: 110, y: 5, z: 5 } })

  const edit = sceneEditSchema.parse(buildSceneEdit(state))
  const importId = instance.source.kind === 'import' ? instance.source.importId : ''
  assert.deepEqual(edit.importMeshSources, [{ importId, partIndex: 0, meshSource: instance.meshSource }])
})

test('a part added from a file is saved where it is shown', async () => {
  const store = createLocalImportStore()
  const added = await stageAddedPartGeometry(store, { kind: 'file', file: boxFile('tab.stl', [0, 0, 0], [20, 15, 12]) }, 0)
  const saved = (await store.importsForBake()).find((entry) => entry.importId === added.importId)!
  assert.deepEqual(saved.mesh.bounds, { min: { x: -10, y: -7.5, z: -6 }, max: { x: 10, y: 7.5, z: 6 } })
  assert.equal(Math.min(...added.soup), -10)
  assert.deepEqual(added.meshSource, { file: 'tab.stl', offset: { x: 10, y: 7.5, z: 6 } })
})

test('a piece whose origin moves to its own middle keeps saying where the file had it', () => {
  const soup = Float32Array.from([10, 0, 0, 14, 0, 0, 14, 6, 2])
  const volume = {
    part: {
      name: 'piece', subtype: 'normal_part', soup, position: new THREE.Vector3(), rotation: new THREE.Euler(),
      scale: new THREE.Vector3(1, 1, 1), meshSource: { file: 'a.stl', offset: { x: 100, y: 0, z: 0 } }
    } as Omit<EditorAddedPart, 'key' | 'importId'>,
    paint: {}
  }
  assert.deepEqual(withCentredOrigin(volume).part.meshSource?.offset, { x: 112, y: 3, z: 1 })
})

/** Replace the only object of `state` and return it. */
async function replaceWith(context: Awaited<ReturnType<typeof plateWith>>, file: File) {
  const { store, state, instance } = context
  const stateRef: { current: EditorState | null } = { current: state }
  const staged = await store.stageFile(file, 'object')
  replaceEditorGeometry({
    key: instance.key,
    staged,
    stateRef,
    setState: (next) => { stateRef.current = typeof next === 'function' ? next(stateRef.current) : next },
    updatePlates: (update: (plates: EditorPlate[]) => EditorPlate[]) => {
      stateRef.current = { ...stateRef.current!, plates: update(stateRef.current!.plates) }
    },
    meshUrl: store.meshUrl,
    worldFootprintCenterFor: () => ({ x: instance.position.x, y: instance.position.y }),
    selectReplacement: () => {}
  })
  return stateRef.current!.plates[0]!.instances[0]!
}

test('a whole object is replaced where both files drew it, turned and scaled as it stands', async () => {
  const context = await plateWith(boxFile('bracket.stl', [0, 0, 0], [20, 10, 10]))
  context.instance.position.set(50, 60, 0)
  context.instance.rotation.z = Math.PI / 2
  context.instance.scale.setScalar(2)
  // Longer by 8 on its +x side, which points along +y now.
  const replaced = await replaceWith(context, boxFile('bracket v2.stl', [0, 0, 0], [28, 10, 10]))
  assert.deepEqual(replaced.position.toArray().map((value) => Number(value.toFixed(6))), [50, 68, 0])
  assert.deepEqual(replaced.meshSource?.offset, { x: 14, y: 5, z: 0 })
})

test('an object made in the editor is replaced middle on middle', async () => {
  const context = await plateWith(boxFile('bracket.stl', [0, 0, 0], [20, 10, 10]))
  delete context.instance.meshSource
  context.instance.position.set(50, 60, 0)
  assert.deepEqual((await replaceWith(context, boxFile('v2.stl', [0, 0, 0], [28, 10, 10]))).position.toArray(), [50, 60, 0])
})

test('an object says where its file was only when one untilted volume can', async () => {
  const { state, instance } = await plateWith(boxFile('bracket.stl', [0, 0, 0], [20, 10, 10]))
  assert.deepEqual(objectSourceOffset(state, instance), { x: 10, y: 5, z: 0 })

  // The body becomes a part of its own, 3 to the right of the object's origin.
  const source = shiftedMeshSource(instance.meshSource!, { x: 0, y: 0, z: 5 })
  const part: EditorAddedPart = {
    key: 'part', importId: 'mesh', name: 'Part', subtype: 'normal_part', soup: new Float32Array(9), meshSource: source,
    position: new THREE.Vector3(3, 0, 5), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
  }
  state.addedParts = { [addedPartHostId(instance)!]: [part] }
  assert.equal(objectSourceOffset(state, instance), null, 'two volumes have no one place')
  instance.bodyRemoved = true
  assert.deepEqual(objectSourceOffset(state, instance), { x: 7, y: 5, z: 0 })
  part.rotation.x = 0.1
  assert.equal(objectSourceOffset(state, instance), null)
})

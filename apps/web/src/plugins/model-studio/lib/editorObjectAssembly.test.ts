import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { meshVolume, parseStlMesh } from '@printstream/shared/three-mf'
import { assembleObjects, joinHeightRanges, type ObjectAssemblyOptions } from './editorObjectAssembly'
import { addedPartHostId, addedPartPaintKey, buildSceneEdit, effectiveAddedParts, partSlotKey, type EditorState } from './editorModel'
import { countingImportStore, drawnObject, sceneWith } from './objectScene.testkit'

/** A painted red lid with a hole, beside a blue box standing elsewhere on the plate. */
function lidAndBox() {
  const lid = drawnObject(1, [
    { name: 'Lid', boxes: [[0, 0, 4]], paint: { supportPaint: { 3: '4' }, seamPaint: { 1: '8' } } },
    { name: 'Hole', boxes: [[0, 0, 2]], subtype: 'negative_part' }
  ], { filamentId: 2, position: new THREE.Vector3(10, 0, 0) })
  const box = drawnObject(2, [{ name: 'Box', boxes: [[0, 0, 6]], filamentId: 3, paint: { colorPaint: { 5: '8' }, fuzzyPaint: { 0: '4' } } }],
    { filamentId: 1, position: new THREE.Vector3(30, 0, 0), rotation: new THREE.Euler(0, 0, Math.PI / 2) })
  const state = sceneWith(lid.instance, box.instance)
  state.partProcessOverrides = { [partSlotKey(1, 0)]: { wall_loops: '5' } }
  state.brimEars = { 1: [{ x: 1, y: 2, z: 0, radius: 4 }] }
  return { state, lid, box }
}

async function assemble(state: EditorState, groups: ReadonlyMap<string, THREE.Group>, extra: Partial<ObjectAssemblyOptions> = {}) {
  let steps = 0
  const result = await assembleObjects({
    keys: [...groups.keys()], plateIndex: 1, stateRef: { current: state }, groups, importStore: countingImportStore(),
    recordHistory: () => { steps += 1 }, ...extra
  })
  return { result, steps }
}

test('assembling keeps every volume as a part with its name, kind, material, settings and painting', async () => {
  const { state, lid, box } = lidAndBox()
  const { result, steps } = await assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]))

  assert.equal(steps, 1)
  const { state: next, instance, sourceObjectIds } = result!
  assert.deepEqual(next.plates[0]!.instances, [instance])
  assert.deepEqual(sourceObjectIds, [1, 2])
  const parts = effectiveAddedParts(next, instance)
  assert.deepEqual(parts.map((part) => [part.name, part.subtype, part.filamentId ?? null, part.settings ?? null]), [
    ['Lid', 'normal_part', 2, { wall_loops: '5' }],
    ['Box', 'normal_part', 3, null],
    ['Hole', 'negative_part', null, null]
  ])
  assert.deepEqual(next.supportPaint?.[addedPartPaintKey(parts[0]!.importId)], { 3: '4' })
  assert.deepEqual(next.seamPaint?.[addedPartPaintKey(parts[0]!.importId)], { 1: '8' })
  assert.deepEqual(next.colorPaint?.[addedPartPaintKey(parts[1]!.importId)], { 5: '8' })
  assert.deepEqual(next.fuzzyPaint?.[addedPartPaintKey(parts[1]!.importId)], { 0: '4' })
})

test('assembling leaves everything where it stood, brim ears included', async () => {
  const { state, lid, box } = lidAndBox()
  const { result } = await assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]))
  const { state: next, instance } = result!
  const [lidPart, boxPart] = effectiveAddedParts(next, instance)
  const onPlate = (point: THREE.Vector3) => point.add(instance.position).toArray().map((value) => Math.round(value * 1000) / 1000)

  assert.deepEqual(onPlate(lidPart!.position.clone()), [10, 0, 0])
  assert.deepEqual(onPlate(boxPart!.position.clone()), [30, 0, 0])
  assert.ok(Math.abs(boxPart!.rotation.z - Math.PI / 2) < 1e-6)
  const ear = next.brimEars![addedPartHostId(instance)!]![0]!
  assert.deepEqual(onPlate(new THREE.Vector3(ear.x, ear.y, ear.z)), [11, 2, 0])
  assert.equal(ear.radius, 4)
})

test('assembling models that are sunk into the bed puts them on it, at their places among each other', async () => {
  const { state, lid, box } = lidAndBox()
  // The box is sunk by 2 mm and the lid by 1, so the assembly goes up by 2.
  for (const [{ instance, group }, depth] of [[lid, 1], [box, 2]] as const) {
    instance.position.z -= depth
    group.position.z -= depth
    group.updateMatrixWorld(true)
  }
  const { result } = await assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]))
  const { state: next, instance } = result!
  assert.equal(instance.position.z, 0)
  assert.deepEqual(effectiveAddedParts(next, instance).map((part) => [part.name, part.position.z]), [['Lid', 1], ['Box', 0], ['Hole', 1]])
  // An ear at the lid's foot goes up with it.
  assert.deepEqual(next.brimEars![addedPartHostId(instance)!]!.map((ear) => ear.z), [1])
})

test('the mesh of the object itself, which is never saved, is four triangles however large the models are', async () => {
  const { state, lid, box } = lidAndBox()
  const importStore = countingImportStore()
  await assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]), { importStore })
  const { indices, positions } = parseStlMesh(new Uint8Array(await importStore.files.at(-1)!.arrayBuffer()))
  assert.deepEqual([indices.length / 3, positions.length / 3], [4, 4])
  // Closed and facing outwards: every edge is walked once each way, around a positive volume.
  const edges = new Set(indices.map((from, at) => `${from}-${at % 3 === 2 ? indices[at - 2] : indices[at + 1]}`))
  assert.equal(edges.size, 12)
  assert.ok([...edges].every((edge) => edges.has(edge.split('-').reverse().join('-'))))
  assert.ok(meshVolume({ indices, positions }) > 0)
})

test('the repair one of the objects was marked for is done on the assembly', async () => {
  const { state, lid, box } = lidAndBox()
  state.repairedObjectIds = [2]
  const { result } = await assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]))
  const edit = buildSceneEdit(result!.state)
  assert.ok(edit.addedParts!.every((part) => edit.repairedImportIds!.includes(part.meshImportId)))
})

test('an assembled object is saved as parts only, with no mesh of its own', async () => {
  const { state, lid, box } = lidAndBox()
  const { result } = await assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]))
  const edit = buildSceneEdit(result!.state)
  assert.equal(edit.instances.length, 1)
  assert.deepEqual(edit.removedObjectBodies, [{ importId: edit.instances[0]!.importId }])
  assert.deepEqual(edit.addedParts?.map((part) => part.importId), Array(3).fill(edit.instances[0]!.importId))
})

test('only one copy of a linked object is taken into the assembly', async () => {
  const { state, lid, box } = lidAndBox()
  state.plates[0]!.instances.push({ ...lid.instance, key: 'copy' })
  const { result } = await assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]))
  assert.deepEqual(result!.state.plates[0]!.instances.map((instance) => instance.key), ['copy', result!.instance.key])
})

test('a piece of a cut and a selection with nothing to print are refused before anything is staged', async () => {
  const { state, lid, box } = lidAndBox()
  const groups = new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]])
  const importStore = countingImportStore()
  lid.instance.cutId = 1
  await assert.rejects(assemble(state, groups, { importStore }), /piece of a cut/)
  delete lid.instance.cutId
  for (const group of groups.values()) group.traverse((node) => { node.userData.isHelperVolume = true })
  await assert.rejects(assemble(state, groups, { importStore }), /no printable geometry/)
  assert.equal(importStore.files.length, 0)
})

test('a result that arrives after the project changed is dropped', async () => {
  const { state, lid, box } = lidAndBox()
  const stateRef: { current: EditorState | null } = { current: state }
  const pending = assemble(state, new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]), { stateRef })
  stateRef.current = { ...state }
  assert.deepEqual(await pending, { result: null, steps: 0 })
})

test('height ranges are joined without overlapping', () => {
  const range = (minZ: number, maxZ: number, layer: string) => ({ minZ, maxZ, settings: { layer_height: layer } })
  assert.deepEqual(joinHeightRanges([[range(4, 6, '0.1')], [range(5, 8, '0.2'), range(0, 2, '0.3')]]),
    [range(0, 2, '0.3'), range(4, 6, '0.1')])
})

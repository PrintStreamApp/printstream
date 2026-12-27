import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { addedPartHostId, addedPartPaintKey, buildSceneEdit, effectiveAddedParts, partSlotKey, supportPaintKey, type EditorInstance, type EditorState } from './editorModel'
import { planSplitToObjects, planSplitToParts, stageObjectPieces, writeObjectPieces } from './editorShellSplit'
import { MAX_ADDED_PARTS } from '@printstream/shared'
import { stageVolumeList, stageVolumes, writeVolumeList } from './objectVolumes'
import { countingImportStore, drawnObject, sceneWith } from './objectScene.testkit'

/** Paint on the second loose piece of a part, whose triangles are the mesh's 13th to 24th. */
const PAINT = { supportPaint: { 12: '4' }, seamPaint: { 13: '8' }, colorPaint: { 14: '8' }, fuzzyPaint: { 15: '4' } }

async function splitToParts(state: EditorState, instance: EditorInstance, group: THREE.Object3D) {
  const { entries, printedCount } = planSplitToParts(state, instance, group)
  const store = countingImportStore()
  const importIds = await stageVolumes(store, entries.flatMap((entry) => 'create' in entry ? [entry.create] : []))
  return { ...writeVolumeList(state, instance, entries, importIds), printedCount }
}

test('To parts puts all four paint layers on the piece that received each triangle', async () => {
  const { instance, group } = drawnObject(1, [{ name: 'Hinge', boxes: [[0, 0, 4], [10, 0, 2]], filamentId: 2, paint: PAINT }])
  const { state, created } = await splitToParts(sceneWith(instance), instance, group)

  assert.deepEqual(created.map((part) => [part.name, part.filamentId]), [['Hinge_1', 2], ['Hinge_2', 2]])
  const [first, second] = created.map((part) => addedPartPaintKey(part.importId))
  assert.deepEqual([state.supportPaint?.[second!], state.seamPaint?.[second!], state.colorPaint?.[second!], state.fuzzyPaint?.[second!]],
    [{ 0: '4' }, { 1: '8' }, { 2: '8' }, { 3: '4' }])
  assert.equal(state.supportPaint?.[first!], undefined)
  // Each piece turns about its own middle and stands where it stood.
  assert.deepEqual(created.map((part) => part.position.toArray()), [[0, 0, 2], [10, 0, 1]])
  assert.deepEqual(state.removedParts, { 1: [0] })
})

test('To parts keeps helper volumes, and each piece the material and settings of its own part', async () => {
  const { instance, group } = drawnObject(1, [
    { name: 'Plate', boxes: [[0, 0, 4]], filamentId: 1 },
    { name: 'Letters', boxes: [[0, 0, 1], [10, 0, 1]], filamentId: 2 },
    { name: 'Blocker', boxes: [[0, 0, 3]], subtype: 'support_blocker' }
  ])
  const before = sceneWith(instance)
  before.partProcessOverrides = { [partSlotKey(1, 1)]: { wall_loops: '5' } }
  const { state, created, printedCount } = await splitToParts(before, instance, group)

  assert.equal(printedCount, 3)
  assert.deepEqual(created.map((part) => [part.name, part.filamentId, part.settings]),
    [['Letters_1', 2, { wall_loops: '5' }], ['Letters_2', 2, { wall_loops: '5' }]])
  assert.deepEqual(state.plates[0]!.instances[0]!.parts.map((part) => part.name), ['Plate', 'Blocker'])
})

test('a part that followed a split one still follows its pieces, so overlaps print as before', async () => {
  const { instance, group } = drawnObject(1, [
    { name: 'Base', boxes: [[0, 0, 4], [20, 0, 4]], filamentId: 1 },
    { name: 'Text', boxes: [[0, 0, 2]], filamentId: 2, paint: { colorPaint: { 4: '8' } } }
  ])
  const { state, created } = await splitToParts(sceneWith(instance), instance, group)
  assert.deepEqual(effectiveAddedParts(state, instance).map((part) => [part.name, part.filamentId]),
    [['Base_1', 1], ['Base_2', 1], ['Text', 2]])
  assert.deepEqual(state.colorPaint?.[addedPartPaintKey(created[2]!.importId)], { 4: '8' })
  assert.equal(state.plates[0]!.instances[0]!.bodyRemoved, true)
})

test('only the chosen parts are taken apart', () => {
  const { instance, group } = drawnObject(1, [
    { name: 'A', boxes: [[0, 0, 4], [10, 0, 4]] },
    { name: 'B', boxes: [[0, 20, 4], [10, 20, 4]] }
  ])
  const names = (partIndex: number) => planSplitToParts(sceneWith(instance), instance, group, [{ kind: 'baked', partIndex }]).entries
    .map((entry) => 'create' in entry ? entry.create.part.name : entry.keep.kind === 'baked' ? entry.keep.partIndex : '')
  assert.deepEqual(names(1), [0, 'B_1', 'B_2'])
  assert.deepEqual(names(0), ['A_1', 'A_2', 'B'], 'the part behind it is created again so that it stays behind')
})

test('sixty loose letters can be split, and one solid part cannot', () => {
  const letters = Array.from({ length: 60 }, (_unused, index) => [index * 3, 0, 1] as const)
  const sign = drawnObject(1, [{ name: 'Sign', boxes: letters }])
  assert.equal(planSplitToParts(sceneWith(sign.instance), sign.instance, sign.group).printedCount, 60)
  assert.equal(planSplitToObjects(sceneWith(sign.instance), sign.instance, sign.group).pieces.length, 60)

  const solid = drawnObject(2, [{ name: 'Cube', boxes: [[0, 0, 4]] }])
  assert.throws(() => planSplitToParts(sceneWith(solid.instance), solid.instance, solid.group), /single connected part/)
  assert.throws(() => planSplitToObjects(sceneWith(solid.instance), solid.instance, solid.group), /single connected part/)
})

test('To objects splits a multi-part object by part, with material, settings and painting', async () => {
  const { instance, group } = drawnObject(1, [
    // Two loose pieces: a part of a multi-part object is not taken apart any further.
    { name: 'White', boxes: [[0, 0, 4], [10, 0, 2]], filamentId: 1, paint: PAINT },
    { name: 'Black', boxes: [[0, 8, 2]] },
    { name: 'Modifier', boxes: [[0, 0, 3]], subtype: 'modifier_part' }
  ], { filamentId: 3, position: new THREE.Vector3(5, 6, 0), rotation: new THREE.Euler(0, 0, Math.PI / 2) })
  const state = sceneWith(instance)
  state.partProcessOverrides = { [partSlotKey(1, 1)]: { wall_loops: '5' } }

  const { pieces, discardedHelpers } = planSplitToObjects(state, instance, group)
  assert.equal(discardedHelpers, 1)
  assert.deepEqual(pieces.map((piece) => [piece.name, piece.filamentId, piece.settings]), [['White', 1, {}], ['Black', 3, { wall_loops: '5' }]])

  const store = countingImportStore()
  const written = writeObjectPieces(state, instance, pieces, await stageObjectPieces(store, pieces), store.meshUrl)
  assert.deepEqual(written.state.plates[0]!.instances.map((entry) => entry.name), ['White', 'Black'])
  assert.deepEqual(written.state.colorPaint?.[supportPaintKey(written.objectIds[0]!, 0)], { 14: '8' })
  assert.deepEqual(written.state.supportPaint?.[supportPaintKey(written.objectIds[0]!, 0)], { 12: '4' })
  // The black box stood at (0, 8) in an object turned a quarter and placed at (5, 6).
  const black = written.instances[1]!
  assert.deepEqual(black.position.toArray().map((value) => Math.round(value * 1000) / 1000), [-3, 6, 0])
  assert.ok(Math.abs(black.rotation.z - Math.PI / 2) < 1e-6)
})

test('To objects replaces every linked copy, and the new objects are linked the same way', async () => {
  const { instance, group } = drawnObject(1, [{ name: 'Pair', boxes: [[0, 0, 4], [10, 0, 2]] }])
  const copy = { ...instance, key: 'copy', position: new THREE.Vector3(0, 50, 0) }
  const state = sceneWith(instance, copy)
  const { pieces } = planSplitToObjects(state, instance, group)
  const store = countingImportStore()
  const { state: next, objectIds } = writeObjectPieces(state, instance, pieces, await stageObjectPieces(store, pieces), store.meshUrl)
  assert.deepEqual(next.plates[0]!.instances.map((entry) => [addedPartHostId(entry), entry.name, entry.position.x, entry.position.y]), [
    [objectIds[0], 'Object 1_1', 0, 0], [objectIds[1], 'Object 1_2', 10, 0],
    [objectIds[0], 'Object 1_1', 0, 50], [objectIds[1], 'Object 1_2', 10, 50]
  ])
})

test('To objects leaves an object with one printed part among helper volumes as it is', () => {
  // Two loose pieces, which are one part all the same: BambuStudio splits an object of several volumes by part.
  const { instance, group } = drawnObject(1, [
    { name: 'Box', boxes: [[0, 0, 4], [10, 0, 4]] },
    { name: 'Hole', boxes: [[0, 0, 2]], subtype: 'negative_part' },
    { name: 'Blocker', boxes: [[0, 0, 3]], subtype: 'support_blocker' }
  ])
  const state = sceneWith(instance)
  assert.throws(() => planSplitToObjects(state, instance, group), /only one printed part/)
  assert.deepEqual(state.plates[0]!.instances, [instance])
  assert.equal(instance.parts.length, 3)
})

test('a split is refused before anything is staged when the project could not hold the pieces', async () => {
  const { instance, group } = drawnObject(1, [{ name: 'Pair', boxes: [[0, 0, 4], [10, 0, 4]] }, { name: 'Text', boxes: [[0, 8, 2]] }])
  const other = drawnObject(2, [{ name: 'Sign', boxes: [[0, 0, 4]] }]).instance
  const state = sceneWith(instance, other)
  // The text behind the pieces is created again, so three parts come on top of these.
  const fill = (count: number) => { state.addedParts = { 2: Array(count).fill({ key: 'x' }) } as unknown as EditorState['addedParts'] }
  const { entries } = planSplitToParts(state, instance, group)
  const store = countingImportStore()

  fill(MAX_ADDED_PARTS - 2)
  await assert.rejects(stageVolumeList(store, state, instance, entries), /1,?001 new parts/)
  assert.equal(store.files.length, 0)
  fill(MAX_ADDED_PARTS - 3)
  assert.equal((await stageVolumeList(store, state, instance, entries)).length, 3)
})

test('an object marked for repair passes the mark on to the objects it becomes', async () => {
  const { instance, group } = drawnObject(1, [{ name: 'Pair', boxes: [[0, 0, 4], [10, 0, 2]] }])
  const state = sceneWith(instance)
  state.repairedObjectIds = [1]
  const { pieces } = planSplitToObjects(state, instance, group)
  const store = countingImportStore()
  const { state: next } = writeObjectPieces(state, instance, pieces, await stageObjectPieces(store, pieces), store.meshUrl)
  assert.deepEqual(buildSceneEdit(next).repairedImportIds, ['import-1', 'import-2'])
})

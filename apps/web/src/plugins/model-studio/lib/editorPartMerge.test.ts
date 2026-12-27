import assert from 'node:assert/strict'
import test from 'node:test'
import { canMergeParts, planPartMerge } from './editorPartMerge'
import * as THREE from 'three'
import { buildSceneEdit, effectiveAddedParts, type EditorInstance } from './editorModel'
import { readObjectVolumes, stageVolumes, writeVolumeList } from './objectVolumes'
import { countingImportStore, drawnObject, sceneWith } from './objectScene.testkit'
import type { PartMember } from './selectionModel'

const baked = (partIndex: number): PartMember => ({ kind: 'baked', partIndex })

function fixture() {
  const drawn = drawnObject(1, [
    { name: 'Red', boxes: [[0, 0, 4]], filamentId: 2, paint: { supportPaint: { 3: '4' } } },
    { name: 'Blue', boxes: [[10, 0, 4]], filamentId: 3 },
    { name: 'Other', boxes: [[20, 0, 4]], filamentId: 1 },
    { name: 'Hole', boxes: [[0, 0, 1]], subtype: 'negative_part' }
  ])
  return { ...drawn, state: sceneWith(drawn.instance) }
}

test('merged parts become one part that keeps the painting and the other colour', async () => {
  const { state, instance, group } = fixture()
  const plan = await planPartMerge(state, instance, group, [baked(0), baked(1)])
  const store = countingImportStore()
  const importIds = await stageVolumes(store, plan!.entries.flatMap((entry) => 'create' in entry ? [entry.create] : []))
  const { state: next, created } = writeVolumeList(state, instance, plan!.entries, importIds)

  assert.equal(plan!.count, 2)
  // The other printed part follows the merged one; the negative part stays where it is.
  assert.deepEqual(effectiveAddedParts(next, instance).map((part) => [part.name, part.filamentId]), [['Merged Parts', 3], ['Other', 1]])
  assert.deepEqual(next.plates[0]!.instances[0]!.parts.map((part) => part.name), ['Hole'])
  const merged = created[0]!
  assert.equal(merged.soup.length, 24 * 9)
  assert.deepEqual(next.supportPaint?.[`import:${merged.importId}`], { 3: '4' })
  // The red part's twelve triangles, painted in its material on the blue result.
  assert.deepEqual(Object.keys(next.colorPaint?.[`import:${merged.importId}`] ?? {}).map(Number), Array.from({ length: 12 }, (_unused, index) => index))
})

test('only several printed parts of one object can be merged', () => {
  const { state, instance } = fixture()
  assert.equal(canMergeParts(state, instance, [baked(0), baked(1)]), true)
  assert.equal(canMergeParts(state, instance, [baked(0)]), false)
  assert.equal(canMergeParts(state, instance, [baked(0), baked(3)]), false, 'a hole would turn into a solid')
  assert.equal(canMergeParts(state, { ...instance, cutId: 1 }, [baked(0), baked(1)]), false)
})

test('parts behind a merged one keep what they were made from, the body of an unsaved text included', async () => {
  const shape = { filePath: 'logo.svg', filePathIn3mf: '3D/logo.svg', scale: 0.001, unhealed: false, depth: 2, useSurface: false, fixTransform: null }
  const svgPart = { entryPath: '3D/logo.svg', fileName: 'logo.svg', pieceIndex: 0, widthMm: 0, thickness: 2, includeBackground: true }
  const { state, instance, group } = fixture()
  Object.assign(instance.parts[2]!, { svgPart, bambuShape: shape })
  state.repairedObjectIds = [1]
  const plan = await planPartMerge(state, instance, group, [baked(0), baked(1)])
  const importIds = await stageVolumes(countingImportStore(), plan!.entries.flatMap((entry) => 'create' in entry ? [entry.create] : []))
  const { state: next } = writeVolumeList(state, instance, plan!.entries, importIds)
  const edit = buildSceneEdit(next)
  const other = edit.addedParts!.find((part) => part.name === 'Other')!
  assert.deepEqual([other.svgPart, other.bambuShape], [svgPart, shape])
  // "Repair mesh" goes on naming the parts that were made anew.
  assert.deepEqual(edit.repairedImportIds, edit.addedParts!.map((part) => part.meshImportId))
})

test('a body made of text or artwork becomes a part with its origin where those tools build around', () => {
  const textInfo = { text: 'A' } as EditorInstance['textInfo']
  const svgPart = { entryPath: '3D/logo.svg' } as EditorInstance['svgPart']
  for (const [record, origin] of [
    [{ textInfo }, [0, 0, 2]], [{ svgPart, svgOrigin: { x: 7, y: -1, z: 2 } }, [7, -1, 2]], [{}, [0, 0, 0]]
  ] as const) {
    const { instance, group } = drawnObject(1, [{ name: 'Body', boxes: [[0, 0, 4]], paint: { colorPaint: { 5: '8' } } }])
    Object.assign(instance, { parts: [], ...record })
    group.traverse((node) => { delete node.userData.partRef })
    const [body] = readObjectVolumes(sceneWith(instance), instance, group)!
    assert.deepEqual(body!.part.position.toArray(), origin)
    assert.deepEqual([body!.part.textInfo, body!.part.svgPart], ['textInfo' in record ? textInfo : undefined, 'svgPart' in record ? svgPart : undefined])
    // It stands where it stood, and its painting stays on its triangle.
    const box = new THREE.Box3().setFromArray(body!.part.soup).translate(body!.part.position)
    assert.deepEqual([box.min.toArray(), box.max.toArray()], [[-2, -2, 0], [2, 2, 4]])
    assert.deepEqual(body!.paint.colorPaint, { 5: '8' })
  }
})

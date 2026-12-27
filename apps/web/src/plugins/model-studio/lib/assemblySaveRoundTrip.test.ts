/** An assembled and a split object through the staging, the edit, the bake and the saved file. */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { sceneEditSchema } from '@printstream/shared'
import { installJsdomGlobals } from '../../../test-utils/jsdom'

const dom = installJsdomGlobals()
URL.createObjectURL = () => 'blob:mesh'
URL.revokeObjectURL = () => {}
const { bakeClientThreeMf } = await import('./clientThreeMfBake')
const { buildSceneEdit } = await import('./editorModel')
const { assembleObjects } = await import('./editorObjectAssembly')
const { planSplitToParts } = await import('./editorShellSplit')
const { createLocalImportStore } = await import('./localImportStore')
const { stageVolumes, writeVolumeList } = await import('./objectVolumes')
const { drawnObject, sceneWith } = await import('./objectScene.testkit')

after(() => dom.window.close())

type State = ReturnType<typeof sceneWith>
type Store = ReturnType<typeof createLocalImportStore>

/** Save the project and return its part list and the mesh text. */
async function save(state: State, store: Store) {
  const edit = buildSceneEdit(state)
  assert.equal(sceneEditSchema.safeParse(JSON.parse(JSON.stringify(edit))).success, true)
  const { bytes } = await bakeClientThreeMf(null, edit, await store.importsForBake())
  const entries = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, content]) => [name, strFromU8(content)]))
  const settings = entries['Metadata/model_settings.config']!
  const parts = [...settings.matchAll(/<part id="\d+" subtype="([^"]*)">([\s\S]*?)<\/part>/g)].map(([, subtype, body]) => {
    const value = (key: string) => new RegExp(`key="${key}" value="([^"]*)"`).exec(body!)?.[1]
    return [value('name'), subtype, value('extruder'), value('wall_loops')]
  })
  return { parts, objectCount: settings.match(/<object /g)?.length, model: Object.values(entries).join('\n') }
}

test('an assembled object is saved as one object whose parts keep name, kind, material, settings and painting', async () => {
  const lid = drawnObject(1, [
    { name: 'Lid', boxes: [[0, 0, 4]], filamentId: 2, paint: { supportPaint: { 3: '4' } } },
    { name: 'Hole', boxes: [[0, 0, 2]], subtype: 'negative_part' }
  ])
  const box = drawnObject(2, [{ name: 'Box', boxes: [[0, 0, 6]], filamentId: 1, paint: { colorPaint: { 5: '8' } } }], { position: new THREE.Vector3(30, 0, 0) })
  const state = sceneWith(lid.instance, box.instance)
  state.partProcessOverrides = { '1:0': { wall_loops: '5' } }
  const store = createLocalImportStore()
  const result = await assembleObjects({
    keys: [lid.instance.key, box.instance.key], plateIndex: 1, stateRef: { current: state }, importStore: store,
    groups: new Map([[lid.instance.key, lid.group], [box.instance.key, box.group]]), recordHistory: () => {}
  })

  const saved = await save(result!.state, store)
  assert.equal(saved.objectCount, 1)
  assert.deepEqual(saved.parts, [
    ['Lid', 'normal_part', '2', '5'],
    ['Box', 'normal_part', '1', undefined],
    ['Hole', 'negative_part', undefined, undefined]
  ])
  assert.equal(saved.model.match(/paint_supports="4"/g)?.length, 1)
  assert.equal(saved.model.match(/paint_color="8"/g)?.length, 1)
  store.dispose()
})

test('a split part is saved as its pieces, each with the painting it received', async () => {
  const store = createLocalImportStore()
  const { instance, group } = drawnObject(1, [{ name: 'Pair', boxes: [[0, 0, 4], [10, 0, 2]], filamentId: 1 }])
  const staged = await store.stageFile(new File([new Uint8Array(await (await stlOf(group)).arrayBuffer())], 'pair.stl'), 'part')
  // Saved here as an unsaved import, whose own mesh the split replaces.
  Object.assign(instance, { source: { kind: 'import', importId: staged.importId, meshUrl: '', replacedObjectId: -1 }, parts: [] })
  group.traverse((node) => { delete node.userData.partRef; if (node.userData.supportPaintPart) node.userData.supportPaintPart = { objectId: -1, componentObjectId: 0 } })
  const state = sceneWith(instance)
  state.seamPaint = { '-1:0': { 13: '8' } }

  const { entries } = planSplitToParts(state, instance, group)
  const importIds = await stageVolumes(store, entries.flatMap((entry) => 'create' in entry ? [entry.create] : []))
  const saved = await save(writeVolumeList(state, instance, entries, importIds).state, store)
  assert.deepEqual(saved.parts.map(([name]) => name), ['Object 1_1', 'Object 1_2'])
  assert.equal(saved.model.match(/paint_seam="8"/g)?.length, 1)
  store.dispose()
})

/** What the group shows, as the STL it would have been imported from. */
async function stlOf(group: THREE.Object3D): Promise<Blob> {
  const { collectWorldTriangles, triangleSoupToBinaryStl } = await import('./meshCut')
  return new Blob([triangleSoupToBinaryStl(collectWorldTriangles(group))])
}

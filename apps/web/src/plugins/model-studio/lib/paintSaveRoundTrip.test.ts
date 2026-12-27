/** Finely painted faces through the gesture, the staging, the edit, the bake and back. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { sceneEditSchema } from '@printstream/shared'
import { installJsdomGlobals } from '../../../test-utils/jsdom'
import type { PaintSource } from './paintReproject'

const dom = installJsdomGlobals()
URL.createObjectURL = () => 'blob:mesh'
URL.revokeObjectURL = () => {}
const { bakeClientThreeMf } = await import('./clientThreeMfBake')
const { addedPartHostId, buildSceneEdit, instanceFromStagedImport, seedEmptyEditorState, supportPaintKey } = await import('./editorModel')
const { stageCutHalf } = await import('./editorCutStaging')
const { createLocalImportStore } = await import('./localImportStore')
const { cutTriangleSoup } = await import('./meshCut')
const { withMeshPaint } = await import('./paintSources')
const { createCapsule3DCursor, encodePaintTree, isPaintTreeEmpty, paintTreeWithBrush } = await import('./trianglePaintTree')

test('a densely painted half in the highest material is saved and read back whole', async () => {
  const soup = new Float32Array(new THREE.BoxGeometry(200, 200, 200).translate(0, 0, 100).toNonIndexed().getAttribute('position').array)
  // Twenty long lines down one side, in the material whose codes are the longest.
  const colorPaint: Record<number, string> = {}
  for (let triangle = 0; triangle < soup.length / 9; triangle += 1) {
    const corner = (index: number) => ({ x: soup[triangle * 9 + index * 3]!, y: soup[triangle * 9 + index * 3 + 1]!, z: soup[triangle * 9 + index * 3 + 2]! })
    let tree = { kind: 'leaf' as const, state: 0 } as ReturnType<typeof paintTreeWithBrush>
    for (let line = 0; line < 20; line += 1) {
      const cursor = createCapsule3DCursor({ x: 100, y: -90 + line * 9, z: 5 }, { x: 100, y: -86 + line * 9, z: 195 }, 1, 0.2)
      tree = paintTreeWithBrush(tree, [corner(0), corner(1), corner(2)], cursor, 96)
    }
    if (!isPaintTreeEmpty(tree)) colorPaint[triangle] = encodePaintTree(tree)
  }
  const source: PaintSource = { soup, paint: { colorPaint }, filamentId: 1 }

  const store = createLocalImportStore()
  const { lower, lowerCapCount } = cutTriangleSoup(soup, 'z', 120.3)
  const half = await stageCutHalf(
    { soup: lower, capCount: lowerCapCount, suffix: 'lower', side: 'lower', orientation: 'keep' },
    { instanceName: 'Box', axis: 'z', offset: 120.3, connectors: [], helperVolumes: [], importStore: store, paint: { sources: [source], filamentId: 1 } }
  )
  const codes = half.paint.colorPaint!
  const longest = Math.max(...Object.values(codes).map((code) => code.length))
  assert.ok(longest > 200_000, `fixture: the longest code has ${longest} characters, which the old limit of 100,000 refused`)

  const instance = instanceFromStagedImport(half.import, store.meshUrl)
  let state = seedEmptyEditorState()
  state.plates[0]!.instances = [instance]
  state = withMeshPaint(state, supportPaintKey(addedPartHostId(instance)!, 0), half.paint)
  const edit = buildSceneEdit(state)
  assert.equal(sceneEditSchema.safeParse(JSON.parse(JSON.stringify(edit))).success, true, 'a request may carry it')

  const { bytes } = await bakeClientThreeMf(null, edit, await store.importsForBake())
  const model = Object.values(unzipSync(bytes)).map((entry) => strFromU8(entry)).find((text) => text.includes('paint_color='))!
  const saved: Record<number, string> = {}
  ;[...model.matchAll(/<triangle [^>]*>/g)].forEach(([tag], index) => {
    const code = /paint_color="([^"]*)"/.exec(tag)?.[1]
    if (code) saved[index] = code
  })
  assert.deepEqual(saved, codes)
  store.dispose()
  dom.window.close()
})

import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { rotorOf } from './editorGeometry'
import { addedPartPaintKey, type EditorAddedPart, type EditorState } from './lib/editorModel'
import { writeBackEditorObjectTransform } from './lib/editorObjectTransformWriteback'
import { createLocalImportStore } from './lib/localImportStore'
import { drawnObject, sceneWith } from './lib/objectScene.testkit'
import { watchPartHost } from './lib/partHostRest'

const dom = installJsdomGlobals()
const { cleanup, renderHook } = await import('@testing-library/react')
const { useEditorSvgPlacement } = await import('./useEditorSvgPlacement')

afterEach(cleanup)
after(() => dom.window.close())

const down = new THREE.Vector3(0, 0, -1)
const right = new THREE.Vector3(1, 0, 0)

/** A 20 mm cube held 2 mm up by artwork under it, and a linked copy of it beside it. */
function scene(scale = new THREE.Vector3(1, 1, 1), turn = 0) {
  const at = (key: string, x: number) => {
    const drawn = drawnObject(1, [{ name: 'Cube', boxes: [[0, 0, 20]] }], {
      key, position: new THREE.Vector3(x, 0, 2), scale, rotation: new THREE.Euler(0, 0, turn)
    })
    drawn.group.userData.instanceKey = key
    return drawn
  }
  const [first, copy] = [at('first', 0), at('copy', 100)]
  const soup = Float32Array.from(new THREE.BoxGeometry(10, 6, 2).toNonIndexed().getAttribute('position').array)
  const part = {
    key: 'logo', importId: 'before', subtype: 'normal_part', name: 'Logo', soup,
    position: new THREE.Vector3(0, 0, -1), rotation: new THREE.Euler(Math.PI, 0, 0), scale: new THREE.Vector3(1, 1, 1),
    svgPart: { entryPath: '3D/logo.svg', fileName: 'logo.svg', pieceIndex: 0, widthMm: 10, thickness: 2, includeBackground: false }
  } as unknown as EditorAddedPart
  const meshes = [first, copy].map(({ group }) => {
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(soup.slice(), 3))
    const mesh = new THREE.Mesh(geometry)
    mesh.userData.addedPartKey = part.key
    mesh.position.copy(part.position)
    mesh.rotation.copy(part.rotation)
    rotorOf(group).add(mesh)
    group.updateMatrixWorld(true)
    return mesh
  })

  const state: EditorState = sceneWith(first.instance, copy.instance)
  state.addedParts = { 1: [part] }
  state.colorPaint = { [addedPartPaintKey('before')]: { 0: '8' } } as EditorState['colorPaint']
  const importStore = createLocalImportStore()
  const groupByKey = new Map([['first', first.group], ['copy', copy.group]])
  const { placeArtworkAt, endArtworkDrag } = renderHook(() => useEditorSvgPlacement({
    artworkRef: { current: { hostId: 1, entryPath: '3D/logo.svg' } },
    stateRef: { current: state },
    selectedKeyRef: { current: 'first' },
    groupByKeyRef: { current: groupByKey },
    activePlateRef: { current: state.plates[0] },
    importStore,
    refreshAddedPartMeshes: () => {},
    watchPartHost: (node, change) => watchPartHost({
      state, groupByKey, writeBackGroupTransform: (group) => writeBackEditorObjectTransform(state, group)
    }, node, change)
  })).result.current
  const heights = () => [first.instance, copy.instance].map((instance) => Math.round(instance.position.z * 1000) / 1000 + 0)
  return { part, meshes, state, importStore, placeArtworkAt, endArtworkDrag, heights }
}

test('an object that stood on its artwork is back on the bed when the artwork is let go elsewhere', () => {
  const { placeArtworkAt, endArtworkDrag, heights, importStore, part } = scene()
  placeArtworkAt(new THREE.Vector3(0, 0, 2), down, 'start')
  endArtworkDrag()
  assert.deepEqual(heights(), [2, 2], 'a press alone changes nothing')

  placeArtworkAt(new THREE.Vector3(0, 0, 2), down, 'start')
  placeArtworkAt(new THREE.Vector3(10, 0, 12), right, 'move')
  assert.deepEqual(heights(), [2, 2], 'not while it is held')
  endArtworkDrag()
  assert.deepEqual(heights(), [0, 0], 'and so is its copy')
  assert.equal(part.importId, 'before', 'the mesh did not change')
  importStore.dispose()
})

test('a piece that had to be slanted has its own mesh, with its painting, as soon as it is let go', async () => {
  const { placeArtworkAt, endArtworkDrag, importStore, part, meshes, state } = scene(new THREE.Vector3(2, 1, 1), Math.PI / 5)
  const before = part.soup
  placeArtworkAt(new THREE.Vector3(0, 0, 2), down, 'start')
  placeArtworkAt(new THREE.Vector3(20, 0, 12), right.clone().add(new THREE.Vector3(0, 0.4, 0.3)).normalize(), 'move')
  endArtworkDrag()

  assert.notEqual(part.soup, before, 'this drag needs a slant')
  const [staged] = await importStore.importsForBake()
  assert.equal(part.importId, staged!.importId)
  assert.equal(staged!.mesh.indices.length / 3, 12)
  assert.deepEqual(state.colorPaint?.[addedPartPaintKey(part.importId)], { 0: '8' })
  for (const mesh of meshes) assert.deepEqual([...mesh.geometry.getAttribute('position').array], [...part.soup!], 'shown on every copy')
  importStore.dispose()
})

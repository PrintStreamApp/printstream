import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { printableMeshBox } from './editorGeometry'
import { chooseOrientation } from './lib/autoOrient'
import { convexHullMesh } from './lib/autoOrientJob'
import { buildWorldTriangleSoup, weldTriangleSoup } from './lib/autoOrientMesh'
import { collectPrintedParts } from './lib/autoOrientScene'
import { rotationMatrix, teeSoup, transformSoup } from './lib/autoOrientTestShapes.testkit'
import { INHERITED_PLATE_SETTINGS, type EditorPlate, type EditorState } from './lib/editorModel'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorObjectPlacement } = await import('./useEditorObjectPlacement')
const { toast } = await import('../../lib/toast')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

/** An object as the editor builds it: placement and scale outside, rotation on an inner node. */
function editorObject(geometry: THREE.BufferGeometry, aid?: THREE.Mesh): THREE.Group {
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)
  rotor.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()))
  if (aid) rotor.add(aid)
  return group
}

/** The upright T from the scoring tests as scene geometry. */
function uprightTee(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  const soup = transformSoup(teeSoup(), rotationMatrix([1, 0, 0], Math.PI / 2))
  geometry.setAttribute('position', new THREE.BufferAttribute(soup, 3))
  return geometry
}

function autoOrientFixture(groups: Map<string, THREE.Group>, options: { coolingDirection?: -1 | 0 | 1; skipped?: string[]; nothingSelected?: boolean } = {}) {
  const plate: EditorPlate = {
    index: 1, plateId: 1, sourcePlateIndex: null, name: null,
    ...INHERITED_PLATE_SETTINGS,
    locked: false,
    bed: { minX: 0, maxX: 200, minY: 0, maxY: 200, maxZ: 200, excludeAreas: [] },
    instances: [...groups.keys()].map((key) => ({ key, printable: !options.skipped?.includes(key) }) as EditorPlate['instances'][number]), primeTower: null
  }
  const keyOf = (group: THREE.Object3D) => [...groups].find(([, value]) => value === group)?.[0]
  const events: string[] = []
  const asked: string[] = []
  const projectRevisionRef = { current: 0 }
  const autoOrientOptionsFor = (key: string) => {
    asked.push(key)
    return { coolingDirection: options.coolingDirection ?? 0 }
  }
  const view = renderHook(() => useEditorObjectPlacement({
    selectedKey: [...groups.keys()][0]!,
    selectedKeyRef: { current: [...groups.keys()][0]! },
    allSelectedKeysRef: { current: () => (options.nothingSelected ? [] : [...groups.keys()]) },
    activePlateIndex: 1,
    stateRef: { current: { plates: [plate] } as EditorState },
    projectRevisionRef,
    groupByKeyRef: { current: groups },
    recordHistory: () => events.push('history'),
    writeBackGroupTransform: (group) => events.push(`write:${keyOf(group)}`),
    syncSelectedTransform: (group) => events.push(`sync:${keyOf(group)}`),
    regenerateActivePlateThumbnail: () => events.push('thumbnail'),
    autoOrientOptionsFor
  }))
  return { ...view, events, asked, plate, projectRevisionRef }
}

/** Start Auto-orient and wait for its answer to be applied. */
async function autoOrient(fixture: ReturnType<typeof autoOrientFixture>, meanwhile?: () => void): Promise<void> {
  await act(async () => {
    fixture.result.current.handleAutoOrient()
    meanwhile?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

/** What the scoring makes of the object as it now stands in the scene. */
function scoreInScene(group: THREE.Group) {
  const mesh = weldTriangleSoup(buildWorldTriangleSoup(collectPrintedParts(group)))
  return chooseOrientation(mesh, convexHullMesh(mesh.vertices))!
}

function toastMessages(): string[] {
  let messages: string[] = []
  toast.subscribe((entries) => { messages = entries.map((entry) => String(entry.message)) })()
  return messages
}

test('every selected object that needs turning is turned in one undo step, in place', async () => {
  const plateOnEdge = editorObject(new THREE.BoxGeometry(40, 2, 40))
  plateOnEdge.position.set(60, 80, 20)
  const cube = editorObject(new THREE.BoxGeometry(10, 10, 10))
  cube.position.set(120, 80, 5)
  const fixture = autoOrientFixture(new Map([['plate', plateOnEdge], ['cube', cube]]))

  await autoOrient(fixture)

  // The cube already scores best as it stands, so only the plate is written, under one checkpoint.
  assert.deepEqual(fixture.events, ['history', 'write:plate', 'sync:plate', 'thumbnail'])
  assert.deepEqual(fixture.asked, ['plate', 'cube'])
  const box = printableMeshBox(plateOnEdge)
  assert.ok(Math.abs(box.min.z) < 1e-6 && Math.abs(box.max.z - 2) < 1e-6, 'lying flat on the bed')
  assert.ok(Math.abs((box.min.x + box.max.x) / 2 - 60) < 1e-6 && Math.abs((box.min.y + box.max.y) / 2 - 80) < 1e-6, 'where it stood')
  assert.deepEqual(cube.position.toArray(), [120, 80, 5])
})

test('an object already in its best orientation is left alone and says so', async () => {
  const cube = editorObject(new THREE.BoxGeometry(10, 10, 10))
  const fixture = autoOrientFixture(new Map([['cube', cube]]))
  await autoOrient(fixture)
  assert.deepEqual(fixture.events, [])
  assert.equal(toastMessages().length, 1)
})

test('a mirrored, unevenly scaled object lands on the face the scoring chose', async () => {
  // The turn is applied in front of the object's scale, to the shape that was scored. Scored again where it landed, the object must already be at its best: nothing overhangs
  // and the T-shaped face (600 mm2 unscaled) is on the bed.
  const tee = editorObject(uprightTee())
  tee.scale.set(-1.5, 1, 0.5)
  tee.rotation.z = 0.3
  tee.position.set(50, 50, 0)
  const fixture = autoOrientFixture(new Map([['tee', tee]]))
  assert.ok(scoreInScene(tee).candidates[0]!.overhang > 100, 'starts with its arms overhanging')

  await autoOrient(fixture)

  assert.equal(fixture.events[0], 'history')
  const landed = scoreInScene(tee)
  assert.deepEqual(landed.up, [0, 0, 1], 'pressing it again would change nothing')
  assert.equal(landed.candidates[0]!.overhang, 0)
  assert.ok(landed.candidates[0]!.bottom > 600, `the large face is down, got ${landed.candidates[0]!.bottom}`)
  assert.ok(Math.abs(printableMeshBox(tee).min.z) < 1e-6)
})

test('an upside-down object is turned over about X, as in Bambu Studio', async () => {
  // A cone on its point. Any horizontal axis would stand it on its base; which one decides where
  // its front ends up, and the engine's `--orient 1` flips about X.
  const cone = editorObject(new THREE.ConeGeometry(10, 20, 48).rotateX(-Math.PI / 2))
  const fixture = autoOrientFixture(new Map([['cone', cone]]))
  await autoOrient(fixture)
  const rotation = cone.userData.rotor.quaternion as THREE.Quaternion
  assert.ok(Math.abs(Math.abs(rotation.x) - 1) < 1e-9, 'a half turn about X')
  assert.ok(Math.abs(printableMeshBox(cone).min.z) < 1e-6)
})

test('modifiers and negative parts do not decide the orientation', async () => {
  // A helper volume shaped like a wall on edge, attached to a cube. Counted, it would tip the
  // object onto the wall's large face; the cube alone is already at its best.
  const wall = new THREE.Mesh(new THREE.BoxGeometry(60, 2, 60), new THREE.MeshBasicMaterial())
  wall.userData.isHelperVolume = true
  const cube = editorObject(new THREE.BoxGeometry(10, 10, 10), wall)
  const fixture = autoOrientFixture(new Map([['cube', cube]]))
  await autoOrient(fixture)
  assert.deepEqual(fixture.events, [])
})

test('an object the user moved while it was being scored keeps what they did', async () => {
  const plateOnEdge = editorObject(new THREE.BoxGeometry(40, 2, 40))
  const fixture = autoOrientFixture(new Map([['plate', plateOnEdge]]))
  await autoOrient(fixture, () => { plateOnEdge.position.x += 5 })
  assert.deepEqual(fixture.events, [])
  assert.equal(plateOnEdge.position.x, 5)
  assert.ok(toastMessages().some((message) => message.startsWith('The project changed')), 'and is told')
})

test('an answer is dropped when anything in the project changed, not only the object itself', async () => {
  const plateOnEdge = editorObject(new THREE.BoxGeometry(40, 2, 40))
  const fixture = autoOrientFixture(new Map([['plate', plateOnEdge]]))
  await autoOrient(fixture, () => { fixture.projectRevisionRef.current += 1 })
  assert.deepEqual(fixture.events, [])
  assert.ok(toastMessages().some((message) => message.startsWith('The project changed')))
})

test('a plate locked while the scoring ran still refuses', async () => {
  const plateOnEdge = editorObject(new THREE.BoxGeometry(40, 2, 40))
  const fixture = autoOrientFixture(new Map([['plate', plateOnEdge]]))
  await autoOrient(fixture, () => { fixture.plate.locked = true })
  assert.deepEqual(fixture.events, [])
})

/** The post-and-bracket model from the scoring tests: its only fan-range overhang faces +Y. */
function postAndBracket(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  const bracket = [-5, 5, 14, 5, 15, 24, 5, 5, 14, -5, 5, 14, -5, 15, 24, 5, 15, 24]
  const base = new THREE.BoxGeometry(40, 40, 4).translate(0, 0, 2).toNonIndexed()
  const post = new THREE.BoxGeometry(10, 10, 20).translate(0, 0, 14).toNonIndexed()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    ...base.getAttribute('position').array, ...post.getAttribute('position').array, ...bracket
  ]), 3))
  return geometry
}

/** Which way the bracket's underside faces in the world, level with the bed. */
function bracketFacing(model: THREE.Group): THREE.Vector3 {
  model.updateMatrixWorld(true)
  const mesh = model.userData.rotor.children[0] as THREE.Mesh
  const facing = new THREE.Vector3(0, 1, -1).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld))
  return facing.setZ(0).normalize()
}

test('the fan side from the project settings reaches the scoring', async () => {
  // A left fan blows from -X, so the bracket is turned a quarter turn about Z to face it.
  const model = editorObject(postAndBracket())
  const fixture = autoOrientFixture(new Map([['model', model]]), { coolingDirection: -1 })
  await autoOrient(fixture)
  assert.ok(bracketFacing(model).distanceTo(new THREE.Vector3(-1, 0, 0)) < 1e-6, 'the bracket faces the fan')
})

test('a mirrored object is still turned towards the fan, not away from it', async () => {
  // The turn is applied in front of the object's scale, so a mirror does not reverse it.
  for (const scale of [[-1, 1, 1], [1, -1, 1], [-1, -1, 1]] as const) {
    const model = editorObject(postAndBracket())
    model.scale.set(scale[0], scale[1], scale[2])
    const fixture = autoOrientFixture(new Map([['model', model]]), { coolingDirection: -1 })
    await autoOrient(fixture)
    assert.ok(bracketFacing(model).distanceTo(new THREE.Vector3(-1, 0, 0)) < 1e-6, `scale ${scale.join(' ')}`)
    cleanup()
  }
})

test('with nothing selected the whole plate is oriented, and a model that is not printed is left out', async () => {
  const onEdge = () => {
    const group = editorObject(new THREE.BoxGeometry(40, 2, 40))
    group.position.z = 20
    return group
  }
  const fixture = autoOrientFixture(new Map([['printed', onEdge()], ['skipped', onEdge()]]), { nothingSelected: true, skipped: ['skipped'] })
  await autoOrient(fixture)
  assert.deepEqual(fixture.asked, ['printed'])
  assert.deepEqual(fixture.events.filter((event) => event.startsWith('write')), ['write:printed'])
})

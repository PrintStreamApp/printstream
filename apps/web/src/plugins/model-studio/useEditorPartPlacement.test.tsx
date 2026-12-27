import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { printableMeshBox } from './editorGeometry'
import { buildSceneEdit, type EditorAddedPart, type EditorInstance, type EditorState } from './lib/editorModel'
import { partCentreOnPlate, partPose } from './lib/partNodes'
import { writeBackEditorObjectTransform } from './lib/editorObjectTransformWriteback'
import { watchPartHost, type PartChange } from './lib/partHostRest'
import type { PartMember } from './lib/selectionModel'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { boxInstance, emptyPlate } = await import('./editorSession.testkit')
const { useEditorPartPlacement } = await import('./useEditorPartPlacement')
const { useEditorManualTransforms } = await import('./useEditorManualTransforms')
const { computeEditorSelectedTransform } = await import('./lib/editorSelectedTransform')

afterEach(cleanup)
after(() => dom.window.close())

const BAKED: PartMember = { kind: 'baked', partIndex: 0 }
const ADDED: PartMember = { kind: 'added', key: 'logo' }

/** A model turned by 90 degrees and doubled, with one part of the file and one added volume. */
function fixture(answer: string | null = null) {
  const instance: EditorInstance = boxInstance('m', 120, 100, { scale: new THREE.Vector3(2, 2, 2), rotation: new THREE.Euler(0, 0, Math.PI / 2) })
  const added = {
    key: 'logo', name: 'Logo', subtype: 'normal_part', importId: 'imp', filamentId: 1,
    position: new THREE.Vector3(5, 0, 8), rotation: new THREE.Euler(0, 0, 0.4), scale: new THREE.Vector3(1, 2, 1)
  } as unknown as EditorAddedPart
  const state = { plates: [emptyPlate(1, [instance])], addedParts: { [instance.objectId]: [added] } } as unknown as EditorState
  const stateRef = { current: state as EditorState | null }

  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData = { rotor, instanceKey: 'm' }
  group.add(rotor)
  // The lower part reaches from 2 to 4 mm above the origin, doubled, so the model stands on the bed.
  group.position.set(120, 100, -4)
  instance.position.z = -4
  group.scale.setScalar(2)
  rotor.rotation.z = Math.PI / 2
  const baked = new THREE.Group()
  baked.userData.partRef = { componentObjectId: 1, partIndex: 0 }
  const bakedMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 4, 2).translate(1, 2, 3), new THREE.MeshBasicMaterial())
  bakedMesh.position.x = 3
  baked.add(bakedMesh)
  const logo = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 1), new THREE.MeshBasicMaterial())
  logo.userData.addedPartKey = 'logo'
  logo.position.copy(added.position)
  logo.rotation.copy(added.rotation)
  logo.scale.copy(added.scale)
  rotor.add(baked, logo)

  let steps = 0
  const groups = { current: new Map([['m', group]]) }
  const shared = {
    recordHistory: () => { steps += 1 },
    watchPartHost: (part: THREE.Object3D, change: PartChange) => watchPartHost({
      state: stateRef.current, groupByKey: groups.current, writeBackGroupTransform: (host) => writeBackEditorObjectTransform(stateRef.current, host)
    }, part, change)
  }
  const menu = renderHook(() => useEditorPartPlacement({
    ...shared, stateRef, activePlateIndex: 1, groupByKeyRef: groups, afterPlacement: () => {},
    setState: (next) => { stateRef.current = typeof next === 'function' ? next(stateRef.current) : next },
    promptText: async () => answer
  })).result.current
  const fields = (node: THREE.Object3D, member: PartMember) => {
    const written: THREE.Object3D[] = []
    const { current } = renderHook(() => useEditorManualTransforms({
      ...shared, selectedKeyRef: { current: 'm' }, groupByKeyRef: groups,
      gizmoPartRef: { current: { objectId: instance.objectId, member } }, uniformScale: false, scaleCoordinates: 'world',
      writeBackPart: (part) => written.push(part), syncSelectedTransform: () => {}, regenerateActivePlateThumbnail: () => {},
      selectedGroups: () => [group], changeSelection: () => assert.fail('the object changed'), nudgeSelection: () => assert.fail('the object moved')
    })).result
    return { current, read: () => computeEditorSelectedTransform(node, { withSize: true })!, written }
  }
  return { stateRef, instance, group, baked, logo, menu, fields, get steps() { return steps } }
}

const near = (actual: number, expected: number) => Math.abs(actual - expected) < 1e-4

test('a part shows and takes its position on the plate, and what is shown typed again is no edit', () => {
  for (const pick of ['baked', 'logo'] as const) {
    const scene = fixture()
    const node = scene[pick]
    const { current, read, written } = scene.fields(node, pick === 'baked' ? BAKED : ADDED)
    const before = partCentreOnPlate(node)!
    const shown = read()
    assert.ok(near(shown.position.x, before.x) && shown.position.x > 100, `${pick} stands at ${shown.position.x}`)

    act(() => {
      for (const axis of ['x', 'y', 'z'] as const) {
        current.applyManualPosition(axis, Math.round(shown.position[axis] * 100) / 100)
        current.applyManualRotation(axis, Math.round(shown.rotationDeg[axis] * 100) / 100)
        current.applyManualScale(axis, Math.round(shown.scalePct[axis] * 100) / 100)
        current.applyManualSize(axis, Math.round(shown.sizeMm![axis] * 100) / 100)
      }
    })
    assert.deepEqual([scene.steps, written.length], [0, 0], pick)

    act(() => current.applyManualPosition('x', shown.position.x + 5))
    const moved = partCentreOnPlate(node)!
    assert.ok(near(moved.x, before.x + 5) && near(moved.y, before.y) && near(moved.z, before.z), `${pick}: ${moved.toArray()}`)
    act(() => current.applyManualSize('x', 30))
    act(() => current.rotateTransformZ(0.5))
    const held = partCentreOnPlate(node)!
    assert.ok(near(held.x, moved.x) && near(held.y, moved.y), `${pick} scales and turns about its middle`)
    assert.ok(near(read().sizeMm!.x, 30))
    assert.equal(scene.steps, 3)
    cleanup()
  }
})

test('mirror and the resets act about the middle of the part, one undo step each, and are saved', () => {
  const scene = fixture()
  const { objectId } = scene.instance
  for (const [node, member] of [[scene.baked, BAKED], [scene.logo, ADDED]] as const) {
    const before = partCentreOnPlate(node)!
    for (const edit of [
      () => scene.menu.mirrorParts(objectId, [member], 'x'),
      () => scene.menu.resetPart(objectId, member, 'rotation'),
      () => scene.menu.resetPart(objectId, member, 'scale')
    ]) {
      act(edit)
      assert.ok(partCentreOnPlate(node)!.distanceTo(before) < 1e-4)
    }
    const { rotation, scale } = partPose(node)!
    const turnAndScale = [rotation.x, rotation.y, rotation.z, ...scale.toArray()].map((value) => Math.round(value * 1e6) / 1e6 + 0)
    assert.deepEqual(turnAndScale, [0, 0, 0, 1, 1, 1])
  }
  assert.equal(scene.steps, 6)

  const middles = () => [scene.baked, scene.logo].map((node) => partCentreOnPlate(node)!.x)
  const [first, second] = middles()
  act(() => scene.menu.mirrorParts(objectId, [BAKED, ADDED], 'x'))
  const mirrored = middles()
  assert.ok(near(mirrored[0]!, second!) && near(mirrored[1]!, first!), 'several parts change sides')
  assert.ok(partPose(scene.logo)!.scale.toArray().reduce((product, value) => product * value) < 0)
  assert.equal(buildSceneEdit(scene.stateRef.current!).partTransforms?.length, 1)
})

test('a renamed part keeps its name on every copy and in the saved edit', async () => {
  const scene = fixture('  Lid ')
  const { objectId } = scene.instance
  await act(() => scene.menu.renamePart(objectId, BAKED))
  await act(() => scene.menu.renamePart(objectId, ADDED))
  const state = scene.stateRef.current!
  assert.equal(state.plates[0]!.instances[0]!.parts[0]!.name, 'Lid')
  assert.equal(state.addedParts![objectId]![0]!.name, 'Lid')
  const edit = buildSceneEdit(state)
  assert.deepEqual(edit.partNames, [{ objectId, partIndex: 0, name: 'Lid' }])
  assert.equal(edit.importPartNames, undefined)
})

test('a part that is typed or mirrored away from the bed takes its object back down, in the same undo step', () => {
  const lowest = (scene: ReturnType<typeof fixture>) => printableMeshBox(scene.group).min.z
  const typed = fixture()
  // The logo is the lower of the two once the other part is far above it.
  const { current } = typed.fields(typed.baked, BAKED)
  act(() => current.applyManualPosition('z', 100))
  assert.ok(near(lowest(typed), 0), `floats at ${lowest(typed)}`)
  assert.equal(typed.steps, 1)
  assert.equal(typed.instance.position.z, typed.group.position.z, 'and is saved like that')

  const turned = fixture()
  act(() => turned.menu.mirrorParts(turned.instance.objectId, [BAKED, ADDED], 'z'))
  assert.ok(near(lowest(turned), 0))
  assert.equal(turned.steps, 1)
})

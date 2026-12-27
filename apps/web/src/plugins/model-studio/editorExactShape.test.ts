/**
 * No ordinary move or turn changes a model's shape.
 *
 * The models here are stretched along one direction and stand at another, which position, scale and
 * rotation cannot describe: one as BambuStudio saves it (an exact matrix), and one that only the
 * editor's own scale has stretched, which a turn inside that scale used to reshape. Every gesture
 * runs through the real hooks and the viewport's real drag controllers, and is compared by the
 * lengths and angles of the model's own axes.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import {
  boxInstance, boxOf, cleanup, dom, editorSession, emptyPlate, shapeOf, stretchedThenTurned, toast, type EditorSession
} from './editorSession.testkit'
import type { EditorInstance } from './lib/editorModel'

const { duplicateInstance } = await import('./lib/editorModel')
const { computeEditorSelectedTransform } = await import('./lib/editorSelectedTransform')
const { shownScale } = await import('./lib/editorObjectPose')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

const SIZE = [40, 30, 15] as const
/** Stretched to three times its height and then tipped, as BambuStudio writes it. */
const studioModel = (key = 'm', x = 100, y = 100) => stretchedThenTurned(key, x, y, new THREE.Vector3(1, 1, 3), new THREE.Euler(0.7, 0.3, 0.2))
/** Scaled unevenly with the editor's own scale, and turned in ways only the rotor holds. */
const editorModel = () => boxInstance('m', 100, 100, { scale: new THREE.Vector3(1, 2, 0.5), rotation: new THREE.Euler(0, 0, 0.4) })

function sessionWith(instance: EditorInstance, others: EditorInstance[] = []): EditorSession {
  const sizes = Object.fromEntries([instance, ...others].map((entry) => [entry.key, SIZE]))
  return editorSession([emptyPlate(1, [instance, ...others]), emptyPlate(2, [])], { sizes, selection: [instance.key] })
}

const modelIn = (session: EditorSession, key = 'm'): EditorInstance =>
  session.plates.flatMap((plate) => plate.instances).find((instance) => instance.key === key)!
/** The linear part of an exact matrix: everything but where the model stands. */
const linearPart = (instance: EditorInstance): number[] | undefined => instance.exactMatrix?.slice(0, 9)
const shownIn = (session: EditorSession) => computeEditorSelectedTransform(session.liveGroup('m'))!
const near = (actual: number, expected: number, within = 1e-6): boolean => Math.abs(actual - expected) < within

/** One undo takes the session back exactly, and there was only that one step. */
async function assertOneStep(session: EditorSession, before: string, name: string): Promise<void> {
  assert.ok(session.current.history.canUndo, `${name}: no undo step`)
  await session.run(() => session.current.history.undo())
  assert.equal(JSON.stringify(session.plates), before, `${name}: undo does not restore it`)
  assert.equal(session.current.history.canUndo, false, `${name}: more than one step`)
}

const quarter = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.6)

test('a press without a move changes nothing at all, on the body and on every gizmo', async () => {
  const session = sessionWith(studioModel())
  const before = JSON.stringify(session.plates)
  const revision = session.current.history.projectRevisionRef.current
  session.dragBody('m')
  for (const mode of ['translate', 'rotate', 'scale'] as const) {
    session.dragGizmo(mode)
    // The controls also report a pointer move that came back to where it began.
    session.dragGizmo(mode, () => {})
  }
  assert.equal(JSON.stringify(session.plates), before)
  assert.equal(session.current.history.projectRevisionRef.current, revision)
  assert.equal(session.current.history.hasUnsavedChanges, false)
})

test('every way to move a model keeps its exact matrix and is one undo step', async () => {
  const moves: Record<string, (session: EditorSession) => void> = {
    'body drag': (session) => session.dragBody('m', [10, 5], [22, -8]),
    'move gizmo': (session) => session.dragGizmo('translate', (proxy) => { proxy.position.x += 12 }, (proxy) => { proxy.position.x += 3 }),
    nudge: (session) => session.current.placement.nudgeSelection(1, -10),
    centre: (session) => session.current.placement.centerSelectionOnPlate(),
    'drop to bed': (session) => session.current.placement.handleDropToBed(),
    'position field': (session) => session.current.manual.applyManualPosition('x', 60)
  }
  for (const [name, move] of Object.entries(moves)) {
    const instance = studioModel()
    // Lifted, so that dropping it is a move as well.
    instance.position.z += 9
    instance.exactMatrix![11]! += 9
    const session = sessionWith(instance)
    const before = JSON.stringify(session.plates)
    const linear = linearPart(instance)

    await session.run(() => move(session))
    assert.notEqual(JSON.stringify(session.plates), before, `${name} moved it`)
    const moved = modelIn(session)
    assert.deepEqual(linearPart(moved), linear, `${name}: the matrix is another one`)
    assert.deepEqual(moved.exactMatrix!.slice(9), moved.position.toArray(), `${name}: matrix and position disagree`)
    await assertOneStep(session, before, name)
    cleanup()
  }
})

test('aligning, copying and changing plate keep the exact matrix', async () => {
  const session = sessionWith(studioModel(), [studioModel('n', 180, 150)])
  const linear = linearPart(modelIn(session))
  await session.run(() => session.current.setSelection(['m', 'n']))
  await session.run(() => session.current.placement.applyAlignDistribute({ id: 'front', label: () => 'Front', axis: 'y', mode: 'min' }))
  assert.ok(near(boxOf(session, modelIn(session)).min.y, boxOf(session, modelIn(session, 'n')).min.y))
  assert.deepEqual([linearPart(modelIn(session)), linearPart(modelIn(session, 'n'))], [linear, linear])

  const copy = duplicateInstance(modelIn(session))
  await session.run(() => session.current.actions.handlePasteInstances([copy]))
  await session.run(() => session.current.actions.handleMoveToPlate('m', 2))
  const [moved] = session.plates[1]!.instances
  for (const instance of [modelIn(session, copy.key), moved!]) {
    assert.deepEqual(linearPart(instance), linear)
    // The matrix is what is drawn and saved, so it has to stand where the position says.
    assert.deepEqual(instance.exactMatrix!.slice(9), instance.position.toArray())
  }
})

test('turning a model in any way keeps its shape, whether its file or the editor stretched it', async () => {
  const turns: Record<string, (session: EditorSession) => void> = {
    'rotate gizmo': (session) => session.dragGizmo('rotate', (proxy) => { proxy.quaternion.copy(quarter) }, (proxy) => { proxy.quaternion.multiply(quarter) }),
    'rotation field': (session) => session.current.manual.applyManualRotation('y', 35),
    'rotate key': (session) => session.current.manual.rotateTransformZ(Math.PI / 2 - 0.2),
    'reset rotation': (session) => session.current.manual.resetRotation()
  }
  for (const [kind, make] of [['from Studio', () => studioModel()], ['scaled here', editorModel]] as const) {
    for (const [name, turn] of Object.entries(turns)) {
      const session = sessionWith(make())
      const before = JSON.stringify(session.plates)
      const shape = shapeOf(session, modelIn(session))
      await session.run(() => turn(session))
      assert.notEqual(JSON.stringify(session.plates), before, `${name} turned it`)
      shapeOf(session, modelIn(session)).forEach((value, index) => {
        assert.ok(near(value, shape[index]!, 1e-4), `${name}, ${kind}: the model is another shape now`)
      })
      assert.ok(near(boxOf(session, modelIn(session)).min.z, 0, 1e-4), `${name}, ${kind}: rests on the bed`)
      await assertOneStep(session, before, `${name}, ${kind}`)
      cleanup()
    }
  }
})

test('a gizmo turn goes the way the gizmo goes, for a mirrored model too', async () => {
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 6)
  for (const scale of [[1, 1, 1], [-1, 1, 1], [-2, 1, 0.5]] as const) {
    const session = sessionWith(boxInstance('m', 100, 100, { scale: new THREE.Vector3(...scale), rotation: new THREE.Euler(0, 0, 0.3) }))
    /** Where the model's own X axis points on the bed, in degrees. */
    const heading = () => {
      const group = session.groupFor(modelIn(session))
      group.updateMatrixWorld(true)
      const axis = new THREE.Vector3(1, 0, 0).transformDirection((group.userData.rotor as THREE.Group).matrixWorld)
      return THREE.MathUtils.radToDeg(Math.atan2(axis.y, axis.x))
    }
    const before = heading()
    await session.run(() => session.dragGizmo('rotate', (proxy) => { proxy.quaternion.copy(turn) }))
    assert.ok(near(((heading() - before) % 360 + 360) % 360, 30), `scale ${scale.join(' ')}: turned by ${heading() - before}`)
    cleanup()
  }
})

test('several models turn together as one body, each in its own shape', async () => {
  const session = sessionWith(studioModel(), [boxInstance('n', 180, 100, { scale: new THREE.Vector3(1, 2, 1) })])
  await session.run(() => session.current.setSelection(['m', 'n']))
  const shapes = ['m', 'n'].map((key) => shapeOf(session, modelIn(session, key)))
  const distance = () => modelIn(session).position.distanceTo(modelIn(session, 'n').position)
  const before = JSON.stringify(session.plates)
  const apart = Math.hypot(modelIn(session).position.x - 180, modelIn(session).position.y - 100)
  await session.run(() => session.dragGizmo('rotate', (proxy) => { proxy.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.5) }))
  assert.ok(distance() >= apart - 1e-6)
  for (const [index, key] of ['m', 'n'].entries()) {
    shapeOf(session, modelIn(session, key)).forEach((value, at) => assert.ok(near(value, shapes[index]![at]!, 1e-4), key))
  }
  await assertOneStep(session, before, 'turning two')
})

test('scaling an exact model stretches it along the bed, like any other model here, and keeps the matrix', async () => {
  const session = sessionWith(studioModel())
  const before = JSON.stringify(session.plates)
  const size = boxOf(session, modelIn(session)).getSize(new THREE.Vector3())
  await session.run(() => session.dragGizmo('scale', (proxy) => { proxy.scale.set(1.2, 1, 1) }, (proxy) => { proxy.scale.set(1.5, 1, 1) }))
  const scaled = boxOf(session, modelIn(session)).getSize(new THREE.Vector3())
  assert.ok(near(scaled.x, size.x * 1.5, 1e-4) && near(scaled.y, size.y, 1e-4) && near(scaled.z, size.z, 1e-4), scaled.toArray().join(' '))
  assert.ok(modelIn(session).exactMatrix)
  await assertOneStep(session, before, 'scale gizmo')

  await session.run(() => session.current.manual.applyManualScale('z', 120))
  assert.ok(modelIn(session).exactMatrix)
  assert.ok(near(shownIn(session).scalePct.z, 120))
})

test('taking the scale off is what ends an exact matrix, in one step that undo takes back', async () => {
  const session = sessionWith(studioModel())
  const before = JSON.stringify(session.plates)
  const rotation = shownIn(session).rotationDeg
  await session.run(() => session.current.manual.resetScale())
  const plain = modelIn(session)
  assert.equal(plain.exactMatrix, undefined)
  assert.deepEqual(plain.scale.toArray(), [1, 1, 1])
  assert.deepEqual(shapeOf(session, plain), [1, 0, 0, 0, 1, 0, 0, 0, 1])
  assert.ok(near(shownIn(session).rotationDeg.x, rotation.x) && near(shownIn(session).rotationDeg.y, rotation.y), 'it still faces the same way')
  await assertOneStep(session, before, 'reset scale')
})

test('typed angles are shown as typed on a mirrored model, whichever way it is mirrored', async () => {
  for (const scale of [[-2, 1, 0.5], [1, -2, 0.5], [1, 2, -0.5], [-1, -2, -0.5]] as const) {
    const label = scale.join(' ')
    const session = sessionWith(boxInstance('m', 100, 100, { scale: new THREE.Vector3(...scale), rotation: new THREE.Euler(0, 0, 0.3) }))
    const shape = shapeOf(session, modelIn(session))
    await session.run(() => session.current.manual.applyManualRotation('x', 25))
    await session.run(() => session.current.manual.applyManualRotation('y', -40))
    assert.ok(modelIn(session).exactMatrix, label)
    await session.run(() => session.current.updatePlates((plates) => [...plates]))
    const shown = shownIn(session)
    assert.ok(near(shown.rotationDeg.x, 25) && near(shown.rotationDeg.y, -40), `${label}: ${JSON.stringify(shown.rotationDeg)}`)
    assert.ok(near(shown.rotationDeg.z, THREE.MathUtils.radToDeg(0.3)), label)
    assert.deepEqual(shownScale(session.liveGroup('m')).toArray().map(Math.sign), scale.map(Math.sign), label)
    assert.ok(Math.min(...Object.values(shown.scalePct)) > 0, `${label}: a mirroring is not shown as a negative scale`)
    shapeOf(session, modelIn(session)).forEach((value, index) => assert.ok(near(value, shape[index]!, 1e-4), label))

    // A scale typed afterwards keeps the same mirroring.
    await session.run(() => session.current.manual.applyManualScale('z', shown.scalePct.z * 2))
    assert.deepEqual(shownScale(session.liveGroup('m')).toArray().map(Math.sign), scale.map(Math.sign), label)
    cleanup()
  }
})

test('the panel shows the same numbers however often they are read, and the typed one after an edit', async () => {
  const session = sessionWith(studioModel())
  const before = JSON.stringify(session.plates)
  const shown = shownIn(session)
  // Typing what a field shows, at the two decimals it shows.
  const round = (value: number) => Math.round(value * 100) / 100
  await session.run(() => {
    for (const axis of ['x', 'y', 'z'] as const) {
      session.current.manual.applyManualPosition(axis, round(shown.position[axis]))
      session.current.manual.applyManualRotation(axis, round(shown.rotationDeg[axis]))
      session.current.manual.applyManualScale(axis, round(shown.scalePct[axis]))
    }
  })
  assert.deepEqual(shownIn(session), shown)
  assert.equal(JSON.stringify(session.plates), before)
  assert.equal(session.current.history.canUndo, false)

  // 120 degrees about Y has another set of angles that says the same; the typed one is shown, also
  // after the scene has been built again from the project.
  const { x, z } = shown.rotationDeg
  await session.run(() => session.current.manual.applyManualRotation('y', 120))
  await session.run(() => session.current.updatePlates((plates) => [...plates]))
  const turned = shownIn(session).rotationDeg
  assert.ok(near(turned.x, x) && near(turned.y, 120) && near(turned.z, z), JSON.stringify(turned))
})

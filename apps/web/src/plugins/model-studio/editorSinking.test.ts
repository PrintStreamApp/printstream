/**
 * A model sunk into the bed on purpose stays sunk, and only a floating one is dropped: through every
 * gesture, through undo and through building the scene again, which is what opening a project does.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import { boxInstance, boxOf, cleanup, dom, editorSession, emptyPlate, toast, type EditorSession } from './editorSession.testkit'

const { printedBottom } = await import('./lib/bedRest')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

const SIZE = [40, 30, 20] as const
const near = (actual: number, expected: number, within = 1e-4): boolean => Math.abs(actual - expected) < within
const only = (session: EditorSession) => session.plates[0]!.instances[0]!
const bottom = (session: EditorSession) => boxOf(session, only(session)).min.z

/** A block whose origin is at its middle, resting on the bed, so its Z reads 10. */
const restingBlock = () => editorSession([emptyPlate(1, [boxInstance('m', 100, 100)])], { sizes: { m: SIZE }, selection: ['m'] })

test('a typed Z sinks a model, one undo step brings it back, and it survives a rebuilt scene', async () => {
  const session = restingBlock()
  await session.run(() => session.current.placement.handleDropToBed())
  const resting = JSON.stringify(session.plates)
  await session.run(() => session.current.manual.applyManualPosition('z', 4))
  assert.ok(near(bottom(session), -6))
  await session.run(() => session.current.updatePlates((plates) => [...plates]))
  assert.ok(near(bottom(session), -6), 'the scene was built again')
  await session.run(() => session.current.history.undo())
  assert.ok(near(bottom(session), -6), 'undoing something else leaves it sunk')
  await session.run(() => session.current.history.undo())
  assert.equal(JSON.stringify(session.plates), resting)

  await session.run(() => session.current.manual.applyManualPosition('z', 60))
  assert.ok(near(bottom(session), 0), 'a floating model is dropped')
  await session.run(() => session.current.manual.applyManualPosition('z', -500))
  assert.ok(near(boxOf(session, only(session)).max.z, 0.05, 1e-3), 'some of it stays above the bed')
})

test('the Z arrow sinks, and turning, scaling, mirroring and moving leave a sunken model sunk', async () => {
  const gestures: Record<string, (session: EditorSession) => void> = {
    'move along the bed': (session) => session.dragGizmo('translate', (proxy) => { proxy.position.x += 12 }),
    'body drag': (session) => session.dragBody('m', [10, 5]),
    nudge: (session) => session.current.manual.nudgeTransform(10, 0),
    'rotate key': (session) => session.current.manual.rotateTransformZ(0.3),
    'rotate gizmo': (session) => session.dragGizmo('rotate', (proxy) => { proxy.rotation.x = 0.1 }),
    'scale gizmo': (session) => session.dragGizmo('scale', (proxy) => { proxy.scale.set(1.2, 1.2, 1.2) }),
    'scale field': (session) => session.current.manual.applyManualScale('z', 150),
    mirror: (session) => session.current.manual.mirrorSelection('x')
  }
  for (const [name, gesture] of Object.entries(gestures)) {
    const session = restingBlock()
    await session.run(() => session.dragGizmo('translate', (proxy) => { proxy.position.z -= 5 }))
    const sunk = bottom(session)
    assert.ok(sunk < -4, `${name}: sunk to ${sunk}`)
    await session.run(() => gesture(session))
    assert.ok(bottom(session) < -1, `${name} left it at ${bottom(session)}`)
    await session.run(() => session.current.placement.handleDropToBed())
    assert.ok(near(bottom(session), 0), `${name}: Drop to bed`)
    cleanup()
  }
})

test('a model on the bed is put back on it by a turn or a scale, as before', async () => {
  const session = restingBlock()
  await session.run(() => session.current.placement.handleDropToBed())
  await session.run(() => session.current.manual.applyManualRotation('x', 30))
  assert.ok(near(bottom(session), 0))
  await session.run(() => session.dragGizmo('scale', (proxy) => { proxy.scale.setScalar(2) }))
  assert.ok(near(bottom(session), 0))
})

test('arranging moves a sunken model without lifting it, and Scale to print volume rests it', async () => {
  const session = editorSession(
    [emptyPlate(1, [boxInstance('m', 100, 100), boxInstance('n', 105, 100)])], { sizes: { m: SIZE, n: SIZE }, selection: ['m'] }
  )
  await session.run(() => session.current.placement.handleDropToBed())
  await session.run(() => session.current.manual.applyManualPosition('z', 2))
  const { z } = only(session).position
  await session.run(() => session.current.handleArrangeActivePlate())
  assert.equal(only(session).position.z, z)
  await session.run(() => session.current.placement.handleScaleToPrintVolume())
  assert.ok(near(bottom(session), 0))
})

test('several models sink together, and heights on a sunken model count from the bed', async () => {
  const session = editorSession(
    [emptyPlate(1, [boxInstance('m', 60, 100), boxInstance('n', 180, 100)])], { sizes: { m: SIZE, n: [20, 20, 40] }, selection: ['m', 'n'] }
  )
  await session.run(() => session.current.placement.centerSelectionOnPlate())
  const start = session.plates[0]!.instances.map((instance) => instance.position.z)
  await session.run(() => session.dragGizmo('translate', (proxy) => { proxy.position.z -= 3 }))
  session.plates[0]!.instances.forEach((instance, index) => assert.ok(near(instance.position.z, start[index]! - 3)))
  const box = boxOf(session, only(session))
  assert.equal(printedBottom(box), 0)
  assert.equal(printedBottom(new THREE.Box3(new THREE.Vector3(0, 0, 4), new THREE.Vector3(1, 1, 9))), 4)
})

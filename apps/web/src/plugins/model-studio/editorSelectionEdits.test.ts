/**
 * The number fields, keys and menu items act about the middle of the selection, whatever the file
 * chose as a model's origin, and on every selected object, each as one undo step.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import {
  boxInstance, boxOf, cleanup, dom, editorSession, emptyPlate, shapeOf, stretchedThenTurned, toast, type EditorSession, type SessionOptions
} from './editorSession.testkit'
import type { EditorInstance } from './lib/editorModel'

const { lowestNozzleHeight } = await import('./useEditorPrintHeight')
const { computeEditorSelectedTransform, computeEditorSelectionTransform } = await import('./lib/editorSelectedTransform')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

const SIZE = [40, 30, 20] as const
const near = (actual: number, expected: number, within = 1e-4): boolean => Math.abs(actual - expected) < within
const sessionWith = (instances: EditorInstance[], options: SessionOptions = {}) => editorSession([emptyPlate(1, instances)], {
  sizes: Object.fromEntries(instances.map((instance) => [instance.key, SIZE])), selection: instances.map((instance) => instance.key), ...options
})
const instanceOf = (session: EditorSession, key = 'm') => session.plates[0]!.instances.find((instance) => instance.key === key)!
const centre = (session: EditorSession, key = 'm') => boxOf(session, instanceOf(session, key)).getCenter(new THREE.Vector3())
const size = (session: EditorSession, key = 'm') => boxOf(session, instanceOf(session, key)).getSize(new THREE.Vector3())
const shown = (session: EditorSession, coordinates: 'world' | 'object' = 'world') =>
  computeEditorSelectedTransform(session.liveGroup('m'), { coordinates, withSize: true })!

/** The model's origin is at one end of it, so turning about the origin would throw it across the bed. */
const FAR_ORIGIN = { origins: { m: [-20, -15, -10] as const, n: [-20, -15, -10] as const } }
const turnedBlock = () => boxInstance('m', 100, 100, { rotation: new THREE.Euler(0, 0, 0.5) })
const sheared = () => stretchedThenTurned('m', 100, 100, new THREE.Vector3(1, 1, 3), new THREE.Euler(0.7, 0.3, 0.2))

test('mirror, turn, scale and reset keep the middle of the model where it was, one undo step each', async () => {
  const edits: Record<string, (session: EditorSession) => void> = {
    mirror: (session) => session.current.manual.mirrorSelection('y'),
    'turn key': (session) => session.current.manual.rotateTransformZ(Math.PI / 12),
    'scale field': (session) => session.current.manual.applyManualScale('x', 250),
    'size field': (session) => session.current.manual.applyManualSize('y', 75),
    'reset rotation': (session) => session.current.manual.resetRotation(),
    'reset scale': (session) => session.current.manual.resetScale()
  }
  for (const [kind, make] of [['turned', turnedBlock], ['sheared', sheared]] as const) {
    for (const [name, edit] of Object.entries(edits)) {
      if (kind === 'turned' && name === 'reset scale') continue
      const session = sessionWith([make()], FAR_ORIGIN)
      await session.run(() => session.current.placement.handleDropToBed())
      const before = centre(session)
      const state = JSON.stringify(session.plates)
      await session.run(() => edit(session))
      const moved = centre(session)
      assert.notEqual(JSON.stringify(session.plates), state, `${name}, ${kind}`)
      assert.ok(near(moved.x, before.x, 1e-3) && near(moved.y, before.y, 1e-3), `${name}, ${kind}: ${before.toArray()} went to ${moved.toArray()}`)
      await session.run(() => session.current.history.undo())
      assert.equal(JSON.stringify(session.plates), state, `${name}, ${kind}: undo`)
      cleanup()
    }
  }
})

test('mirroring several objects mirrors the selection as one body', async () => {
  const session = sessionWith([boxInstance('m', 60, 100), boxInstance('n', 160, 130)], FAR_ORIGIN)
  const before = [centre(session), centre(session, 'n')]
  await session.run(() => session.current.manual.mirrorSelection('x'))
  assert.ok(near(centre(session).x, before[1]!.x) && near(centre(session, 'n').x, before[0]!.x), 'they change sides')
  assert.ok(near(centre(session).y, before[0]!.y))
  assert.ok(shapeOf(session, instanceOf(session)).every((value, index) => near(value, index % 4 === 0 ? 1 : 0)))
})

test('the size field sets the size exactly, for a turned and for a sheared model', async () => {
  for (const make of [turnedBlock, sheared]) {
    const session = sessionWith([make()])
    const before = size(session)
    assert.ok(near(shown(session).sizeMm!.x, before.x, 1e-3), 'the field shows the box on the bed')
    await session.run(() => session.current.manual.applyManualSize('x', 80))
    const after = size(session)
    assert.ok(near(after.x, 80, 1e-3) && near(after.y, before.y, 1e-3) && near(after.z, before.z, 1e-3), after.toArray().join(' '))
    const steps = JSON.stringify(session.plates)
    await session.run(() => session.current.manual.applyManualSize('x', 80))
    assert.equal(JSON.stringify(session.plates), steps, 'typing what is shown changes nothing')
    cleanup()
  }
})

test('with the uniform lock a size scales every axis by the same percentage', async () => {
  const session = sessionWith([boxInstance('m', 100, 100)], { uniformScale: true })
  await session.run(() => session.current.manual.applyManualSize('x', 80))
  assert.deepEqual(size(session).toArray().map((value) => Math.round(value * 1000) / 1000), [80, 60, 40])
  assert.ok(near(shown(session).scalePct.z, 200))
  await session.run(() => session.current.manual.applyManualScale('x', 9_000_000))
  assert.ok(Math.max(...size(session).toArray()) < 10_000 && near(size(session).x / size(session).y, 4 / 3, 1e-3), 'and never past Studio\'s limit')
})

test('object coordinates stretch a turned model along its own length and do not shear it', async () => {
  const session = sessionWith([turnedBlock()], { scaleCoordinates: 'object' })
  const before = centre(session)
  await session.run(() => session.current.manual.applyManualScale('x', 150))
  // Lengths of the model's own axes squared, and the dot products between them.
  const shape = shapeOf(session, instanceOf(session))
  const expected = [2.25, 0, 0, 0, 1, 0, 0, 0, 1]
  assert.ok(shape.every((value, index) => near(value, expected[index]!)), shape.join(' '))
  assert.ok(near(centre(session).x, before.x) && near(centre(session).y, before.y))
  const { scalePct, sizeMm, rotationDeg } = shown(session, 'object')
  assert.ok(near(scalePct.x, 150) && near(scalePct.y, 100) && near(sizeMm!.x, 60) && near(sizeMm!.y, 30))
  assert.ok(near(rotationDeg.z, THREE.MathUtils.radToDeg(0.5)))

  // The same through the gizmo, and from a scene built again from the project.
  await session.run(() => session.dragGizmo('scale', (proxy) => { proxy.scale.set(2, 1, 1) }))
  await session.run(() => session.current.updatePlates((plates) => [...plates]))
  assert.ok(near(shown(session, 'object').sizeMm!.x, 120) && near(shown(session, 'object').sizeMm!.y, 30))
})

test('the steps of one run are one undo step, until something else changes or the project is saved', async () => {
  const session = sessionWith([boxInstance('m', 100, 100)])
  const run = Symbol('steps')
  const step = (to: number) => session.run(() => session.current.history.applyInRun(run, () => session.current.manual.applyManualSize('x', to)))
  const undo = () => session.run(() => session.current.history.undo())
  const width = () => Math.round(size(session).x * 1000) / 1000

  for (const to of [41, 42, 43]) await step(to)
  await undo()
  assert.deepEqual([width(), session.current.history.canUndo], [40, false])

  await step(41)
  await session.run(() => session.current.manual.applyManualPosition('y', 120))
  await step(42)
  await undo()
  assert.equal(width(), 41)

  await step(42)
  await session.run(() => {
    const { history } = session.current
    history.markSaved(history.captureSavePoint())
  })
  await step(43)
  assert.equal(session.current.history.hasUnsavedChanges, true)
  await undo()
  assert.deepEqual([width(), session.current.history.hasUnsavedChanges], [42, false])
})

test('the panel reset goes back to the original size however many edits ago that was, in one undo step', async () => {
  const session = sessionWith([boxInstance('m', 100, 100)])
  const before = size(session)
  await session.run(() => session.current.manual.resetShownScale())
  assert.equal(session.current.history.canUndo, false, 'nothing to reset is no edit')
  await session.run(() => session.current.manual.applyManualSize('x', 80))
  await session.run(() => session.current.manual.applyManualScale('z', 250))
  const scaled = size(session)
  await session.run(() => session.current.manual.resetShownScale())
  assert.ok(size(session).distanceTo(before) < 1e-3)
  await session.run(() => session.current.history.undo())
  assert.ok(size(session).distanceTo(scaled) < 1e-3)
})

test('several objects show and take values as one body', async () => {
  const session = sessionWith([boxInstance('m', 60, 100), boxInstance('n', 160, 130)])
  const read = () => computeEditorSelectionTransform(['m', 'n'].map((key) => session.liveGroup(key)))
  assert.deepEqual([read().position.x, read().position.y, read().sizeMm!.x, read().sizeMm!.y], [110, 115, 140, 60])
  assert.deepEqual([read().scalePct, read().rotationDeg], [{ x: 100, y: 100, z: 100 }, { x: 0, y: 0, z: 0 }])

  await session.run(() => session.current.manual.applyManualPosition('x', 120))
  assert.deepEqual([instanceOf(session).position.x, instanceOf(session, 'n').position.x], [70, 170])
  await session.run(() => session.current.manual.applyManualSize('x', 70))
  assert.ok(near(read().sizeMm!.x, 70) && near(read().position.x, 120) && near(read().sizeMm!.y, 60))
  await session.run(() => session.current.manual.applyManualRotation('z', 90))
  assert.ok(near(read().sizeMm!.y, 70) && near(read().sizeMm!.x, 60) && near(read().rotationDeg.z, 0))
})

test('holding one side still scales away from it, and a drag past the middle stops', async () => {
  const session = sessionWith([boxInstance('m', 100, 100)], { isSingleSided: true })
  const before = boxOf(session, instanceOf(session))
  await session.run(() => session.dragGizmo('scale', (proxy) => { proxy.scale.set(1.5, 1, 1) }, (proxy) => { proxy.scale.set(-1, 1, 1) }))
  const after = boxOf(session, instanceOf(session))
  assert.ok(near(after.min.x, before.min.x) && near(after.max.x, before.max.x + 20), `${after.min.x} to ${after.max.x}`)
})

test('Scale to print volume stays out of the corner the printer cannot reach', async () => {
  const zone = { label: null, polygon: [{ x: 0, y: 0 }, { x: 18, y: 0 }, { x: 18, y: 28 }, { x: 0, y: 28 }] }
  const plate = emptyPlate(1, [boxInstance('m', 100, 100)])
  plate.bed = { ...plate.bed, excludeAreas: [zone] }
  const session = editorSession([plate], { sizes: { m: [20, 20, 5] }, selection: ['m'] })
  await session.run(() => session.current.placement.handleScaleToPrintVolume())
  const box = boxOf(session, instanceOf(session))
  assert.ok(box.min.x > 17.9 && box.max.x < 256.1 && near(size(session).x, 238, 0.5), `${box.min.x} to ${box.max.x}`)
})

test('Scale to print volume goes no higher than the lower of two nozzles prints', async () => {
  assert.equal(lowestNozzleHeight({ extruder_printable_height: ['320', '325'] }), 320)
  assert.equal(lowestNozzleHeight({}), null)
  const session = editorSession([emptyPlate(1, [boxInstance('m', 100, 100)])], { sizes: { m: [5, 5, 50] }, selection: ['m'], nozzlePrintHeight: 200 })
  await session.run(() => session.current.placement.handleScaleToPrintVolume())
  assert.ok(near(size(session).z, 200, 1e-3))
})

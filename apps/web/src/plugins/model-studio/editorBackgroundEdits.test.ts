/**
 * Arranging and orienting take a while, and the project goes on living meanwhile. These tests run
 * the real hooks together, because every fault here sat between two of them: an edit written in
 * place that the arrangement did not notice, an undo whose models were still on screen, a save that
 * adopted an arrangement it had not written.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import {
  act, ARRANGING, boxInstance, boxOf, cleanup, dom, editorSession, emptyPlate, hasArranged, layoutOf, overlapsOn, shownToasts,
  toast, toastMessages, TOWER_SIZING, shapeOf, stretchedThenTurned, type EditorSession
} from './editorSession.testkit'

const { createPrimeTowerObject } = await import('./editorGeometry')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

const wasInterrupted = (): boolean => toastMessages().some((message) => message.startsWith('The project changed while it was being arranged'))

/** Two plates whose models would gather on the first. */
function twoPlates(options: Parameters<typeof editorSession>[1] = {}): EditorSession {
  return editorSession(
    [emptyPlate(1, [boxInstance('a', 60, 60), boxInstance('b', 180, 180)]), emptyPlate(2, [boxInstance('c', 60, 60)])],
    { sizes: { a: [60, 60, 20], b: [60, 60, 20], c: [60, 60, 20] }, buildMs: 60, ...options }
  )
}

test('a nudge made while the plates are being arranged is noticed, and nothing is moved', async () => {
  // A nudge writes into the instance in place, so no object identity in the state changes.
  const session = twoPlates({ selection: ['a'] })
  await session.run(() => session.current.handleArrangeAllPlates(), 10)
  await session.run(() => session.current.placement.nudgeSelection(0, 60))
  const afterNudge = layoutOf(session)
  await session.until(hasArranged)

  assert.deepEqual(layoutOf(session), afterNudge)
  assert.deepEqual(overlapsOn(session), [])
  assert.ok(wasInterrupted())
})

test('an undo and a redo while the plates are being arranged both stop it at once', async () => {
  for (const gesture of ['undo', 'redo'] as const) {
    const plates = Array.from({ length: 6 }, (_, index) => emptyPlate(index + 1, [boxInstance(`m${index + 1}`, 60, 60)]))
    const session = editorSession(plates, { buildMs: 30 })
    await session.run(() => session.current.updatePlates((current) => current.map((plate) => ({ ...plate, name: 'renamed' })), 'inert'))
    if (gesture === 'redo') await session.run(() => session.current.history.undo())
    const before = layoutOf(session)

    await session.run(() => session.current.handleArrangeAllPlates(), 10)
    await session.run(() => session.current.history[gesture]())
    await session.until(hasArranged)

    assert.deepEqual(layoutOf(session), before, gesture)
    assert.ok(wasInterrupted(), gesture)
    assert.ok(session.built.length <= 2, `${gesture}: ${session.built.length} of 5 models were still measured`)
    cleanup()
    toast.clear()
  }
})

test('cancelling stops the measuring, moves nothing, and leaves the gesture ready for another go', async () => {
  const session = editorSession(
    Array.from({ length: 6 }, (_, index) => emptyPlate(index + 1, [boxInstance(`m${index + 1}`, 60, 60)])), { buildMs: 30 }
  )
  const before = layoutOf(session)
  // A second click shows the progress at once, also after it was dismissed.
  await session.run(() => { session.current.handleArrangeAllPlates(); session.current.handleArrangeAllPlates() }, 10)

  const working = shownToasts().find((entry) => entry.message === ARRANGING)!
  assert.equal(working.action?.label, 'Cancel')
  assert.equal(working.progress, 17, 'the model in the scene is done, the five out of view are not')
  // As the toast renders its button: run the action, then take the toast away.
  await session.run(() => { void working.action!.onClick(); toast.dismiss(working.id, 'action') }, 120)

  assert.ok(!toastMessages().includes(ARRANGING))
  assert.ok(toastMessages().includes('Cancelled. Nothing was moved.'))
  assert.deepEqual(layoutOf(session), before)
  assert.deepEqual(session.built, ['m2'], 'nothing was measured after the click')

  await session.run(() => session.current.handleArrangeAllPlates())
  await session.until(() => session.plates.length === 1)
})

test('a second click says that the first one is still at work', async () => {
  const session = twoPlates()
  await session.run(() => { session.current.handleArrangeAllPlates(); session.current.handleArrangeAllPlates() }, 5)
  assert.ok(toastMessages().includes('All plates are still being arranged.'))
  assert.equal(toastMessages().filter((message) => message === ARRANGING).length, 1)
  await session.until(hasArranged)
  assert.deepEqual(session.built, ['c'], 'one run')
})

test('an undo while Auto-orient is scoring is not undone by its answer', async () => {
  // The viewport keeps the old models up until its rebuild is done, so the group and its pose still
  // are what the question was asked about.
  const tilted = { rotation: new THREE.Euler(0.6, 0.2, 0) }
  const session = editorSession([emptyPlate(1, [boxInstance('a', 40, 40, tilted)])], {
    sizes: { a: [40, 30, 8] }, selection: ['a'], rebuildMs: 80
  })
  await session.run(() => session.current.placement.nudgeSelection(80, 80))
  await session.run(() => {
    session.current.placement.handleAutoOrient()
    session.current.history.undo()
  }, 200)

  const { position, rotation } = session.plates[0]!.instances[0]!
  assert.deepEqual([position.x, position.y, rotation.x], [40, 40, 0.6])
  assert.ok(session.current.history.canRedo)
  assert.ok(toastMessages().some((message) => message.startsWith('The project changed while the best orientation')))
})

test('an arrangement that lands while a save is being written is still unsaved work', async () => {
  const session = twoPlates()
  await session.run(() => session.current.updatePlates((plates) => plates.map((plate) => ({ ...plate, name: 'x' })), 'inert'))
  const { history } = session.current
  const written = history.captureSavePoint()
  await session.run(() => session.current.handleArrangeAllPlates())
  await session.until(() => session.plates.length === 1)
  await session.run(() => session.current.history.markSaved(written))

  assert.equal(session.current.history.hasUnsavedChanges, true)
  assert.equal(session.current.history.dirtyRef.current, true, 'the close guard asks')
  await session.run(() => session.current.history.undo())
  assert.equal(session.current.history.hasUnsavedChanges, false, 'undone, the project is what the file holds')
})

test('a save that finishes while the plates are being arranged does not stop the arrangement', async () => {
  const session = twoPlates()
  await session.run(() => session.current.handleArrangeAllPlates(), 10)
  await session.run(() => session.current.history.markSaved(session.current.history.captureSavePoint()))
  await session.until(() => session.plates.length === 1)
})

test('undo and redo bring back the plate and the selection, and queue the other plates they changed', async () => {
  const session = editorSession([
    emptyPlate(1, [boxInstance('a', 60, 60)]),
    emptyPlate(2, [boxInstance('big', 128, 128)], { locked: true }),
    emptyPlate(3, [boxInstance('c', 60, 60), boxInstance('d', 120, 120)])
  ], { sizes: { big: [200, 200, 20] }, activePlateIndex: 3, selection: ['c', 'd'] })
  await session.run(() => session.current.handleArrangeAllPlates())
  await session.until(() => session.plates.length === 2)
  assert.deepEqual([session.current.activePlateIndex, session.current.selection], [2, []])

  await session.run(() => session.current.setStaleEmbeddedPlates(new Set()))
  await session.run(() => session.current.history.undo())
  assert.deepEqual([session.current.activePlateIndex, session.current.selection], [3, ['c', 'd']])
  assert.deepEqual([...session.current.stalePlates], [10], 'plate 1 lost two models; the locked plate looks the same, and plate 3 is shown')

  await session.run(() => session.current.history.redo())
  assert.deepEqual([session.current.activePlateIndex, session.current.selection], [2, []], 'as it was before the undo')
})

test('undoing a deleted plate shows it again, and only what is still there is selected', async () => {
  const session = editorSession([emptyPlate(1, [boxInstance('a', 60, 60)]), emptyPlate(2, [boxInstance('b', 60, 60)])], {
    activePlateIndex: 2, selection: ['b']
  })
  await session.run(() => {
    session.current.updatePlates((plates) => plates.slice(0, 1))
    session.current.setActivePlateIndex(1)
    session.current.setSelection([])
  })
  await session.run(() => session.current.history.undo())
  assert.deepEqual([session.current.activePlateIndex, session.current.selection], [2, ['b']])
})

test('Auto-orient lays a stretched model down without changing its shape, and a second click does nothing', async () => {
  const cases = [
    // Stretched to a tall block: the wedge of the review became twice as high.
    boxInstance('upright', 100, 100, { scale: new THREE.Vector3(1, 1, 3) }),
    boxInstance('tipped', 100, 100, { scale: new THREE.Vector3(1, 2, 0.5), rotation: new THREE.Euler(1, 0.4, 0.3) }),
    stretchedThenTurned('studio', 100, 100, new THREE.Vector3(1, 1, 3), new THREE.Euler(0.7, 0, 0))
  ]
  for (const instance of cases) {
    const session = editorSession([emptyPlate(1, [instance])], { sizes: { [instance.key]: [40, 30, 15] }, selection: [instance.key] })
    const before = shapeOf(session, instance)
    await session.run(() => session.current.placement.handleAutoOrient(), 60)

    const turned = session.plates[0]!.instances[0]!
    assert.deepEqual(shapeOf(session, turned), before, `${instance.key} is another shape now`)
    const box = boxOf(session, turned)
    assert.ok(Math.abs(box.min.z) < 1e-4, `${instance.key} rests on the bed, at ${box.min.z}`)
    const sides = box.getSize(new THREE.Vector3()).toArray()
    assert.ok(sides[2]! <= Math.min(sides[0]!, sides[1]!) + 1e-4, `${instance.key} lies flat: ${sides.map((side) => side.toFixed(1)).join(' x ')}`)

    const revision = session.current.history.projectRevisionRef.current
    await session.run(() => session.current.placement.handleAutoOrient(), 60)
    assert.equal(session.current.history.projectRevisionRef.current, revision, `${instance.key}: a second click changed something`)
    cleanup()
    toast.clear()
  }
})

test('undo gives back the exact matrix of a model that Auto-orient turned', async () => {
  const instance = stretchedThenTurned('studio', 100, 100, new THREE.Vector3(1, 2, 1), new THREE.Euler(0.5, 0.5, 0))
  const matrix = [...instance.exactMatrix!]
  const session = editorSession([emptyPlate(1, [instance])], { sizes: { studio: [60, 40, 10] }, selection: ['studio'] })
  await session.run(() => session.current.placement.handleAutoOrient(), 60)
  assert.notDeepEqual(session.plates[0]!.instances[0]!.exactMatrix, matrix)
  await session.run(() => session.current.history.undo())
  assert.deepEqual(session.plates[0]!.instances[0]!.exactMatrix, matrix)
})

test('both arrange commands keep the shape of a model that Studio stretched and turned', async () => {
  for (const command of ['handleArrangeActivePlate', 'handleArrangeAllPlates'] as const) {
    const bar = (key: string, x: number, y: number) => stretchedThenTurned(key, x, y, new THREE.Vector3(1, 4, 1), new THREE.Euler(0, 0, Math.PI / 4))
    const session = editorSession([emptyPlate(1, [bar('p', 70, 70), bar('q', 190, 70), bar('r', 70, 190), bar('s', 190, 190)])])
    const shapes = session.plates[0]!.instances.map((instance) => shapeOf(session, instance))
    const before = layoutOf(session)
    await session.run(() => session.current[command]())
    // Auto-arrange is done at once, and says nothing when every model found a spot.
    if (command === 'handleArrangeAllPlates') await session.until(hasArranged)
    assert.notDeepEqual(layoutOf(session), before, `${command} moved them`)
    session.plates[0]!.instances.forEach((instance, index) => {
      assert.deepEqual(shapeOf(session, instance), shapes[index], `${command}: ${instance.key}`)
    })
    cleanup()
    toast.clear()
  }
})

test('the prime tower of the viewed plate is sized for the taller models that arrive', async () => {
  // The case of the review: one low model on plate 1, tall ones on plate 2, and a tower that grows
  // with them. Which plate is on screen must not decide whether a model ends up under the tower.
  const tall = { t1: [70, 60, 240], t2: [60, 70, 235], t3: [50, 50, 200], t4: [30, 40, 220] } as const
  for (const activePlateIndex of [1, 2]) {
    for (const tower of [{ x: 86, y: 60 }, { x: 150, y: 150 }, { x: 30, y: 180 }]) {
      const primeTower = () => ({ ...tower, width: 35, sizing: TOWER_SIZING })
      const session = editorSession([
        emptyPlate(1, [boxInstance('low', 60, 60)], { primeTower: primeTower() }),
        emptyPlate(2, Object.keys(tall).map((key, index) => boxInstance(key, 70, 70, { filamentId: 1 + (index % 2) })), { primeTower: primeTower() })
      ], {
        sizes: { low: [68, 69, 12], ...tall }, activePlateIndex,
        packing: { projectFilamentCountRef: { current: 2 } }
      })
      await session.run(() => session.current.handleArrangeAllPlates())
      await session.until(hasArranged)

      for (const plate of session.plates) {
        const height = Math.max(...plate.instances.map((instance) => boxOf(session, instance).max.z))
        const drawn = createPrimeTowerObject(plate.primeTower!, 2, height).userData
        const brim = drawn.towerBrim as number
        const { x, y } = plate.primeTower!
        for (const instance of plate.instances) {
          const box = boxOf(session, instance)
          const gap = Math.max(
            box.min.x - (x + (drawn.towerWidth as number) + brim), x - brim - box.max.x,
            box.min.y - (y + (drawn.towerDepth as number) + brim), y - brim - box.max.y
          )
          assert.ok(gap >= 0, `plate ${activePlateIndex} viewed, tower at ${tower.x},${tower.y}: ${instance.key} is ${(-gap).toFixed(1)} mm into the tower or its brim`)
        }
      }
      cleanup()
      toast.clear()
    }
  }
})

test('nothing is put on a model that is switched off for printing, and it stays where it is', async () => {
  const session = editorSession([
    emptyPlate(1, [boxInstance('off', 128, 128, { printable: false }), boxInstance('x', 30, 30)]),
    emptyPlate(2, [boxInstance('y', 60, 60)])
  ], { sizes: { off: [80, 80, 10], x: [40, 40, 10], y: [40, 40, 10] } })
  await session.run(() => session.current.handleArrangeAllPlates())
  await session.until(() => session.plates.length === 1)

  assert.deepEqual(session.plates[0]!.instances.map((instance) => instance.key).sort(), ['off', 'x', 'y'])
  const off = session.plates[0]!.instances.find((instance) => instance.key === 'off')!
  assert.deepEqual([off.position.x, off.position.y], [128, 128])
  assert.deepEqual(overlapsOn(session), [])
  // The outcome counts only what takes part.
  assert.ok(!toastMessages().some((message) => message.includes('stayed in place')))
})

test('leaving the editor ends a run without a word', async () => {
  const session = twoPlates()
  await session.run(() => session.current.handleArrangeAllPlates(), 10)
  await act(async () => { session.unmount() })
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 100) }) })
  assert.deepEqual(toastMessages(), [])
})

test('an ABS model with a modifier set to PLA does not share a plate with PLA', async () => {
  const pla = boxInstance('pla', 60, 60)
  const abs = boxInstance('abs', 60, 60, { filamentId: 2 })
  abs.parts.push({ ...abs.parts[0]!, partIndex: 1, filamentId: 1, subtype: 'modifier_part' })
  const session = editorSession([emptyPlate(1, [pla]), emptyPlate(2, [abs])], {
    packing: { projectMaterials: [{ id: 1, label: 'PLA' }, { id: 2, label: 'ABS' }] }
  })
  await session.run(() => session.current.handleArrangeAllPlates())
  await session.until(hasArranged)
  assert.deepEqual(session.plates.map((plate) => plate.instances.map((instance) => instance.key)), [['pla'], ['abs']])
})

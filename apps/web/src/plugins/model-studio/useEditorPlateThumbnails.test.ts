/**
 * The thumbnails of plates out of view after an arrangement, undo and redo, with the real history
 * and redraw queue. The renderer is a stand-in that writes down which models stand where, so a tile
 * can be compared with what its plate holds.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import { act, boxInstance, cleanup, dom, editorSession, emptyPlate, renderHook, toast, wait, type EditorSession } from './editorSession.testkit'
import type { EditorPlate } from './lib/editorModel'

const { useCallback, useRef, useState } = await import('react')
const { useEditorPlateThumbnails } = await import('./useEditorPlateThumbnails')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

const BUILD_MS = 15

/** What a tile of this plate should show. */
const drawing = (plate: EditorPlate): string => `data:image/png;base64,${plate.instances
  .map((instance) => `${instance.key}@${Math.round(instance.position.x)},${Math.round(instance.position.y)}`).join('+')}.`

const recordingRenderer = () => ({
  render: (root: THREE.Object3D) => `data:image/png;base64,${root.children
    .map((group) => `${group.userData.instanceKey}@${Math.round(group.position.x)},${Math.round(group.position.y)}`).join('+')}.`,
  dispose: () => {}
})

/** A project saved with a picture of every plate. */
const savedPicture = (): string => 'saved.png'

/** The strip's queue beside a session: it redraws what the session queues, as the editor wires it. */
function thumbnailStrip(session: EditorSession, embeddedThumbnailUrl: (plate: EditorPlate) => string | null = savedPicture) {
  const noColors = {}
  return renderHook(() => {
    const { state, activePlateIndex, stalePlates, setStaleEmbeddedPlates } = session.current
    const [thumbnails, setPlateThumbnails] = useState<Record<number, string>>({})
    const stateRef = useRef(state)
    stateRef.current = state
    const plateThumbnailsRef = useRef(thumbnails)
    plateThumbnailsRef.current = thumbnails
    const buildInstanceGroup = useCallback(async (instance: EditorPlate['instances'][number]) => {
      await wait(BUILD_MS)
      return session.groupFor(instance)
    }, [])
    const capture = useEditorPlateThumbnails({
      state, stateRef, activePlateIndex, filamentColors: noColors, buildInstanceGroup,
      sceneRef: useRef<THREE.Scene | null>(null), plateRootRef: useRef<THREE.Group | null>(null),
      pendingScenePlatesRef: useRef(new Set<number>()), plateThumbnailsRef, setPlateThumbnails,
      staleEmbeddedPlates: stalePlates, setStaleEmbeddedPlates, regenerateActiveThumbnailRef: useRef<(() => void) | null>(null),
      embeddedThumbnailUrl, isActivePlateBuilt: true,
      createRenderer: recordingRenderer
    })
    return { thumbnails, ...capture }
  })
}

test('after an arrangement, its undo and its redo, every tile out of view shows what its plate holds', async () => {
  const session = editorSession([
    emptyPlate(1, [boxInstance('a', 60, 60)]), emptyPlate(2, [boxInstance('big', 100, 100)]), emptyPlate(3, [boxInstance('c', 60, 60)])
  ], { sizes: { big: [200, 200, 20] }, activePlateIndex: 2 })
  const strip = thumbnailStrip(session)
  /** Let the queue run dry, then compare the tiles the user is not looking at. */
  const settle = async () => {
    for (let round = 0; round < 100; round += 1) {
      await act(async () => { strip.rerender(); await wait(10) })
      if (session.current.stalePlates.size === 0) break
    }
    return session.plates.filter((plate) => plate.index !== session.current.activePlateIndex)
      .map((plate) => [strip.result.current.thumbnails[plate.plateId], drawing(plate)])
  }

  await session.run(() => session.current.handleArrangeAllPlates())
  await session.until(() => session.plates.length === 2)
  for (const step of ['arranged', 'undone', 'done again'] as const) {
    if (step === 'undone') await session.run(() => session.current.history.undo())
    if (step === 'done again') await session.run(() => session.current.history.redo())
    const tiles = await settle()
    assert.ok(tiles.length > 0)
    for (const [shown, holds] of tiles) assert.equal(shown, holds, step)
  }
})

test('a save while the queue is still running writes the new picture, not the one from before', async () => {
  const session = editorSession([
    emptyPlate(1, [boxInstance('a', 60, 60)]), emptyPlate(2, [boxInstance('big', 100, 100)]), emptyPlate(3, [boxInstance('c', 60, 60)])
  ], { sizes: { big: [200, 200, 20] }, activePlateIndex: 2 })
  const strip = thumbnailStrip(session)
  await session.run(() => session.current.handleArrangeAllPlates())
  await session.until(() => session.plates.length === 2)
  act(() => strip.rerender())
  assert.ok(session.current.stalePlates.size > 0, 'the queue has not got to plate 1 yet')

  let written: Array<{ plateIndex: number; png: string }> = []
  await act(async () => { written = await strip.result.current.captureAllPlateThumbnails(session.current.state) })
  const first = session.plates[0]!
  assert.equal(`data:image/png;base64,${written.find((entry) => entry.plateIndex === first.index)?.png}`, drawing(first))
})

test('a plate the project was saved without a picture of is drawn once, without being opened', async () => {
  const session = editorSession([
    emptyPlate(1, [boxInstance('a', 60, 60)]), emptyPlate(2, [boxInstance('b', 100, 100)]), emptyPlate(3, [boxInstance('c', 60, 60)])
  ], { activePlateIndex: 1 })
  const [active, bare, pictured] = session.plates
  const strip = thumbnailStrip(session, (plate) => (plate.plateId === pictured!.plateId ? 'saved.png' : null))
  for (let round = 0; round < 20; round += 1) await act(async () => { strip.rerender(); await wait(10) })

  const { thumbnails } = strip.result.current
  assert.equal(thumbnails[bare!.plateId], drawing(bare!))
  assert.equal(thumbnails[active!.plateId], undefined, 'the plate on screen draws its own')
  assert.equal(thumbnails[pictured!.plateId], undefined, 'the saved picture is still good')
  assert.equal(session.current.stalePlates.size, 0)
})

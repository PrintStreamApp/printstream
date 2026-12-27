import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { TransformControls } from 'three-stdlib'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { ROTATE_SNAP_COARSE, ROTATE_SNAP_FINE, type GizmoMode } from './editorGeometry'

const dom = installJsdomGlobals()
const { cleanup, renderHook } = await import('@testing-library/react')
const { useEditorGizmoSnap } = await import('./useEditorGizmoSnap')

afterEach(cleanup)
after(() => dom.window.close())

test('Rotate steps 5 degrees and 45 with Shift; Scale steps 5% with Shift only', () => {
  const snaps = { rotation: [] as Array<number | null>, translation: [] as Array<number | null>, scale: [] as Array<number | null> }
  const transformRef = { current: {
    setRotationSnap: (snap: number | null) => snaps.rotation.push(snap),
    setTranslationSnap: (snap: number | null) => snaps.translation.push(snap),
    setScaleSnap: (snap: number | null) => snaps.scale.push(snap)
  } as unknown as TransformControls }
  const { rerender } = renderHook(
    ({ mode }: { mode: GizmoMode }) => useEditorGizmoSnap(mode, transformRef),
    { initialProps: { mode: 'select' as GizmoMode } }
  )
  const shift = (type: 'keydown' | 'keyup') => window.dispatchEvent(new dom.window.KeyboardEvent(type, { key: 'Shift' }))
  const now = () => [snaps.rotation.at(-1), snaps.scale.at(-1)]
  assert.deepEqual(now(), [null, null])

  rerender({ mode: 'rotate' })
  assert.deepEqual(now(), [ROTATE_SNAP_FINE, null])
  assert.ok(Math.abs(ROTATE_SNAP_FINE * 180 / Math.PI - 5) < 1e-9)
  shift('keydown')
  assert.deepEqual(now(), [ROTATE_SNAP_COARSE, null])
  shift('keyup')
  assert.deepEqual(now(), [ROTATE_SNAP_FINE, null])

  rerender({ mode: 'scale' })
  assert.deepEqual(now(), [null, null])
  shift('keydown')
  assert.deepEqual(now(), [null, 0.05])
  shift('keyup')
  assert.deepEqual(now(), [null, null])

  rerender({ mode: 'select' })
  shift('keydown')
  assert.deepEqual(now(), [null, null])
  assert.ok(snaps.translation.every((snap) => snap === null))
})

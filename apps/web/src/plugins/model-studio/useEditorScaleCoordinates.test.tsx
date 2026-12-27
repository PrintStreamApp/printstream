import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { GizmoMode } from './editorGeometry'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorScaleCoordinates } = await import('./useEditorScaleCoordinates')

afterEach(cleanup)
after(() => dom.window.close())

test('the choice lasts until Move, Rotate, several objects or a part, as in BambuStudio', () => {
  const view = renderHook(({ mode, whole }: { mode: GizmoMode; whole: boolean }) => useEditorScaleCoordinates(mode, true, whole),
    { initialProps: { mode: 'scale' as GizmoMode, whole: true } })
  const choose = () => act(() => view.result.current.setScaleCoordinates('object'))
  const now = () => view.result.current.scaleCoordinates
  assert.equal(now(), 'world')
  choose()
  view.rerender({ mode: 'select', whole: true })
  view.rerender({ mode: 'scale', whole: true })
  assert.equal(now(), 'object', 'closing the tool keeps it')

  for (const other of [{ mode: 'rotate', whole: true }, { mode: 'translate', whole: true }, { mode: 'scale', whole: false }] as const) {
    choose()
    view.rerender(other)
    assert.equal(now(), 'world')
    if (!other.whole) assert.equal(view.result.current.offeredCoordinates, null)
    view.rerender({ mode: 'scale', whole: true })
    assert.equal(now(), 'world')
  }
})

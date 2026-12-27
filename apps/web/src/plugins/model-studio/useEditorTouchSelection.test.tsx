import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()
let isTouch = true
Object.defineProperty(dom.window, 'matchMedia', {
  value: (query: string) => ({ matches: isTouch, media: query, addEventListener: () => {}, removeEventListener: () => {} })
})
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorTouchSelection } = await import('./useEditorTouchSelection')

afterEach(cleanup)
after(() => dom.window.close())

test('a touch screen can add by tapping and select all; a mouse is offered nothing', () => {
  const calls: string[] = []
  const options = (selectedCount: number) => ({
    objectCount: 3, selectedCount, selectAll: () => calls.push('all'), clearSelection: () => calls.push('none')
  })
  const view = renderHook(({ selected }) => useEditorTouchSelection(options(selected)), { initialProps: { selected: 1 } })
  assert.equal(view.result.current.isTouchSelectingRef.current, false)
  act(() => view.result.current.touchSelection!.button.onActivate())
  assert.equal(view.result.current.isTouchSelectingRef.current, true)
  assert.deepEqual([view.result.current.touchSelection!.button.indeterminate, calls], [true, []])
  view.result.current.touchSelection!.button.onChange(true)
  view.rerender({ selected: 3 })
  assert.equal(view.result.current.touchSelection!.button.checked, true)
  view.result.current.touchSelection!.button.onChange(false)
  assert.deepEqual(calls, ['all', 'none'])
  act(() => view.result.current.touchSelection!.toggle())
  assert.equal(view.result.current.isTouchSelectingRef.current, false)

  cleanup()
  isTouch = false
  assert.equal(renderHook(() => useEditorTouchSelection(options(0))).result.current.touchSelection, null)
})

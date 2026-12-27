import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { PartRef, PartSelection } from './lib/selectionModel'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorContextMenuSession } = await import('./useEditorContextMenuSession')

afterEach(cleanup)
after(() => dom.window.close())

/** Refs of an editor with no part selected. */
function noParts() {
  return {
    selectedKeyRef: { current: null as string | null },
    partSelectionRef: { current: null as PartSelection | null },
    gizmoPartRef: { current: null as PartRef | null }
  }
}

test('context menu preserves selected objects and closes only for outside interactions', () => {
  let selected = ['cube', 'sphere']
  const allSelectedKeysRef = { current: () => selected }
  const selectExclusiveRef = { current: (key: string | null) => { selected = key ? [key] : [] } }
  const view = renderHook(() => useEditorContextMenuSession({ ...noParts(), allSelectedKeysRef, selectExclusiveRef }))

  act(() => view.result.current.openContextMenuRef.current({ x: 12, y: 24, key: 'sphere' }))
  assert.deepEqual(selected, ['cube', 'sphere'])
  assert.equal(view.result.current.contextMenu?.kind, 'object')
  assert.equal(view.result.current.contextMenuOpenRef.current, true)

  const listbox = document.createElement('div')
  const item = document.createElement('button')
  listbox.append(item)
  document.body.append(listbox)
  view.result.current.contextMenuListboxRef.current = listbox
  act(() => item.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })))
  act(() => item.dispatchEvent(new dom.window.Event('scroll', { bubbles: true })))
  assert.ok(view.result.current.contextMenu)

  const outside = document.createElement('button')
  document.body.append(outside)
  act(() => outside.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })))
  assert.equal(view.result.current.contextMenu, null)
  assert.equal(view.result.current.contextMenuOpenRef.current, false)

  act(() => view.result.current.openContextMenuRef.current({ x: 30, y: 40, key: 'cone' }))
  assert.deepEqual(selected, ['cone'])
  act(() => window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' })))
  assert.equal(view.result.current.contextMenu, null)
  listbox.remove()
  outside.remove()
})

test('a right-click in the view opens the part menu only on a part that is already selected', () => {
  const refs = noParts()
  let exclusive: string | null = null
  const view = renderHook(() => useEditorContextMenuSession({
    ...refs,
    allSelectedKeysRef: { current: () => (refs.selectedKeyRef.current ? [refs.selectedKeyRef.current] : []) },
    selectExclusiveRef: { current: (key: string | null) => { exclusive = key } }
  }))
  const small: PartRef = { objectId: 7, member: { kind: 'baked', partIndex: 1 } }
  const wedge: PartRef = { objectId: 7, member: { kind: 'baked', partIndex: 0 } }
  const rightClick = (part: PartRef) => {
    act(() => view.result.current.openContextMenuRef.current({ x: 1, y: 2, key: 'duo', part }))
    return view.result.current.contextMenu
  }

  // Nothing selected: the click means the object.
  assert.equal(rightClick(small)?.kind, 'object')
  assert.equal(exclusive, 'duo')

  // One selected part, held by the gizmo.
  refs.selectedKeyRef.current = 'duo'
  refs.gizmoPartRef.current = small
  assert.deepEqual(rightClick(small), {
    x: 1, y: 2, align: undefined, kind: 'parts', objectId: 7, members: [small.member]
  })
  assert.equal(rightClick(wedge)?.kind, 'object')

  // Several selected parts: the menu acts on all of them.
  refs.selectedKeyRef.current = null
  refs.gizmoPartRef.current = null
  refs.partSelectionRef.current = { objectId: 7, members: [wedge.member, small.member] }
  const menu = rightClick(small)
  assert.ok(menu?.kind === 'parts')
  assert.equal(menu.members.length, 2)
})

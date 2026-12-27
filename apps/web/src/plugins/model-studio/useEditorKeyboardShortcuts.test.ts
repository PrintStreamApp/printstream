import assert from 'node:assert/strict'
import test from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { GizmoMode } from './editorGeometry'

installJsdomGlobals()

const { renderHook } = await import('@testing-library/react')
const { useEditorKeyboardShortcuts } = await import('./useEditorKeyboardShortcuts')
const { seedEmptyEditorState, instanceFromStagedImport } = await import('./lib/editorModel')

function ref<T>(value: T) {
  return { current: value }
}

function makeInput(overrides: Record<string, unknown> = {}) {
  const calls: Record<string, unknown[]> = {}
  const spy = (name: string) => (...args: unknown[]) => { (calls[name] ??= []).push(args) }
  const plate = seedEmptyEditorState().plates[0]!
  const object = instanceFromStagedImport({
    importId: 'imp-1', name: 'A.stl', format: 'stl', triangleCount: 1,
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    parts: [{ name: 'A.stl', triangleCount: 1, bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, subtype: null }]
  })
  object.source = { kind: 'object' }
  object.objectId = 1
  plate.instances.push(object)
  const input = {
    enabledRef: ref(true),
    selectedKeyRef: ref<string | null>(object.key),
    partSelectedRef: ref(false),
    activePlateRef: ref(plate),
    selectionKeysRef: ref([object.key]),
    onDuplicate: spy('duplicate'),
    onCloneWithCount: spy('cloneWithCount'),
    onDelete: spy('delete'),
    onSelectAll: spy('selectAll'),
    onPasteInstances: spy('paste'),
    undoRef: ref(spy('undo')),
    redoRef: ref(spy('redo')),
    setGizmoModeRef: ref(spy('gizmo')),
    gizmoModeRef: ref<GizmoMode>('select'),
    onNudge: spy('nudge'),
    onRotateZ: spy('rotateZ'),
    viewportRef: ref<HTMLElement | null>(null),
    onArrangeAllPlates: spy('arrangeAll'),
    onArrangePlate: spy('arrangePlate'),
    onAutoOrient: spy('autoOrient'),
    materialCountRef: ref(4),
    onPickMaterial: spy('material'),
    onFitView: spy('fitView'),
    ...overrides
  }
  return { input, calls }
}

function press(key: string, opts: KeyboardEventInit = {}, target: EventTarget = window) {
  // jsdom exposes KeyboardEvent on `window`, not as a bare global.
  const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts })
  target.dispatchEvent(event)
  return event
}

test('Delete deletes the selection; Ctrl+Z/Shift undo and redo', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('Delete')
  assert.equal(calls.delete?.length, 1)
  press('z', { ctrlKey: true })
  press('z', { ctrlKey: true, shiftKey: true })
  assert.equal(calls.undo?.length, 1)
  assert.equal(calls.redo?.length, 1)
})

test('Delete fires over a PART selection, which nulls the object key', () => {
  // The bulk part path clears `selectedKey` on purpose (object and part selection are different
  // modes and never coexist), so gating Delete on the object key alone made the key do nothing over
  // a visible multi-part selection: the handler was reached only when an object was also selected.
  const { input, calls } = makeInput({
    selectedKeyRef: ref<string | null>(null),
    partSelectedRef: ref(true)
  })
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('Delete')
  assert.equal(calls.delete?.length, 1, 'Delete did nothing over a part selection')
  // The key is null: only the caller knows which parts are selected, and it reads them itself.
  assert.deepEqual(calls.delete?.[0], [null])
})

test('with nothing selected at all, Delete stays inert', () => {
  const { input, calls } = makeInput({
    selectedKeyRef: ref<string | null>(null),
    partSelectedRef: ref(false)
  })
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('Delete')
  assert.equal(calls.delete, undefined)
})

test('cut then paste works even after the selection is gone (in-memory clipboard)', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('x', { ctrlKey: true })
  assert.equal(calls.delete?.length, 1, 'cut deletes')
  // Selection is now empty, but the clipboard still holds the cut object.
  input.selectedKeyRef.current = null
  input.selectionKeysRef.current = []
  press('v', { ctrlKey: true })
  press('v', { ctrlKey: true })
  assert.equal(calls.paste?.length, 2, 'paste repeats from the clipboard')
  // Each paste produced a fresh instance with its own key.
  const first = (calls.paste![0] as unknown[])[0] as Array<{ key: string }>
  const second = (calls.paste![1] as unknown[])[0] as Array<{ key: string }>
  assert.notEqual(first[0]!.key, second[0]!.key)
})

test('shortcuts do not fire while typing in a field', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  const field = document.createElement('input')
  document.body.appendChild(field)
  press('Delete', {}, field)
  press('a', { ctrlKey: true }, field)
  assert.equal(calls.delete, undefined)
  assert.equal(calls.selectAll, undefined)
})

test('shortcuts are inert when disabled', () => {
  const { input, calls } = makeInput({ enabledRef: ref(false) })
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('Delete')
  press('ArrowRight')
  assert.equal(calls.delete, undefined)
  assert.equal(calls.nudge, undefined)
})

test('transform keys use one shortcut listener with coarse and fine movement', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))

  assert.equal(press('ArrowLeft').defaultPrevented, true)
  press('ArrowRight', { shiftKey: true })
  press('ArrowUp', { ctrlKey: true })
  press('ArrowDown', { metaKey: true })
  press('[')
  press(']')
  press('PageUp')
  press('PageDown')

  // BambuStudio's steps: 10 mm, and 1 mm with Shift. Ctrl's 0.1 mm is ours.
  assert.deepEqual(calls.nudge, [[-10, 0], [1, 0], [0, 0.1], [0, -0.1]])
  const rotationStep = (calls.rotateZ?.[0] as number[])[0]!
  assert.ok(rotationStep > 0)
  const quarter = Math.PI / 4
  assert.deepEqual(calls.rotateZ, [[rotationStep], [-rotationStep], [quarter], [-quarter]])

  const field = document.createElement('input')
  document.body.appendChild(field)
  press('ArrowLeft', {}, field)
  assert.equal(calls.nudge?.length, 4)
  input.selectedKeyRef.current = null
  press('ArrowLeft')
  assert.equal(calls.nudge?.length, 4)
})

test('M/R/S switch the gizmo only with a selection', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('r')
  assert.deepEqual(calls.gizmo?.at(-1), ['rotate'])
  input.selectedKeyRef.current = null
  press('s')
  assert.equal(calls.gizmo?.length, 1, 'no gizmo switch without a selection')
})

test('Ctrl+K clones with a count, and only with a selection', () => {
  // BambuStudio's own binding (`KBShortcutsDialog.cpp`: ctrl + "K"). Distinct from Ctrl+D, which
  // makes exactly one LINKED copy: Studio's clone prompts for a number and makes independent ones.
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  const event = press('k', { ctrlKey: true })
  assert.equal(calls.cloneWithCount?.length, 1)
  assert.equal(calls.duplicate, undefined, 'Ctrl+K must not also fire the plain duplicate')
  assert.equal(event.defaultPrevented, true, 'the browser default was left to fire')

  input.selectedKeyRef.current = null
  press('k', { ctrlKey: true })
  assert.equal(calls.cloneWithCount?.length, 1, 'cloned with nothing selected')
})

test('a bare K is left to the viewport rather than cloning', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('k')
  assert.equal(calls.cloneWithCount, undefined)
})

test('M/R/S toggle back to resting, matching the rail and Studio', () => {
  // Studio's `handle_shortcut` ends in `open_gizmo` (`GLGizmosManager.cpp:494`) -- the same call
  // the toolbar makes -- and `open_gizmo` flips to `Undefined` when the requested gizmo is already
  // current (`:366`). Written as plain sets, the keyboard was the one affordance that could never
  // reach the resting mode.
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))

  press('m')
  assert.deepEqual(calls.gizmo?.[0], ['translate'], 'from resting, M picks Move')

  input.gizmoModeRef.current = 'translate'
  press('m')
  assert.deepEqual(calls.gizmo?.[1], ['select'], 'M again returns to resting')

  // A DIFFERENT tool key still switches rather than toggling.
  press('r')
  assert.deepEqual(calls.gizmo?.[2], ['rotate'])
})

test('Escape is NOT handled here, because it never gets here', () => {
  // The editor renders inside a Joy `Modal`, whose keydown handler calls `stopPropagation()` on
  // Escape ("Swallow the event, in case someone is listening for the escape key on the body" --
  // `@mui/base/unstable_useModal`), so it never bubbles to this window listener. A two-stage Escape
  // WAS written here and shipped green, because a test that mounts this hook with no Modal around it
  // proves only that the code runs, not that the key arrives. Confirmed in a real browser: pressing
  // Escape in the editor fired a window CAPTURE probe and never the bubble one, left the tool on
  // Move, and raised the editor's own close prompt.
  // The behaviour now lives in `EditorView`'s `Modal.onClose`, over `editorEscapeAction`.
  const { input, calls } = makeInput({ gizmoModeRef: ref<GizmoMode>('translate') })
  renderHook(() => useEditorKeyboardShortcuts(input))

  press('Escape')
  assert.equal(calls.gizmo, undefined, 'Escape must not be claimed here; the Modal owns it')
})

test('A arranges, Shift+A arranges the plate, Shift+R orients, and an open tool keeps A to itself', () => {
  const { input, calls } = makeInput({ selectedKeyRef: ref<string | null>(null) })
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('a')
  press('A', { shiftKey: true })
  press('R', { shiftKey: true })
  assert.deepEqual([calls.arrangeAll?.length, calls.arrangePlate?.length, calls.autoOrient?.length], [1, 1, 1])
  assert.equal(calls.gizmo, undefined, 'Shift+R is not the Rotate tool')
  press('a', { repeat: true })
  input.gizmoModeRef.current = 'translate'
  press('a')
  assert.equal(calls.arrangeAll?.length, 1)
})

test('F and C open their tools for a selection, and leave the browser its combinations', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('f')
  press('c')
  assert.deepEqual(calls.gizmo, [['layFace'], ['cut']])
  for (const [key, held] of [['f', { ctrlKey: true }], ['r', { ctrlKey: true }], ['1', { ctrlKey: true }], ['a', { altKey: true }],
    ['ArrowLeft', { altKey: true }], ['[', { metaKey: true }]] as const) {
    assert.equal(press(key, held).defaultPrevented, false, `${key} with ${Object.keys(held)[0]}`)
  }
  assert.equal(calls.gizmo?.length, 2)
  assert.equal(calls.nudge ?? calls.rotateZ ?? calls.material, undefined)
})

test('the number keys pick a material, waiting only while a longer number is possible', async () => {
  const { input, calls } = makeInput()
  const view = renderHook(() => useEditorKeyboardShortcuts(input))
  press('3')
  press('7')
  assert.deepEqual(calls.material, [[3]], '7 is no material of this project')
  input.materialCountRef.current = 14
  press('1')
  press('2')
  assert.deepEqual(calls.material, [[3], [12]])
  press('0')
  assert.deepEqual(calls.material?.at(-1), [10], 'a first 0 is material 10')
  press('1')
  assert.equal(calls.material?.length, 3)
  await new Promise((resolve) => setTimeout(resolve, 560))
  assert.deepEqual(calls.material?.at(-1), [1])
  view.unmount()
})

test('keys pressed in a menu or a dialog on top belong to it', () => {
  const editor = document.createElement('div')
  editor.setAttribute('role', 'dialog')
  editor.innerHTML = '<section></section><ul role="menu"><li tabindex="0"></li></ul><button></button>'
  const other = document.createElement('div')
  other.setAttribute('role', 'dialog')
  other.innerHTML = '<button></button>'
  document.body.append(editor, other)
  const { input, calls } = makeInput({ viewportRef: ref<HTMLElement | null>(editor.querySelector('section')) })
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('a', {}, other.querySelector('button')!)
  press('Delete', {}, other.querySelector('button')!)
  press('a', {}, editor.querySelector('li')!)
  assert.deepEqual(calls, {})
  press('a', {}, editor.querySelector('button')!)
  assert.equal(calls.arrangeAll?.length, 1)
  editor.remove()
  other.remove()
})

test('Z frames the view once per press, with or without a selection, and Ctrl+Z still undoes', () => {
  const { input, calls } = makeInput()
  renderHook(() => useEditorKeyboardShortcuts(input))
  press('z')
  press('z', { repeat: true })
  input.selectedKeyRef.current = null
  press('Z')
  press('z', { ctrlKey: true })
  assert.deepEqual([calls.fitView?.length, calls.undo?.length], [2, 1])
})

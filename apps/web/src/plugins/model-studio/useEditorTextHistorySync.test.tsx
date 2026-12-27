import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import { defaultTextInfo } from '@printstream/shared/three-mf'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { addedPartHostId, instanceFromStagedImport, seedEmptyEditorState, type EditorAddedPart } from './lib/editorModel'
import type { TextToolValue } from './lib/textToolValue'

const dom = installJsdomGlobals()
const { cleanup, renderHook } = await import('@testing-library/react')
const { useEditorTextHistorySync } = await import('./useEditorTextHistorySync')

afterEach(cleanup)
after(() => dom.window.close())

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
const staged: StagedImport = {
  importId: 'host', name: 'Host', format: 'stl', triangleCount: 1, bounds,
  parts: [{ name: 'Body', triangleCount: 1, bounds, subtype: null }]
}
const typed: TextToolValue = {
  text: 'Third', family: 'DejaVu Sans', bold: true, italic: false, fontSize: 10, thickness: 2, textGap: 0,
  rotateAngle: 0, embeddedDepth: 0, surfaceMode: 'surface', operation: 'normal_part'
}

/** A Text tool open on the added part `text`, with undo reachable by moving the restore token. */
function openTool() {
  const state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged)
  state.plates[0]!.instances.push(instance)
  const part = {
    key: 'text', textInfo: defaultTextInfo('Third', 'DejaVu Sans'), subtype: 'normal_part',
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
  } as EditorAddedPart
  state.addedParts = { [addedPartHostId(instance)!]: [part] }
  const shown: TextToolValue[] = []
  const modes: string[] = []
  const objects: Array<string | null> = []
  const options = {
    mode: 'text' as const, restoreToken: 0, value: typed, stateRef: { current: state },
    activePlateIndex: state.plates[0]!.index, editingPartKey: 'text' as string | null,
    editingObjectKey: null as string | null, selectedKey: instance.key,
    pointedRef: { current: { point: 1 } as unknown }, loadedValueRef: { current: null as TextToolValue | null },
    setValue: (value: TextToolValue) => { shown.push(value) }, dropEdits: () => {},
    setEditingObject: (key: string | null) => { objects.push(key) }, setMode: (mode: string) => { modes.push(mode) }
  }
  const view = renderHook(() => useEditorTextHistorySync(options))
  return { options, instance, part, state, shown, modes, objects, view }
}

test('undo inside the Text tool shows the earlier text as loaded, not as an edit', () => {
  const { options, part, shown, modes, view } = openTool()
  assert.equal(shown.length, 0)
  part.textInfo = { ...defaultTextInfo('Second', 'DejaVu Sans'), fontSize: 14 }
  options.restoreToken = 1
  view.rerender()
  assert.equal(shown[0]?.text, 'Second')
  assert.equal(shown[0]?.fontSize, 14)
  assert.equal(options.loadedValueRef.current, shown[0])
  assert.equal(options.pointedRef.current, null)
  assert.deepEqual(modes, [])
})

test('a standalone text is followed to the object undo brought back', () => {
  const { options, instance, shown, objects, view } = openTool()
  instance.textInfo = defaultTextInfo('Second', 'DejaVu Sans')
  Object.assign(options, { editingPartKey: null, editingObjectKey: 'the-undone-object', restoreToken: 1 })
  view.rerender()
  assert.equal(shown[0]?.text, 'Second')
  assert.deepEqual(objects, [instance.key])
})

test('undoing the text itself closes the tool', () => {
  const { options, state, shown, modes, view } = openTool()
  state.addedParts = {}
  options.restoreToken = 1
  view.rerender()
  assert.equal(shown.length, 0)
  assert.deepEqual(modes, ['select'])
})

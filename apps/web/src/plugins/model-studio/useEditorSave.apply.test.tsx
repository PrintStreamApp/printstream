/** Apply sends the edit to the server, which then has to hold its meshes and accept its size. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { MAX_ADDED_PARTS, type SceneEdit } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { drawnObject, sceneWith } from './lib/objectScene.testkit'
import type { EditorState } from './lib/editorModel'

const dom = installJsdomGlobals()
const React = (await import('react')).default
const { act, cleanup, render } = await import('@testing-library/react')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { useEditorSave } = await import('./useEditorSave')

afterEach(cleanup)
after(() => dom.window.close())

async function apply(addedParts: number): Promise<string[]> {
  const events: string[] = []
  const state = sceneWith(drawnObject(1, [{ name: 'Sign', boxes: [[0, 0, 4]] }]).instance)
  state.addedParts = { 1: Array(addedParts).fill({ key: 'x' }) } as unknown as EditorState['addedParts']
  let save!: ReturnType<typeof useEditorSave>
  function Probe() {
    save = useEditorSave({
      stateRef: { current: state } as React.MutableRefObject<EditorState | null>,
      sliceConfigRef: { current: undefined }, dirtyRef: { current: true },
      importStore: { ensureStaged: async (ids) => { events.push(`staged ${[...ids].join()}`) } },
      saveTarget: { isLibraryBacked: false, persist: async () => null, exportBytes: async () => new Uint8Array() },
      captureSavePoint: () => { throw new Error('Apply is no save') }, markSaved: () => {},
      buildSceneEditOut: () => ({ plates: [], instances: [], addedParts: [{ objectId: 1, meshImportId: 'letter' }] }) as unknown as SceneEdit,
      captureAllPlateThumbnails: async () => [], worldFootprintCenterFor: () => null,
      baseFileId: 'file-1', baseVersionId: null, saveAsBridgeId: null, editorBorn: false,
      onApply: () => { events.push('applied') }, onSaved: undefined, onSavedAs: undefined, onClose: () => {}, confirm: async () => true
    })
    return null
  }
  render(<QueryClientProvider client={new QueryClient()}><Probe /></QueryClientProvider>)
  await act(async () => { save.handleApply() })
  for (let round = 0; round < 100 && save.saving; round += 1) {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
  }
  return events
}

test('an edit is applied once the server holds its meshes, and not at all when it has too many parts', async () => {
  assert.deepEqual(await apply(1), ['staged letter', 'applied'])
  cleanup()
  assert.deepEqual(await apply(MAX_ADDED_PARTS + 1), [])
})

/**
 * What happens to a change that lands while a save is being written.
 *
 * The save dialog keeps the user's hands off the project, but not work that was started before it:
 * an arrangement or an Auto-orient finishes when it finishes. The file holds the project as the save
 * read it, so the save point it adopts has to be from then.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { SceneEdit } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { seedEmptyEditorState, type EditorState } from './lib/editorModel'
import { EditorHistoryModel } from './editorHistoryModel'
import type { EditorSavePoint } from './useEditorHistory'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { act, cleanup, render } = await import('@testing-library/react')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { useEditorSave } = await import('./useEditorSave')

afterEach(() => { cleanup() })
after(() => { dom.window.close() })

/** A project with one unsaved edit, whose file is written only when the test says so. */
function mountSave(options: { answer?: boolean } = {}) {
  const model = new EditorHistoryModel()
  model.record({ state: null, sliceConfig: null })
  const dirtyRef = { current: model.isDirty }
  const asked: string[] = []
  const openedOn: string[] = []
  let finishWriting!: () => void
  const writing = new Promise<void>((resolve) => { finishWriting = resolve })
  let save!: ReturnType<typeof useEditorSave>

  function Probe() {
    save = useEditorSave({
      stateRef: { current: seedEmptyEditorState() } as React.MutableRefObject<EditorState | null>,
      sliceConfigRef: { current: undefined },
      importStore: { ensureStaged: async () => {} },
      dirtyRef,
      saveTarget: {
        isLibraryBacked: false,
        persist: async () => { await writing; return { id: 'new', name: 'Copy' } as never },
        exportBytes: async () => new Uint8Array()
      },
      hasMaterials: () => true,
      captureSavePoint: (): EditorSavePoint => ({ ...model.savePoint(), retargetSignature: null }),
      markSaved: (point) => { model.markSaved(point); dirtyRef.current = model.isDirty },
      buildSceneEditOut: () => ({} as SceneEdit),
      captureAllPlateThumbnails: async () => [],
      worldFootprintCenterFor: () => null,
      baseFileId: 'file-1',
      baseVersionId: null,
      saveAsBridgeId: null,
      editorBorn: false,
      onApply: undefined,
      onSaved: undefined,
      onSavedAs: (file) => { openedOn.push(file.id) },
      onClose: () => {},
      confirm: async (dialog) => { asked.push(String(dialog.title)); return options.answer ?? false }
    })
    return null
  }
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>)
  return {
    model, asked, openedOn,
    /** Start a save, let `meanwhile` happen while it writes, and let it finish. */
    async save(start: (save: ReturnType<typeof useEditorSave>) => void, meanwhile: () => void) {
      await act(async () => { start(save); await new Promise((resolve) => { setTimeout(resolve, 60) }) })
      assert.equal(save.saving, true)
      await act(async () => {
        meanwhile()
        dirtyRef.current = model.isDirty
        finishWriting()
        await new Promise((resolve) => { setTimeout(resolve, 20) })
      })
      assert.equal(save.saving, false)
    }
  }
}

const arrangementLands = (model: EditorHistoryModel) => () => model.record({ state: null, sliceConfig: null })

test('a new version leaves a change that landed while it was written marked as unsaved', async () => {
  const quiet = mountSave()
  await quiet.save((save) => save.handleSaveVersion(), () => {})
  assert.equal(quiet.model.isDirty, false)
  cleanup()

  const changed = mountSave()
  await changed.save((save) => save.handleSaveVersion(), arrangementLands(changed.model))
  assert.equal(changed.model.isDirty, true)
})

test('Save as asks before it re-opens on a file that lacks the latest change', async () => {
  const quiet = mountSave()
  await quiet.save((save) => save.handleSaveAs('Copy', null), () => {})
  assert.deepEqual([quiet.asked, quiet.openedOn], [[], ['new']])
  cleanup()

  const stays = mountSave({ answer: false })
  await stays.save((save) => save.handleSaveAs('Copy', null), arrangementLands(stays.model))
  assert.deepEqual([stays.asked, stays.openedOn], [['Something changed while saving'], []])
  assert.equal(stays.model.isDirty, true)
  cleanup()

  const goesOn = mountSave({ answer: true })
  await goesOn.save((save) => save.handleSaveAs('Copy', null), arrangementLands(goesOn.model))
  assert.deepEqual(goesOn.openedOn, ['new'])
})

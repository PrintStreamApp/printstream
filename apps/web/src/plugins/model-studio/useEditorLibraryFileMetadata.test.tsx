import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { ReactNode } from 'react'
import { threeMfIndexSchema } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { seedEmptyEditorState, type EditorState } from './lib/editorModel'

const dom = installJsdomGlobals()
const { cleanup, renderHook, waitFor } = await import('@testing-library/react')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { useEditorLibraryFileMetadata } = await import('./useEditorLibraryFileMetadata')

afterEach(cleanup)
after(() => dom.window.close())

test('repair reasons follow the opened version and disappear when repaired in this session', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  // The row of a version that has since been replaced. The session must open on the current one: its
  // counter decides whether a later save is accused of overwriting somebody else's.
  client.setQueryData(['library-file', 'file-1'], {
    file: { name: 'Replaced.3mf', needsSettingsRepair: false, currentVersionNumber: 1 }
  })
  globalThis.fetch = async () => new Response(JSON.stringify({
    file: {
      name: 'Model.3mf',
      needsSettingsRepair: true,
      settingsRepairReasons: ['flushMatrix'],
      unrepairableSettingsRepairReasons: [],
      currentVersionNumber: 2
    }
  }), { headers: { 'content-type': 'application/json' } })
  const sourceIndex = threeMfIndexSchema.parse({
    plates: [],
    projectFilaments: [],
    compatiblePrinterModels: [],
    settingsRepairReasons: ['filamentPhysics', 'inheritsGroup'],
    unrepairableSettingsRepairReasons: ['inheritsGroup']
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const view = renderHook(
    ({ baseVersionId, state }: { baseVersionId: string | null; state: EditorState }) => (
      useEditorLibraryFileMetadata({
        baseFileId: 'file-1',
        baseVersionId,
        isNewProject: false,
        bridgeId: null,
        folderId: null,
        sourceIndex,
        repairReasons: [],
        unrepairableRepairReasons: [],
        state
      })
    ),
    { initialProps: { baseVersionId: null as string | null, state: seedEmptyEditorState() }, wrapper }
  )
  assert.equal(view.result.current.baseFileQuery.data, undefined, 'the replaced row must not open the session')
  await waitFor(() => assert.equal(view.result.current.baseFileQuery.data?.file.currentVersionNumber, 2))
  assert.deepEqual(view.result.current.settingsRepairReasons, ['flushMatrix'])
  assert.equal(view.result.current.projectName, 'Model.3mf')
  assert.equal(view.result.current.saveAsSuggestedName, 'Model')

  view.rerender({ baseVersionId: 'older-version', state: seedEmptyEditorState() })
  assert.deepEqual(view.result.current.settingsRepairReasons, ['filamentPhysics', 'inheritsGroup'])
  assert.deepEqual(view.result.current.unrepairableRepairReasonsResolved, ['inheritsGroup'])

  view.rerender({
    baseVersionId: 'older-version',
    state: { ...seedEmptyEditorState(), settingsRepairStaged: true, repairedFilamentConfigs: {} }
  })
  assert.deepEqual(view.result.current.settingsRepairReasons, [])
  client.clear()
})

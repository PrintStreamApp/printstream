/**
 * Opening a library file must never show or use details cached from another version of it.
 *
 * Regression cover for a 3MF uploaded over an existing file: the slice dialog opened on the replaced
 * version's cached details, selected that version's process preset, and was left with a blank field
 * when the new version's details arrived and no longer contained it.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { ReactNode } from 'react'
import { buildProjectSlicingPresetId, type SlicingPresetSummary, type ThreeMfIndex } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals({ url: 'http://localhost/library' })
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { useLibraryPlatesQuery, useOpenedLibraryFileQuery, useOpenFileReplacements } = await import('./libraryFileReads')
const { useProcessProfileSelection } = await import('../components/library/useProcessProfileSelection')

const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})
after(() => dom.window.close())

const PLATES_KEY = ['library-plates', 'file-1', 'current']
const OLD_PRESET = '0.20mm Standard @BBL H2D - Ryan'
const NEW_PRESET = '0.20mm Balanced Strength @BBL H2D'
const NOZZLES = [0.4]

/** What the plates route answers for a version whose project uses this process preset. */
function indexFor(processProfileName: string): ThreeMfIndex {
  return { plates: [], projectFilaments: [], compatiblePrinterModels: [], processProfileName } as unknown as ThreeMfIndex
}

function createClient() {
  // `gcTime: Infinity` so no cache timer outlives the test.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return { client, wrapper }
}

/** Answer every request with the body `read` returns at that moment. */
function serve(read: () => unknown, status: () => number = () => 200): void {
  globalThis.fetch = async () => {
    return new Response(JSON.stringify(read()), { status: status(), headers: { 'content-type': 'application/json' } })
  }
}

/** The slice dialog's own composition: the file's index feeds the process preset choice. */
function useOpenedProcess() {
  const platesQuery = useLibraryPlatesQuery({ fileId: 'file-1' })
  const name = platesQuery.data?.processProfileName
  const profiles: SlicingPresetSummary[] = name
    ? [{ id: buildProjectSlicingPresetId('process', name), source: 'project', kind: 'process', name } as unknown as SlicingPresetSummary]
    : []
  const selection = useProcessProfileSelection({
    processProfiles: profiles,
    printerCompatibleProcessProfiles: profiles,
    selectedMachineProfile: null,
    selectedPrinterModel: 'H2D',
    selectedNozzleDiameters: NOZZLES,
    plateType: 'Textured PEI Plate',
    bakedProcessProfileName: name,
    projectPresetsReady: platesQuery.data != null
  })
  return { shown: name, selected: selection.selectedProcessProfile?.name ?? null, id: selection.processProfileId }
}

for (const [situation, prepare] of [
  // Read long enough ago that opening reads it again, with no word that the file changed.
  ['the replacement was never announced', () => undefined],
  // Another tab, a restore or a version delete: every one of them is announced as a library change.
  ['the replacement was announced', (client: InstanceType<typeof QueryClient>) => client.invalidateQueries({ queryKey: ['library-plates'] })]
] as const) {
  test(`opening a replaced file selects the new version's process preset when ${situation}`, async () => {
    const { client, wrapper } = createClient()
    client.setQueryData(PLATES_KEY, indexFor(OLD_PRESET), { updatedAt: Date.now() - 30_000 })
    await prepare(client)
    serve(() => indexFor(NEW_PRESET))

    const seen: Array<string | undefined> = []
    const view = renderHook(() => {
      const opened = useOpenedProcess()
      seen.push(opened.shown ?? undefined)
      return opened
    }, { wrapper })

    await waitFor(() => assert.equal(view.result.current.shown, NEW_PRESET))
    assert.equal(view.result.current.selected, NEW_PRESET, 'the field must not be blank')
    assert.equal(view.result.current.id, buildProjectSlicingPresetId('process', NEW_PRESET))
    assert.ok(!seen.includes(OLD_PRESET), 'the replaced version must never be shown')
    await act(async () => client.clear())
  })
}

test('a failed read on opening reports the error instead of the cached version', async () => {
  const { client, wrapper } = createClient()
  client.setQueryData(PLATES_KEY, indexFor(OLD_PRESET))
  serve(() => ({ error: 'Bridge offline.' }), () => 503)

  const view = renderHook(() => useLibraryPlatesQuery({ fileId: 'file-1' }), { wrapper })
  assert.equal(view.result.current.isPending, true)
  await waitFor(() => assert.equal(view.result.current.isError, true))
  assert.equal(view.result.current.data, undefined)
  assert.equal(view.result.current.isPending, false)
  client.clear()
})

test('an unchanged file still settles, although the new read equals the cached one', async () => {
  const { client, wrapper } = createClient()
  client.setQueryData(PLATES_KEY, indexFor(OLD_PRESET))
  serve(() => indexFor(OLD_PRESET))

  const view = renderHook(() => useLibraryPlatesQuery({ fileId: 'file-1' }).data?.processProfileName, { wrapper })
  await waitFor(() => assert.equal(view.result.current, OLD_PRESET))
  client.clear()
})

test('once open, a refetch never puts the surface back into its loading state', async () => {
  const { client, wrapper } = createClient()
  let preset = OLD_PRESET
  serve(() => indexFor(preset))
  const loading: boolean[] = []
  const view = renderHook(() => {
    const query = useLibraryPlatesQuery({ fileId: 'file-1' })
    loading.push(query.isPending)
    return query.data?.processProfileName
  }, { wrapper })
  await waitFor(() => assert.equal(view.result.current, OLD_PRESET))

  const settledAt = loading.length
  preset = NEW_PRESET
  await act(async () => client.invalidateQueries({ queryKey: ['library-plates'] }))
  await waitFor(() => assert.equal(view.result.current, NEW_PRESET))
  assert.ok(loading.slice(settledAt).every((pending) => !pending))
  client.clear()
})

test('cached plates that name the wanted version are used without waiting, and no others are', () => {
  const { client, wrapper } = createClient()
  client.setQueryData(PLATES_KEY, { ...indexFor(OLD_PRESET), sourceFileUploadedAt: 'v1' })
  serve(() => indexFor(NEW_PRESET))
  const open = (reuseVersion: string) => renderHook(
    () => useLibraryPlatesQuery({ fileId: 'file-1' }, { reuseVersion }).data?.processProfileName,
    { wrapper }
  )
  const wanted = open('v1')
  assert.equal(wanted.result.current, OLD_PRESET)
  wanted.unmount()
  const other = open('v2')
  assert.equal(other.result.current, undefined)
  other.unmount()
  client.clear()
})

test('a file opened by id waits for its current row', async () => {
  const { client, wrapper } = createClient()
  client.setQueryData(['library-file', 'file-1'], { file: { id: 'file-1', uploadedAt: 'v1' } })
  serve(() => ({ file: { id: 'file-1', uploadedAt: 'v2' } }))
  const view = renderHook(() => useOpenedLibraryFileQuery('file-1').data?.file.uploadedAt, { wrapper })
  assert.equal(view.result.current, undefined)
  await waitFor(() => assert.equal(view.result.current, 'v2'))
  client.clear()
})

test('an open file counts as replaced once per new version, and not for a re-read of the same one', async () => {
  const { client, wrapper } = createClient()
  let version = 'v1'
  serve(() => ({ ...indexFor(OLD_PRESET), sourceFileUploadedAt: version }))
  const view = renderHook(() => ({
    replacements: useOpenFileReplacements({ fileId: 'file-1' }),
    shown: useLibraryPlatesQuery({ fileId: 'file-1' }).data?.sourceFileUploadedAt
  }), { wrapper })
  const announceChange = () => act(async () => client.invalidateQueries({ queryKey: ['library-plates'] }))

  await waitFor(() => assert.equal(view.result.current.shown, 'v1'))
  assert.equal(view.result.current.replacements, 0, 'opening is not a replacement')
  await announceChange()
  assert.equal(view.result.current.replacements, 0)

  version = 'v2'
  await announceChange()
  await waitFor(() => assert.equal(view.result.current.replacements, 1))

  // Deleting the current version brings the earlier one, and its identity, back.
  version = 'v1'
  await announceChange()
  await waitFor(() => assert.equal(view.result.current.replacements, 2))
  client.clear()
})

/**
 * The slice dialog while its file is replaced underneath it: it starts over on the new version and
 * says why, instead of keeping choices made for content that is gone.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { LibraryFile, SlicingCapabilities } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals({ url: 'http://localhost/library' })

// ScrollableDialogBody measures overflow via rAF, which jsdom does not provide.
const animationFrameWindow = dom.window as unknown as {
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}
animationFrameWindow.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0) as unknown as number
animationFrameWindow.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)

const React = (await import('react')).default
const { act, cleanup, render, screen, waitFor } = await import('@testing-library/react')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { MemoryRouter } = await import('react-router-dom')
const { SliceFileModal } = await import('./SliceFileModal')

const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})
after(() => dom.window.close())

const OLD_PRESET = '0.20mm Standard @BBL H2D - Ryan'
const NEW_PRESET = '0.20mm Balanced Strength @BBL H2D'
const REPLACED = 'This file was replaced'

const CAPABILITIES = {
  configured: true,
  healthy: true,
  slicerName: 'Bambu Studio',
  defaultTargetId: 'engine',
  targets: [{ id: 'engine', label: 'Bambu Studio', version: '02.09.02.65', slicerName: 'Bambu Studio' }],
  maxConcurrentJobs: 1,
  maxQueuedJobs: 1,
  targetModes: ['manualProfile'],
  engineInstall: null
} as unknown as SlicingCapabilities

function fileRow(uploadedAt: string, needsSettingsRepair: boolean): LibraryFile {
  return {
    id: 'file-1',
    name: 'Case.3mf',
    kind: '3mf',
    sizeBytes: 1,
    uploadedAt,
    needsSettingsRepair,
    currentVersionNumber: 1,
    folderId: null,
    thumbnailPath: null,
    compatiblePrinterModels: ['H2D'],
    plateTypeChips: [],
    nozzleSizeChips: [],
    projectFilamentChips: []
  } as unknown as LibraryFile
}

/** Serve one version of the file at a time, the way the API does. */
function serveFile() {
  const state = { uploadedAt: '2026-12-30T10:00:00.000Z', processProfileName: OLD_PRESET, needsSettingsRepair: true }
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), 'http://localhost').pathname
    let body: unknown = null
    if (path.endsWith('/plates')) {
      body = {
        plates: [{ index: 1, name: null, hasThumbnail: false, plateType: null, nozzleSizes: ['0.4'], filaments: [], objects: [] }],
        projectFilaments: [],
        compatiblePrinterModels: ['H2D'],
        supportFilamentIds: [],
        printerProfileName: 'Bambu Lab H2D 0.4 nozzle',
        processProfileName: state.processProfileName,
        sourceFileUploadedAt: state.uploadedAt
      }
    } else if (path === '/api/slicing/profiles') {
      body = { profiles: [{ id: 'builtin:machine:h2d', source: 'builtin', kind: 'machine', name: 'Bambu Lab H2D 0.4 nozzle', compatiblePrinterModels: ['H2D'], nozzleDiameters: [0.4] }] }
    } else if (path === '/api/library/file-1') {
      body = { file: fileRow(state.uploadedAt, state.needsSettingsRepair) }
    }
    return new Response(JSON.stringify(body ?? { error: 'Not found.' }), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } })
  }
  return state
}

function openDialog(versionId: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <SliceFileModal
          file={fileRow('2026-12-30T10:00:00.000Z', true)}
          versionId={versionId}
          flow="print"
          printers={[]}
          capabilities={CAPABILITIES}
          capabilitiesLoading={false}
          capabilitiesError={null}
          submitting={false}
          submitAction={null}
          submitError={null}
          onClose={() => undefined}
          onSubmit={() => undefined}
        />
      </QueryClientProvider>
    </MemoryRouter>
  )
  return client
}

/** Every value the dialog's fields show, wherever the control keeps it. */
function shownValues(): string {
  const inputs = [...document.querySelectorAll('input')].map((input) => input.value)
  return [...inputs, document.body.textContent ?? ''].join('\n')
}

const announceChange = (client: InstanceType<typeof QueryClient>) =>
  act(async () => client.invalidateQueries({ queryKey: ['library-plates'] }))

test('a file replaced while its slice dialog is open restarts the dialog and says why', async () => {
  const served = serveFile()
  const client = openDialog()
  await waitFor(() => assert.ok(shownValues().includes(OLD_PRESET)))
  assert.equal(screen.queryByText(REPLACED), null)

  Object.assign(served, { uploadedAt: '2026-12-30T11:00:00.000Z', processProfileName: NEW_PRESET, needsSettingsRepair: false })
  await announceChange(client)

  await waitFor(() => assert.ok(shownValues().includes(NEW_PRESET), 'the process field must not be blank'))
  assert.ok(!shownValues().includes(OLD_PRESET))
  assert.ok(screen.getByText(REPLACED))
  // The row the dialog was handed said the old version needs a repair; the new one does not.
  await waitFor(() => assert.equal(screen.queryAllByRole('alert').length, 1))
  client.clear()
})

test('a library change that leaves the file alone does not restart the dialog', async () => {
  serveFile()
  const client = openDialog()
  await waitFor(() => assert.ok(shownValues().includes(OLD_PRESET)))
  await announceChange(client)
  assert.equal(screen.queryByText(REPLACED), null)
  assert.ok(shownValues().includes(OLD_PRESET))
  client.clear()
})

test('a dialog on an archived version ignores a change to the file', async () => {
  const served = serveFile()
  const client = openDialog('version-1')
  await waitFor(() => assert.ok(shownValues().includes(OLD_PRESET)))
  served.uploadedAt = '2026-12-30T11:00:00.000Z'
  await announceChange(client)
  assert.equal(screen.queryByText(REPLACED), null)
  client.clear()
})

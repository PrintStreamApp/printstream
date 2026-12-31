/**
 * Picking a library file in the order template editor: the template must require a plate the
 * file really has, and a file picked a moment ago is not a missing one. Regression cover for a
 * file exported from plate 7 of a larger project, which was saved as "plate 1" and refused.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { LibraryFile, OrderTemplateCreateInput } from '@printstream/shared'
import { installJsdomGlobals } from '../../../test-utils/jsdom'

const FILE: LibraryFile = {
  id: 'file-7',
  name: 'Tier Legs.gcode.3mf',
  kind: 'gcode',
  sizeBytes: 1024,
  uploadedAt: '2026-12-27T15:00:00.000Z',
  thumbnailPath: null,
  folderId: null,
  compatiblePrinterModels: [],
  plateTypeChips: [],
  nozzleSizeChips: [],
  projectFilamentChips: [],
  favorite: false,
  printCount: 0,
  lastPrintedAt: null
}

const PLATES = {
  plates: [{ index: 7, name: 'Tier Legs', filaments: [], objects: [] }],
  projectFilaments: [],
  sourceFileUploadedAt: FILE.uploadedAt
}

/**
 * Pick {@link FILE} for a new template, save, and return the items sent to the server.
 * `platesUnreadable` refuses the plate read, as an offline bridge does, after `PLATES` was
 * loaded long enough ago to be read again. `cachedPlates` is what was loaded then.
 */
async function createTemplateFromPickedFile({ platesUnreadable, cachedPlates = PLATES }: { platesUnreadable: boolean; cachedPlates?: typeof PLATES }) {
  const dom = installJsdomGlobals({ url: 'http://localhost/orders' })
  const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/react')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const { MemoryRouter } = await import('react-router-dom')
  const { CssVarsProvider } = await import('@mui/joy/styles')
  const { TemplateDialog } = await import('./OrderDialogs')
  const originalFetch = globalThis.fetch
  const saved: OrderTemplateCreateInput[] = []

  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost')
    const isPlatesRead = pathname === '/api/library/file-7/plates'
    const body = (() => {
      if (pathname === '/api/library/browse') return { mode: 'library', activeBridgeId: null, bridgeEntries: [], folders: [], files: [FILE] }
      if (pathname === '/api/library/folders') return { folders: [] }
      if (isPlatesRead) return platesUnreadable ? { error: 'Bridge offline.' } : PLATES
      if (pathname === '/api/plugins/orders/templates') {
        saved.push(JSON.parse(String(init?.body)) as OrderTemplateCreateInput)
        return { template: {} }
      }
      return { tags: [] }
    })()
    return new Response(JSON.stringify(body), {
      status: isPlatesRead && platesUnreadable ? 503 : 200,
      headers: { 'content-type': 'application/json' }
    })
  }

  // `gcTime: Infinity` so no cache timer outlives the test.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  if (platesUnreadable) client.setQueryData(['library-plates', FILE.id, 'current'], cachedPlates, { updatedAt: 1 })

  try {
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CssVarsProvider>
            {/* No saved template or order uses the file yet, so the page passes none in. */}
            <TemplateDialog files={[]} template={null} onClose={() => {}} onSaved={() => {}} />
          </CssVarsProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )

    fireEvent.change(view.getAllByRole('textbox')[0]!, { target: { value: 'Stand' } })
    fireEvent.click(view.getByRole('button', { name: 'Browse library' }))
    fireEvent.click(await view.findByText(/^Tier Legs/))

    // The one listed plate is the one required, not a hidden plate 1.
    if (cachedPlates === PLATES) {
      await waitFor(() => assert.equal((view.getByRole('spinbutton') as HTMLInputElement).value, '1'))
    } else {
      // Nothing trustworthy to list, so the editor falls back to typed plate numbers.
      await waitFor(() => assert.ok(view.getAllByRole('spinbutton').length > 1))
    }
    assert.equal(view.queryByText(/missing from the available library/), null)

    fireEvent.click(view.getByRole('button', { name: 'Create template' }))
    await waitFor(() => assert.equal(saved.length, 1))
    return saved[0]!.variants[0]!.items.map(({ libraryFileId, plate, quantity }) => ({ libraryFileId, plate, quantity }))
  } finally {
    cleanup()
    client.clear()
    globalThis.fetch = originalFetch
    dom.window.close()
  }
}

test('a template made from a file holding only plate 7 requires plate 7', async () => {
  assert.deepEqual(await createTemplateFromPickedFile({ platesUnreadable: false }), [{ libraryFileId: 'file-7', plate: 7, quantity: 1 }])
})

test('when the plates cannot be read again, the plates already listed still decide', async () => {
  assert.deepEqual(await createTemplateFromPickedFile({ platesUnreadable: true }), [{ libraryFileId: 'file-7', plate: 7, quantity: 1 }])
})

test('plates cached from a replaced version never decide for the new one', async () => {
  const replaced = { ...PLATES, sourceFileUploadedAt: '2026-12-01T15:00:00.000Z' }
  const [item] = await createTemplateFromPickedFile({ platesUnreadable: true, cachedPlates: replaced })
  assert.notEqual(item?.plate, 7)
})

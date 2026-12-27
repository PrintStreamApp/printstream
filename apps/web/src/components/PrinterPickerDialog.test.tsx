import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { Printer } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

/**
 * The printer picker offers no toolbar pin at any width. A sticky toolbar takes the page's offset,
 * which misplaced it inside this dialog (it dropped over the "Showing" row), and the guide's rule
 * is that dialogs pass `pinnable={false}`. At phone widths the pin moves into the Sort & filter
 * menu, so both places are checked.
 */

let phoneWidth = false
const dom = installJsdomGlobals({ matchMedia: (query) => phoneWidth && query.includes('max-width: 599px') })

// ScrollableDialogBody measures overflow via rAF, which jsdom does not provide.
const animationFrameWindow = dom.window as unknown as {
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}
animationFrameWindow.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0) as unknown as number
animationFrameWindow.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)

// Statuses and tags are not needed to render the toolbar; their queries simply fail.
globalThis.fetch = async () => {
  throw new Error('offline in this test')
}

// Joy's Modal does SSR detection at import time, so load it only after the jsdom globals exist.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')
const { PrinterPickerDialog } = await import('./PrinterPickerDialog')
const { printerPickerModelFilterKeys } = await import('../lib/storageKeys')
const { readCurrentWorkspaceScopeKey } = await import('../lib/workspaceScope')

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  phoneWidth = false
})

after(() => {
  dom.window.close()
})

function printer(id: string, name: string, model: string): Printer {
  return { id, name, model, host: `${id}.local` } as Printer
}

function renderPicker(selectedPrinterId: string | null = null) {
  // gcTime Infinity: react-query's default GC timer would keep the process alive (see LibraryPickerModal.test).
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } }
  })
  queryClient.setQueryData(['auth-bootstrap', 'ambient'], { workspace: null, authEnabled: false, permissions: [] })
  const entries = [printer('p1', 'Alpha', 'X1C'), printer('p2', 'Bravo', 'P1S')].map((entry) => ({ printer: entry }))
  return render(
    <QueryClientProvider client={queryClient}>
      <CssVarsProvider>
        <PrinterPickerDialog open onClose={() => {}} entries={entries} selectedPrinterId={selectedPrinterId} onSelect={() => {}} />
      </CssVarsProvider>
    </QueryClientProvider>
  )
}

test('the toolbar offers no pin at desktop widths', async () => {
  const view = renderPicker()

  await view.findByText('Alpha')

  assert.equal(view.queryByRole('button', { name: /pin toolbar/i }), null)
})

test('the Sort & filter menu offers no pin at phone widths', async () => {
  phoneWidth = true
  const view = renderPicker()
  await view.findByText('Alpha')

  fireEvent.click(view.getByRole('button', { name: 'Sort, group, and filter' }))

  // The menu is open once its sort control renders; only then is a missing pin meaningful.
  await waitFor(() => assert.ok(view.getByText('Sort')))
  assert.equal(view.queryByText(/pin toolbar/i), null)
})

test('a remembered filter never hides the printer that is already selected', async () => {
  // Saved on another surface: show X1C machines only. Bravo (a P1S) is this surface's selection.
  const modelKey = printerPickerModelFilterKeys.at(readCurrentWorkspaceScopeKey()).key
  window.localStorage.setItem(modelKey, JSON.stringify(['X1C']))

  const view = renderPicker('p2')

  await view.findByText('Alpha')
  assert.ok(view.getByText('Bravo'))
})

test('a remembered filter still hides other printers', async () => {
  const modelKey = printerPickerModelFilterKeys.at(readCurrentWorkspaceScopeKey()).key
  window.localStorage.setItem(modelKey, JSON.stringify(['X1C']))

  const view = renderPicker()

  await view.findByText('Alpha')
  assert.equal(view.queryByText('Bravo'), null)
})

/** The Currency card asks before a change that would relabel spool prices, and only then. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { GeneralSettings } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// Joy does SSR detection at import time, so load it and the card only after the jsdom globals exist.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { PromptDialogProvider } = await import('../PromptDialogProvider')
const { buildAuthBootstrapQueryOptions, readCurrentAuthBootstrapScopeKey } = await import('../../lib/authQuery')
const { CurrencySettingCard } = await import('./CurrencySettingCard')

const originalFetch = globalThis.fetch
// Cleared after each test: a query client's cache timers would otherwise hold the run open.
const clients: Array<InstanceType<typeof QueryClient>> = []

afterEach(() => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  globalThis.fetch = originalFetch
})

after(() => {
  dom.window.close()
})

/**
 * Render the card for an admin in a USD workspace. `pricedRecordCount` is what the usage check
 * answers; the returned list records every settings save the card sends.
 */
function renderCard(pricedRecordCount: number | 'fail', currency = 'USD') {
  const saves: unknown[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // apiFetch adds a workspace query, so match on the path alone.
    const path = new URL(String(input), 'http://localhost').pathname
    if (path === '/api/settings/currency-usage') {
      if (pricedRecordCount === 'fail') return Response.json({ error: 'Server unavailable.' }, { status: 503 })
      return Response.json({ pricedRecordCount })
    }
    if (path === '/api/settings' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { currency: string }
      saves.push(body)
      return Response.json({ currency: body.currency })
    }
    return new Response('{}', { status: 404 })
  }) as typeof fetch

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
      mutations: { gcTime: Infinity }
    }
  })
  clients.push(queryClient)
  queryClient.setQueryData(buildAuthBootstrapQueryOptions(readCurrentAuthBootstrapScopeKey()).queryKey, { capabilities: { canManageSettings: true } })
  queryClient.setQueryData(['general-settings'], { currency } as GeneralSettings)

  const view = render(
    <QueryClientProvider client={queryClient}>
      <CssVarsProvider>
        <PromptDialogProvider>
          <CurrencySettingCard />
        </PromptDialogProvider>
      </CssVarsProvider>
    </QueryClientProvider>
  )
  return { view, saves }
}

/** Pick a currency from the card's picker by its code. */
function pickCurrency(view: ReturnType<typeof render>, code: string) {
  const input = view.getByRole('combobox', { name: 'Workspace currency' })
  fireEvent.change(input, { target: { value: code } })
  const option = view.getAllByRole('option').find((element) => element.textContent?.includes(`(${code})`))
  assert.ok(option, `an option for ${code}`)
  fireEvent.click(option)
}

test('a change that would relabel spool prices is confirmed first', async () => {
  const { view, saves } = renderCard(2)
  pickCurrency(view, 'CAD')

  const dialog = await view.findByRole('alertdialog')
  assert.match(dialog.textContent ?? '', /Change the workspace currency\?/)
  assert.match(dialog.textContent ?? '', /Existing spool prices will be shown in CAD\. The amounts stay the same\./)
  assert.deepEqual(saves, [], 'nothing is saved before the answer')

  fireEvent.click(view.getByRole('button', { name: 'Change currency' }))
  await waitFor(() => assert.deepEqual(saves, [{ currency: 'CAD' }]))
})

test('cancelling the confirmation keeps the currency', async () => {
  const { view, saves } = renderCard(1)
  pickCurrency(view, 'EUR')
  await view.findByRole('alertdialog')
  fireEvent.click(view.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => assert.equal(view.queryByRole('alertdialog'), null))
  assert.deepEqual(saves, [])
})

test('with no priced spools the change saves without asking', async () => {
  const { view, saves } = renderCard(0)
  pickCurrency(view, 'JPY')
  await waitFor(() => assert.deepEqual(saves, [{ currency: 'JPY' }]))
  assert.equal(view.queryByRole('alertdialog'), null)
})

test('Reset back to USD asks first too when spools have prices', async () => {
  const { view, saves } = renderCard(3, 'CAD')
  fireEvent.click(view.getByRole('button', { name: 'Reset' }))
  const dialog = await view.findByRole('alertdialog')
  assert.match(dialog.textContent ?? '', /shown in USD\./)
  fireEvent.click(view.getByRole('button', { name: 'Change currency' }))
  await waitFor(() => assert.deepEqual(saves, [{ currency: 'USD' }]))
})

test('when the price check fails, nothing is saved and the error is shown', async () => {
  const { view, saves } = renderCard('fail')
  pickCurrency(view, 'CAD')
  await view.findByText('Server unavailable.')
  assert.deepEqual(saves, [])
  assert.equal(view.queryByRole('alertdialog'), null)
})

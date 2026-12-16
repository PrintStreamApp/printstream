/** The app-wide reconnect banner: when it shows, what it says, and what clears or hides it. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals({ url: 'http://localhost/workspaces/test/printers' })
const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/react')
const { default: userEvent } = await import('@testing-library/user-event')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { MemoryRouter } = await import('react-router-dom')
const { AppThemeProvider } = await import('../../theme/AppThemeProvider')
const { theme } = await import('../../theme/theme')
const { BambuCloudSignInBanner } = await import('./BambuCloudSignInBanner')

const DAY = 86_400_000
const originalFetch = globalThis.fetch
const clients: InstanceType<typeof QueryClient>[] = []
afterEach(() => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  window.localStorage.clear()
  globalThis.fetch = originalFetch
})
after(() => dom.window.close())

/** A stored sign-in, as `/status` reports it, expiring the given number of days from now. */
function connectionExpiringIn(days: number, status: 'connected' | 'expired' = 'connected') {
  return {
    account: 'user@example.com',
    region: 'global',
    status,
    expiresAt: new Date(Date.now() + days * DAY).toISOString(),
    connectedAt: '2026-09-20T17:00:00.000Z',
    quotaBlockedKinds: []
  }
}

/** Serves `/status` from `connection`, and replaces it with a fresh sign-in on `/connect`. */
function fakeAccountApi(initial: ReturnType<typeof connectionExpiringIn> | null) {
  let connection = initial
  let statusReads = 0
  globalThis.fetch = async (url) => {
    const path = new URL(String(url), 'http://localhost').pathname
    if (path.endsWith('/status')) {
      statusReads += 1
      return Response.json({ connection, syncedPresetCount: 0, heldPresetCount: 0, pendingDeletionConfirmations: [] })
    }
    if (path.endsWith('/connect')) {
      connection = connectionExpiringIn(90)
      return Response.json({ status: 'connected' })
    }
    throw new Error(`Unexpected request: ${path}`)
  }
  return { statusReads: () => statusReads }
}

function renderBanner() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } })
  clients.push(client)
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/workspaces/test/printers']}>
        <AppThemeProvider theme={theme}>
          <BambuCloudSignInBanner />
        </AppThemeProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

test('warns in the last week, and signing in from the banner clears it', async () => {
  fakeAccountApi(connectionExpiringIn(3))
  const view = renderBanner()
  await waitFor(() => assert.ok(view.queryByText('Your Bambu Lab sign-in is about to expire')))

  fireEvent.click(view.getByRole('button', { name: 'Reconnect' }))
  // `fireEvent.change` does not reach React state inside the app's dialogs under jsdom.
  const user = userEvent.setup({ document: window.document })
  await user.type(view.getByLabelText('Email or account'), 'user@example.com')
  await user.type(view.getByLabelText('Password'), 'made-up')
  fireEvent.click(view.getByRole('button', { name: 'Continue' }))

  await waitFor(() => assert.ok(!view.queryByText('Your Bambu Lab sign-in is about to expire')))
  assert.ok(!view.queryByLabelText('Password'), 'the dialog closes with the banner')
})

test('keeps asking once the stated date has passed, although the account still reads as connected', async () => {
  fakeAccountApi(connectionExpiringIn(-5))
  const view = renderBanner()
  await waitFor(() => assert.ok(view.queryByText(/has passed its expiry date/)))
  assert.ok(view.queryByRole('button', { name: 'Reconnect' }))
})

test('says the sign-in stopped working once Bambu refuses it', async () => {
  fakeAccountApi(connectionExpiringIn(40, 'expired'))
  const view = renderBanner()
  await waitFor(() => assert.ok(view.queryByText(/no longer accepts the stored sign-in/)))
})

for (const [label, connection] of [
  ['a sign-in with weeks left', connectionExpiringIn(30)],
  ['a workspace with no Bambu account', null]
] as const) {
  test(`stays out of the way for ${label}`, async () => {
    const api = fakeAccountApi(connection)
    const view = renderBanner()
    await waitFor(() => assert.equal(api.statusReads(), 1))
    // Let the answer render before concluding that nothing appeared.
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.ok(!view.queryByRole('button', { name: 'Reconnect' }))
  })
}

/** Waits for the status answer and lets it render, so an absent banner means it was withheld. */
async function assertNoBanner(view: ReturnType<typeof renderBanner>, api: ReturnType<typeof fakeAccountApi>) {
  await waitFor(() => assert.ok(api.statusReads() > 0))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(!view.queryByRole('button', { name: 'Reconnect' }))
}

for (const choice of ['Remind me later', 'Ignore']) {
  test(`${choice} hides the banner, and it stays hidden after a reload`, async () => {
    const connection = connectionExpiringIn(3)
    fakeAccountApi(connection)
    const view = renderBanner()
    await waitFor(() => assert.ok(view.queryByRole('button', { name: choice })))
    fireEvent.click(view.getByRole('button', { name: choice }))
    assert.ok(!view.queryByRole('button', { name: 'Reconnect' }))

    cleanup()
    const api = fakeAccountApi(connection)
    await assertNoBanner(renderBanner(), api)
  })
}

test('ignoring the early warning does not hide that the sign-in has since stopped working', async () => {
  const connection = connectionExpiringIn(3)
  fakeAccountApi(connection)
  const view = renderBanner()
  await waitFor(() => assert.ok(view.queryByRole('button', { name: 'Ignore' })))
  fireEvent.click(view.getByRole('button', { name: 'Ignore' }))

  cleanup()
  fakeAccountApi({ ...connection, status: 'expired' })
  const later = renderBanner()
  await waitFor(() => assert.ok(later.queryByText(/no longer accepts the stored sign-in/)))
})

test('a sign-in in progress survives the banner going away', async () => {
  fakeAccountApi(connectionExpiringIn(3))
  const view = renderBanner()
  await waitFor(() => assert.ok(view.queryByRole('button', { name: 'Reconnect' })))
  fireEvent.click(view.getByRole('button', { name: 'Reconnect' }))

  // Someone else reconnects the account, and the status refreshes under the open dialog.
  const api = fakeAccountApi(connectionExpiringIn(90))
  await clients[0]!.invalidateQueries({ queryKey: ['bambu-cloud-sync', 'status'] })
  assert.ok(api.statusReads() > 0)
  await waitFor(() => assert.ok(!view.queryByText('Your Bambu Lab sign-in is about to expire')))
  assert.ok(view.queryByLabelText('Password'))
})

test('a page left open changes its wording when the expiry date passes', async () => {
  // Expires in half a second.
  fakeAccountApi(connectionExpiringIn(0.5 / 86_400))
  const view = renderBanner()
  await waitFor(() => assert.ok(view.queryByText('Your Bambu Lab sign-in is about to expire')))
  await waitFor(() => assert.ok(view.queryByText(/has passed its expiry date/)), { timeout: 4_000 })
})

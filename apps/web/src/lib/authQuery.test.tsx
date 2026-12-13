import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { ReactNode } from 'react'
import { JOBS_VIEW_PERMISSION, PRINTERS_MANAGE_PERMISSION } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()

// The bootstrap is seeded into the cache; a request means the test left a case unseeded.
// In the "not loaded" case the query is left unseeded on purpose, and this rejection keeps it empty.
globalThis.fetch = async () => {
  throw new Error('unexpected fetch: the test should seed the auth bootstrap')
}

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, renderHook } = await import('@testing-library/react')
const { useHasPermission } = await import('./authQuery')

afterEach(cleanup)
after(() => dom.window.close())

/**
 * Renders `useHasPermission(permission)` against a query cache holding `bootstrap`, or no
 * bootstrap at all when it is undefined, and returns the hook's first answer.
 */
function renderHasPermission(permission: Parameters<typeof useHasPermission>[0], bootstrap?: { authEnabled: boolean; permissions: string[] }) {
  // gcTime Infinity: react-query runs in browser mode here, and its GC timer would keep the
  // process alive past the runner's per-test timeout.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } }
  })
  if (bootstrap) {
    queryClient.setQueryData(['auth-bootstrap', 'ambient'], { workspace: null, ...bootstrap })
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return renderHook(() => useHasPermission(permission), { wrapper }).result.current
}

test('useHasPermission denies until the auth bootstrap has loaded', () => {
  assert.equal(renderHasPermission(JOBS_VIEW_PERMISSION), false)
})

test('useHasPermission allows everything when auth is disabled', () => {
  assert.equal(renderHasPermission(PRINTERS_MANAGE_PERMISSION, { authEnabled: false, permissions: [] }), true)
})

test('useHasPermission follows the granted permissions when auth is enabled', () => {
  const bootstrap = { authEnabled: true, permissions: [JOBS_VIEW_PERMISSION] }
  assert.equal(renderHasPermission(JOBS_VIEW_PERMISSION, bootstrap), true)
  assert.equal(renderHasPermission(PRINTERS_MANAGE_PERMISSION, bootstrap), false)
})

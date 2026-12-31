import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { JSDOM } from 'jsdom'
import { installJsdomGlobals } from '../test-utils/jsdom'
import { usePrinterWebSocket } from './usePrinterWebSocket'
import { workspaceQueryKeys } from '../lib/workspaceScope'
import { wsClient } from '../lib/wsClient'

let dom: JSDOM

before(() => {
  dom = installJsdomGlobals({ url: 'http://localhost/printers' })
})

afterEach(() => {
  cleanup()
})

after(() => {
  dom.window.close()
})

test('websocket reconnect refreshes jobs and dispatch queries after the initial socket open', async () => {
  const queryClient = new QueryClient()
  const invalidatedKeys: string[] = []
  const openListeners: Array<() => void> = []
  const jsonListeners: Array<(data: unknown) => void> = []

  const originalInvalidateQueries = queryClient.invalidateQueries.bind(queryClient)
  queryClient.invalidateQueries = ((filters, options) => {
    const key = Array.isArray(filters?.queryKey) ? String(filters.queryKey[0]) : 'unknown'
    invalidatedKeys.push(key)
    return originalInvalidateQueries(filters, options)
  }) as typeof queryClient.invalidateQueries

  const originalOnOpen = wsClient.onOpen.bind(wsClient)
  const originalOnJson = wsClient.onJson.bind(wsClient)
  const originalStart = wsClient.start.bind(wsClient)
  const originalStop = wsClient.stop.bind(wsClient)

  wsClient.onOpen = ((listener: () => void) => {
    openListeners.push(listener)
    return () => {
      const index = openListeners.indexOf(listener)
      if (index >= 0) openListeners.splice(index, 1)
    }
  }) as typeof wsClient.onOpen
  wsClient.onJson = ((listener: (data: unknown) => void) => {
    jsonListeners.push(listener)
    return () => {
      const index = jsonListeners.indexOf(listener)
      if (index >= 0) jsonListeners.splice(index, 1)
    }
  }) as typeof wsClient.onJson
  wsClient.start = (() => {}) as typeof wsClient.start
  wsClient.stop = (() => {}) as typeof wsClient.stop

  function Harness() {
    usePrinterWebSocket(true, 'workspace:test')
    return null
  }

  try {
    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>
    )

    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(openListeners.length, 1)

    openListeners[0]?.()
    assert.deepEqual(invalidatedKeys, [])

    openListeners[0]?.()
    // A reopen also refetches settings and open files' plates: a change made while the socket was down
    // sent an event this tab never received.
    assert.deepEqual(invalidatedKeys, ['tags', 'jobs', 'job-history', 'print-dispatch', 'general-settings', 'library-plates'])
    invalidatedKeys.length = 0
    jsonListeners[0]?.({ type: 'resource.changed', resource: 'jobs' })
    assert.deepEqual(invalidatedKeys, ['jobs', 'job-history', 'printer-stats', 'workspace-stats'])
    invalidatedKeys.length = 0
    jsonListeners[0]?.({ type: 'resource.changed', resource: 'tags' })
    assert.deepEqual(invalidatedKeys, ['job-history', 'tags', 'library-browse'])
    invalidatedKeys.length = 0
    // Another tab or member changed the workspace's settings (its currency): refetch them, so a
    // long-open spool form shows and saves prices under the new currency.
    jsonListeners[0]?.({ type: 'resource.changed', resource: 'settings' })
    assert.deepEqual(invalidatedKeys, ['general-settings'])
  } finally {
    queryClient.invalidateQueries = originalInvalidateQueries
    wsClient.onOpen = originalOnOpen
    wsClient.onJson = originalOnJson
    wsClient.start = originalStart
    wsClient.stop = originalStop
  }
})
test('printer status outlives a page that shows no printers, however long an idle printer says nothing', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  // The browser's own limit, which React Query switches off when it loads without a window.
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 5 * 60_000 } } })
  context.mock.method(wsClient, 'onJson', () => () => {})
  context.mock.method(wsClient, 'start', () => {})
  context.mock.method(wsClient, 'stop', () => {})
  function Feed() {
    usePrinterWebSocket(true, 'workspace:test')
    return null
  }
  render(<QueryClientProvider client={queryClient}><Feed /></QueryClientProvider>)

  const key = workspaceQueryKeys.printerStatus('workspace:test')
  queryClient.setQueryData(key, { 'printer-1': { online: true } })
  context.mock.timers.tick(60 * 60_000)

  assert.deepEqual(queryClient.getQueryData(key), { 'printer-1': { online: true } })
})

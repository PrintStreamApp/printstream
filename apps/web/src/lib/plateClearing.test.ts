import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchPlateClearingStateFromUrl, findClearablePlatePrinters } from './plateClearing.js'

const TEST_URL = 'http://example.test/api/plugins/plate-clearing/state'

test('fetchPlateClearingState returns an empty state when the plugin route is missing', async () => {
  const originalFetch = globalThis.fetch

  Object.defineProperty(globalThis, 'fetch', {
    value: async () => new Response(null, { status: 404 }),
    configurable: true,
    writable: true
  })

  try {
    assert.deepEqual(await fetchPlateClearingStateFromUrl(TEST_URL), { printers: [] })
  } finally {
    Object.defineProperty(globalThis, 'fetch', {
      value: originalFetch,
      configurable: true,
      writable: true
    })
  }
})

test('fetchPlateClearingState returns an empty state when the plugin is disabled', async () => {
  const originalFetch = globalThis.fetch

  Object.defineProperty(globalThis, 'fetch', {
    value: async () => new Response(JSON.stringify({ error: 'Plugin disabled: plate-clearing' }), {
      status: 503,
      headers: { 'content-type': 'application/json' }
    }),
    configurable: true,
    writable: true
  })

  try {
    assert.deepEqual(await fetchPlateClearingStateFromUrl(TEST_URL), { printers: [] })
  } finally {
    Object.defineProperty(globalThis, 'fetch', {
      value: originalFetch,
      configurable: true,
      writable: true
    })
  }
})

/** Answers every fetch with `body` as JSON at `status` while `run` executes. */
async function withFetchResponse(status: number, body: unknown, run: () => Promise<void>): Promise<void> {
  const originalFetch = globalThis.fetch
  Object.defineProperty(globalThis, 'fetch', {
    value: async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
    configurable: true,
    writable: true
  })
  try {
    await run()
  } finally {
    Object.defineProperty(globalThis, 'fetch', { value: originalFetch, configurable: true, writable: true })
  }
}

test('fetchPlateClearingState recognizes the coded disabled refusal by its code and plugin id, not its English', async () => {
  // The `error` text is irrelevant once a code is present; only the code and `plugin` param identify it.
  await withFetchResponse(503, {
    error: 'anything',
    code: 'error.plugins.plugin-disabled',
    params: { name: { key: 'plugins.display-name.plate-clearing' }, plugin: 'plate-clearing' }
  }, async () => {
    assert.deepEqual(await fetchPlateClearingStateFromUrl(TEST_URL), { printers: [] })
  })
})

test('fetchPlateClearingState still throws when a different plugin is the disabled one', async () => {
  await withFetchResponse(503, {
    error: 'Plugin disabled: orders',
    code: 'error.plugins.plugin-disabled',
    params: { name: { key: 'plugins.display-name.orders' }, plugin: 'orders' }
  }, async () => {
    await assert.rejects(fetchPlateClearingStateFromUrl(TEST_URL))
  })
})

test('fetchPlateClearingState still throws for other server failures', async () => {
  const originalFetch = globalThis.fetch

  Object.defineProperty(globalThis, 'fetch', {
    value: async () => new Response(JSON.stringify({ error: 'something else' }), {
      status: 503,
      headers: { 'content-type': 'application/json' }
    }),
    configurable: true,
    writable: true
  })

  try {
    await assert.rejects(() => fetchPlateClearingStateFromUrl(TEST_URL), /something else/)
  } finally {
    Object.defineProperty(globalThis, 'fetch', {
      value: originalFetch,
      configurable: true,
      writable: true
    })
  }
})

test('findClearablePlatePrinters matches the per-card online and idle eligibility', () => {
  const printers = [
    { id: 'ready', name: 'Ready' },
    { id: 'cleared', name: 'Cleared' },
    { id: 'busy', name: 'Busy' },
    { id: 'offline', name: 'Offline' },
    { id: 'unknown', name: 'Unknown' }
  ]
  const status = (online: boolean, stage: string) => ({ online, stage }) as never

  assert.deepEqual(
    findClearablePlatePrinters(
      printers,
      {
        ready: status(true, 'idle'),
        cleared: status(true, 'idle'),
        busy: status(true, 'printing'),
        offline: status(false, 'idle')
      },
      {
        ready: false,
        cleared: true,
        busy: false,
        offline: false,
        unknown: false
      }
    ),
    [{ id: 'ready', name: 'Ready' }]
  )
})

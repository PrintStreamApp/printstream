process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { afterEach, beforeEach, mock, test } from 'node:test'
import express from 'express'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { SETTINGS_MANAGE_PERMISSION } from '@printstream/shared'
import type { RequestAuthContext } from '../../lib/auth-context.js'
import { env } from '../../lib/env.js'
import { HttpError } from '../../lib/http-error.js'
import { PrinterEventBus } from '../../lib/printer-events.js'
import { notificationsNtfyPlugin } from './index.js'

const originalSelfHosted = env.SELF_HOSTED

beforeEach(() => {
  // Saving looks a hostname up on the hosted service; answer here instead of asking the network.
  mock.method(dns, 'lookup', async (hostname: string) =>
    [{ address: hostname === 'ntfy.internal.example' ? '10.0.0.5' : '93.184.216.34', family: 4 }])
})

afterEach(() => {
  mock.restoreAll()
  env.SELF_HOSTED = originalSelfHosted
})

test('ntfy settings require authentication once auth is enabled', async () => {
  await withNtfyApp({
    authEnabled: true,
    actor: { type: 'anonymous' },
    permissions: [],
    runtimePolicy: { demoMode: false }
  }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/plugins/notifications-ntfy`)

    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'Authentication required.' })
  })
})

test('ntfy settings return 403 without settings.manage permission', async () => {
  await withNtfyApp({
    authEnabled: true,
    actor: { type: 'user', userId: 'user-1' },
    permissions: [],
    runtimePolicy: { demoMode: false }
  }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/plugins/notifications-ntfy/recipients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://ntfy.sh/test-topic', audience: 'everyone' })
    })

    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'You do not have permission to perform this action.' })
  })
})

test('ntfy recipients can be listed, added, and removed by settings managers', async () => {
  await withNtfyApp({
    authEnabled: true,
    actor: { type: 'user', userId: 'user-1' },
    permissions: [SETTINGS_MANAGE_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async ({ baseUrl }) => {
    const addResponse = await fetch(`${baseUrl}/api/plugins/notifications-ntfy/recipients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://ntfy.sh/test-topic', label: 'Shop topic', audience: 'everyone' })
    })
    assert.equal(addResponse.status, 201)

    const readResponse = await fetch(`${baseUrl}/api/plugins/notifications-ntfy`)
    assert.equal(readResponse.status, 200)
    const read = await readResponse.json() as {
      configured: boolean
      recipients: Array<{ id: string; label: string; audience: string; url?: string }>
    }
    assert.equal(read.configured, true)
    assert.deepEqual(read.recipients.map((entry) => [entry.label, entry.audience]), [['Shop topic', 'everyone']])
    assert.ok(read.recipients.every((entry) => entry.url === undefined), 'topic URLs never leave the server')

    const removeResponse = await fetch(
      `${baseUrl}/api/plugins/notifications-ntfy/recipients/${read.recipients[0]!.id}`,
      { method: 'DELETE' }
    )
    assert.equal(removeResponse.status, 200)
    assert.deepEqual((await removeResponse.json() as { recipients: unknown[] }).recipients, [])
  })
})

test('a legacy topicUrl setting appears as a shared recipient', async () => {
  await withNtfyApp({
    authEnabled: true,
    actor: { type: 'user', userId: 'user-1' },
    permissions: [SETTINGS_MANAGE_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async ({ baseUrl }) => {
    const readResponse = await fetch(`${baseUrl}/api/plugins/notifications-ntfy`)
    const read = await readResponse.json() as { configured: boolean; recipients: Array<{ id: string; audience: string }> }
    assert.equal(read.configured, true)
    assert.deepEqual(read.recipients.map((entry) => entry.audience), ['everyone'])
    assert.equal(read.recipients[0]!.id, 'legacy')
  }, { initialSettings: { 'workspace:test-workspace:topicUrl': 'https://ntfy.sh/legacy-topic' } })
})

test('ntfy rejects an SSRF topic URL (cloud metadata / loopback)', async () => {
  await withNtfyApp({
    authEnabled: true,
    actor: { type: 'user', userId: 'user-1' },
    permissions: [SETTINGS_MANAGE_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async ({ baseUrl }) => {
    for (const topicUrl of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:8080/x', 'ftp://ntfy.sh/x']) {
      const response = await fetch(`${baseUrl}/api/plugins/notifications-ntfy/recipients`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: topicUrl, audience: 'everyone' })
      })
      assert.equal(response.status, 400, `expected ${topicUrl} to be rejected`)
    }
  })
})

/** Deliver one notification to `topicUrls`, answering each outgoing request with `respond`. */
async function deliverTo(topicUrls: string[], respond: (url: string) => Response) {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; method?: string; body: unknown; pooled: boolean }> = []
  const warnings: string[] = []
  const printerEvents = new PrinterEventBus()
  const recipients = topicUrls.map((url, index) => ({ id: `topic-${index}`, label: `Topic ${index}`, url }))
  try {
    await withNtfyApp({
      authEnabled: false,
      actor: { type: 'anonymous' },
      permissions: [],
      runtimePolicy: { demoMode: false }
    }, async () => {
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        requests.push({ url, method: init?.method, body: init?.body, pooled: Boolean((init as { dispatcher?: unknown } | undefined)?.dispatcher) })
        const response = respond(url)
        const location = response.headers.get('location')
        // As the real one does: without `redirect: 'manual'`, `fetch` follows on its own.
        return location && init?.redirect !== 'manual' ? await globalThis.fetch(location, init) : response
      }
      printerEvents.emit('platform.notification', {
        message: {
          id: 'message-1',
          category: 'job.finished',
          level: 'success',
          title: 'Print finished',
          body: 'Benchy is done',
          timestamp: '2026-01-01T00:00:00.000Z',
          workspaceId: 'test-workspace'
        }
      })
      // Delivery is fire-and-forget, so give it a moment to make every request it is going to make.
      await delay(50)
    }, {
      initialSettings: { 'workspace:test-workspace:recipients': JSON.stringify(recipients) },
      printerEvents,
      warn: (message, error) => { warnings.push(`${message}: ${error instanceof Error ? error.message : String(error)}`) }
    })
  } finally {
    globalThis.fetch = originalFetch
  }
  return { requests, warnings }
}

test('ntfy delivery checks where a topic redirects before following it', async () => {
  for (const selfHosted of [true, false]) {
    env.SELF_HOSTED = selfHosted
    const { requests, warnings } = await deliverTo(['https://ntfy.example/topic'], (url) => url.startsWith('https:')
      ? new Response(null, { status: 307, headers: { Location: 'http://localhost:8080/topic' } })
      : new Response('{}'))
    assert.deepEqual(requests.map((request) => request.url), ['https://ntfy.example/topic'])
    assert.equal(warnings.length, 1)
  }
})

test('a self-hosted server delivers to a LAN topic, including one that redirects', async () => {
  env.SELF_HOSTED = true
  const { requests, warnings } = await deliverTo(['http://192.168.1.10/topic'], (url) => url.startsWith('http:')
    ? new Response(null, { status: 308, headers: { Location: 'https://192.168.1.10/topic' } })
    : new Response('{}'))
  assert.deepEqual(requests.map(({ url, method, body }) => ({ url, method, body })), [
    { url: 'http://192.168.1.10/topic', method: 'POST', body: 'Benchy is done' },
    { url: 'https://192.168.1.10/topic', method: 'POST', body: 'Benchy is done' }
  ])
  assert.ok(requests.every((request) => request.pooled), 'deliveries use their own connection pool')
  assert.deepEqual(warnings, [])
})

test('the hosted service skips a saved private topic with a warning and still delivers the others', async () => {
  env.SELF_HOSTED = false
  const { requests, warnings } = await deliverTo(
    ['http://192.168.1.10/topic', 'http://100.101.102.103/topic', 'https://ntfy.example/topic'],
    () => new Response('{}')
  )
  assert.deepEqual(requests.map((request) => request.url), ['https://ntfy.example/topic'])
  assert.equal(warnings.length, 2)
  assert.ok(warnings.every((warning) => /can only reach public addresses/.test(warning)))
  assert.ok(warnings.every((warning) => !warning.includes('192.168')), 'topic URLs are secrets')
})

test('saving a private topic is refused on the hosted service and accepted when self-hosted', async () => {
  const privateTopics = ['http://192.168.1.10/topic', 'http://100.101.102.103/topic', 'http://ntfy.internal.example/topic']
  for (const selfHosted of [true, false]) {
    env.SELF_HOSTED = selfHosted
    await withNtfyApp({
      authEnabled: true,
      actor: { type: 'user', userId: 'user-1' },
      permissions: [SETTINGS_MANAGE_PERMISSION],
      runtimePolicy: { demoMode: false }
    }, async ({ baseUrl }) => {
      for (const url of privateTopics) {
        const response = await fetch(`${baseUrl}/api/plugins/notifications-ntfy/recipients`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, audience: 'everyone' })
        })
        assert.equal(response.status, selfHosted ? 201 : 400, `${url} self-hosted ${selfHosted}`)
        if (!selfHosted) assert.match((await response.json() as { error: string }).error, /can only reach public addresses/)
      }
    })
  }
})

async function withNtfyApp(
  auth: RequestAuthContext,
  run: (context: { baseUrl: string }) => Promise<void>,
  options: { initialSettings?: Record<string, string>; printerEvents?: PrinterEventBus; warn?: (message: string, error?: unknown) => void } = {}
): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.auth = auth
    request.workspace = { id: 'test-workspace', slug: 'test', name: 'Test Workspace' }
    next()
  })

  const router = express.Router()
  app.use('/api/plugins/notifications-ntfy', router)
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof HttpError) {
      response.status(error.statusCode).json({ error: error.message })
      return
    }
    response.status(500).json({ error: 'Internal server error' })
  })

  const settings = new Map<string, string>(Object.entries(options.initialSettings ?? {}))
  await notificationsNtfyPlugin.register({
    pluginName: 'notifications-ntfy',
    logger: { info() {}, warn: options.warn ?? (() => {}), error() {} },
    prisma: {
      authUser: {
        async findUnique() { return { displayName: 'User One', email: 'user1@example.com' } }
      },
      setting: {
        async findMany() { return [] }
      }
    } as never,
    printerEvents: options.printerEvents ?? new PrinterEventBus(),
    ws: { broadcast() {} } as never,
    router,
    settings: {
      async get(key) { return settings.get(key) ?? null },
      async set(key, value) { settings.set(key, value) },
      async delete(key) { settings.delete(key) },
      forWorkspace(workspaceId: string) {
        const prefix = `workspace:${workspaceId}:`
        return {
          async get(key: string) { return settings.get(prefix + key) ?? null },
          async set(key: string, value: string) { settings.set(prefix + key, value) },
          async delete(key: string) { settings.delete(prefix + key) },
          forWorkspace(): never { throw new Error('nested forWorkspace not supported') }
        }
      }
    },
    onShutdown() {},
    registerPrintGuard() { return () => undefined },
    registerSlotFilamentResolver() { return () => undefined },
    registerPricedRecords() { return () => undefined },
    registerBambuAccountResolver() { return () => undefined },
    registerAuthProvider() { return () => undefined }
  })

  const server = await listen(app)
  const address = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${address.port}`
  try {
    await run({ baseUrl })
  } finally {
    await close(server)
  }
}

function listen(app: express.Express): Promise<Server> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}
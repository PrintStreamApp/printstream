/** Single sign-on on the hosted service: the platform scope has a provider, a workspace has none. */
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, test } from 'node:test'
import express from 'express'
import { AUTH_PROVIDERS_MANAGE_PERMISSION } from '@printstream/shared'
import type { RegisteredAuthProviderResolver } from '../../lib/auth-registry.js'
import { env } from '../../lib/env.js'
import { HttpError } from '../../lib/http-error.js'
import { PrinterEventBus } from '../../lib/printer-events.js'
import { withWorkspaceRequestContext } from '../../lib/workspace-context.js'
import { createAuthOauthPlugin } from './index.js'

const WORKSPACE = { id: 'workspace-1', slug: 'alpha', name: 'Alpha' }
const MANAGED_MESSAGE = 'Single sign-on is managed by PrintStream on the hosted service.'
const BASE = '/api/plugins/auth-oauth'

interface FakeUser {
  id: string
  email: string
  isPlatformUser: boolean
}

const originalSelfHosted = env.SELF_HOSTED
beforeEach(() => { env.SELF_HOSTED = false })
afterEach(() => { env.SELF_HOSTED = originalSelfHosted })

/** A complete, finished provider setup stored for one scope. */
function storedSetup(scope: string): Array<[string, string]> {
  return [
    [`${scope}:enabled`, 'true'],
    [`${scope}:setupComplete`, 'true'],
    [`${scope}:displayName`, 'Work SSO'],
    [`${scope}:issuerUrl`, 'https://issuer.example'],
    [`${scope}:clientId`, 'client-123'],
    [`${scope}:clientSecret`, 'secret-xyz']
  ]
}

/** The plugin with a full setup stored for BOTH scopes, its provider answering for `signInEmail`. */
async function withPlugin(
  options: { workspace: typeof WORKSPACE | null; users?: FakeUser[]; signInEmail?: string },
  run: (context: {
    baseUrl: string
    settings: Map<string, string>
    writes: string[]
    providerRequests: string[]
    sessions: string[]
    createdUsers: unknown[]
    resolveProvider: () => Promise<Awaited<ReturnType<RegisteredAuthProviderResolver>>>
  }) => Promise<void>
): Promise<void> {
  const settings = new Map([...storedSetup('platform'), ...storedSetup(`workspace:${WORKSPACE.id}`)])
  const writes: string[] = []
  const providerRequests: string[] = []
  const sessions: string[] = []
  const createdUsers: unknown[] = []
  const users = options.users ?? []
  let provider: RegisteredAuthProviderResolver | null = null

  const plugin = createAuthOauthPlugin({
    async ensureDefaultGroups() {},
    fetch: async (input) => {
      const url = String(input)
      providerRequests.push(url)
      if (url.endsWith('/.well-known/openid-configuration')) {
        return Response.json({
          authorization_endpoint: 'https://issuer.example/authorize',
          token_endpoint: 'https://issuer.example/token',
          userinfo_endpoint: 'https://issuer.example/userinfo'
        })
      }
      if (url.endsWith('/token')) return Response.json({ access_token: 'token' })
      return Response.json({ email: options.signInEmail, email_verified: true })
    }
  })

  const router = express.Router()
  await plugin.register({
    pluginName: 'auth-oauth',
    logger: { info() {}, warn() {}, error() {} },
    prisma: {
      authUser: {
        async findFirst({ where }: { where: { email: { equals: string } } }) {
          const user = users.find((entry) => entry.email === where.email.equals)
          // Every known user is also a member of the workspace.
          return user ? { ...user, workspaceMemberships: options.workspace ? [{ loginDisabled: false }] : undefined } : null
        },
        async count() { return users.filter((user) => options.workspace !== null || user.isPlatformUser).length },
        async create(input: unknown) { createdUsers.push(input); return { id: 'created' } },
        async update(input: unknown) { createdUsers.push(input); return { id: 'updated' } }
      },
      authWorkspaceMembership: { async count() { return users.length } },
      authSession: { async create({ data }: { data: { userId: string } }) { sessions.push(data.userId); return data } },
      setting: { async findUnique() { return null } }
    } as never,
    printerEvents: new PrinterEventBus(),
    ws: { broadcast() {} } as never,
    router,
    settings: {
      async get(key) { return settings.get(key) ?? null },
      async set(key, value) { writes.push(key); settings.set(key, value) },
      async delete(key) { writes.push(key); settings.delete(key) },
      forWorkspace() { return this }
    },
    onShutdown() {},
    registerPrintGuard() { return () => undefined },
    registerSlotFilamentResolver() { return () => undefined },
    registerPricedRecords() { return () => undefined },
    registerBambuAccountResolver() { return () => undefined },
    registerAuthProvider(value) {
      provider = typeof value === 'function' ? value : () => value
      return () => undefined
    }
  })

  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.auth = {
      authEnabled: true,
      actor: { type: 'user', userId: 'admin-1' },
      permissions: [AUTH_PROVIDERS_MANAGE_PERMISSION],
      runtimePolicy: { demoMode: false }
    }
    request.workspace = options.workspace
    void withWorkspaceRequestContext(options.workspace, async () => { next() })
  })
  app.use(BASE, router)
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(error instanceof HttpError ? error.statusCode : 500).json({ error: error instanceof Error ? error.message : '' })
  })

  const server: Server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => { server.once('listening', resolve) })
  try {
    await run({
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}${BASE}`,
      settings,
      writes,
      providerRequests,
      sessions,
      createdUsers,
      resolveProvider: () => withWorkspaceRequestContext(options.workspace, async () => await provider!())
    })
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => { server.close(resolve) })
  }
}

/** Walk the browser flow: authorize, then come back with the state cookies it set. */
async function signIn(baseUrl: string): Promise<Response> {
  const authorize = await fetch(`${baseUrl}/authorize`, { redirect: 'manual' })
  const state = new URL(authorize.headers.get('location')!, 'http://app.example').searchParams.get('state') ?? 'state'
  const cookie = authorize.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  return await fetch(`${baseUrl}/callback?code=code&state=${state}`, { redirect: 'manual', headers: { cookie } })
}

test('a workspace has no single sign-on provider, whatever it stored', async () => {
  await withPlugin({ workspace: WORKSPACE }, async ({ resolveProvider }) => {
    assert.equal(await resolveProvider(), null)
  })
})

test('every settings route refuses in a workspace and leaves the stored setup as it was', async () => {
  await withPlugin({ workspace: WORKSPACE }, async ({ baseUrl, settings, writes }) => {
    const before = [...settings]
    const config = { displayName: 'Other', issuerUrl: 'https://other.example', clientId: 'c', clientSecret: 's', scopes: ['openid'] }
    const requests: Array<[string, string, unknown?]> = [
      ['GET', '/config'],
      ['PUT', '/config', config],
      ['GET', '/enabled'],
      ['POST', '/enabled', { enabled: true }],
      ['POST', '/enabled', { enabled: false }]
    ]
    for (const [method, path, body] of requests) {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {})
      })
      assert.equal(response.status, 403, `${method} ${path}`)
      assert.deepEqual(await response.json(), { error: MANAGED_MESSAGE })
    }
    assert.deepEqual(writes, [])
    assert.deepEqual([...settings], before)
  })
})

test('the sign-in routes return to the sign-in page in a workspace without contacting a provider', async () => {
  const users = [{ id: 'member-1', email: 'member@example.com', isPlatformUser: false }]
  await withPlugin({ workspace: WORKSPACE, users, signInEmail: 'member@example.com' }, async ({ baseUrl, providerRequests, sessions, writes }) => {
    const authorize = await fetch(`${baseUrl}/authorize`, { redirect: 'manual' })
    // Arrive at the callback with matching flow cookies, as a sign-in begun earlier would.
    const callback = await fetch(`${baseUrl}/callback?code=code&state=state-1`, {
      redirect: 'manual',
      headers: { cookie: await flowCookies('state-1') }
    })
    for (const response of [authorize, callback]) {
      assert.equal(response.status, 302)
      assert.match(decodeURIComponent(response.headers.get('location')!.replaceAll('+', ' ')), /managed by PrintStream/)
    }
    assert.deepEqual(providerRequests, [])
    assert.deepEqual(sessions, [])
    assert.deepEqual(writes, [])
  })
})

/** The flow cookies a platform-scope authorize sets, with their state replaced. */
async function flowCookies(state: string): Promise<string> {
  let cookies: string[] = []
  await withPlugin({ workspace: null }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/authorize`, { redirect: 'manual' })
    const sentState = new URL(response.headers.get('location')!).searchParams.get('state')!
    cookies = response.headers.getSetCookie().map((value) => value.split(';')[0]!.replace(sentState, state))
  })
  assert.ok(cookies.length >= 2)
  return cookies.join('; ')
}

test('the platform provider is offered, configurable and signs in a platform user', async () => {
  const users = [{ id: 'operator-1', email: 'operator@example.com', isPlatformUser: true }]
  await withPlugin({ workspace: null, users, signInEmail: 'operator@example.com' }, async ({ baseUrl, resolveProvider, sessions, createdUsers }) => {
    const provider = await resolveProvider()
    assert.equal(provider?.enabled, true)
    assert.equal(provider?.setupRequired, false)
    assert.equal((await fetch(`${baseUrl}/config`)).status, 200)
    assert.equal((await fetch(`${baseUrl}/enabled`)).status, 200)

    const response = await signIn(baseUrl)
    assert.equal(response.status, 302)
    assert.deepEqual(sessions, ['operator-1'])
    assert.deepEqual(createdUsers, [])
  })
})

test('the platform provider neither creates nor changes an account', async () => {
  const customer = { id: 'customer-1', email: 'customer@example.com', isPlatformUser: false }
  for (const signInEmail of ['customer@example.com', 'unknown@example.com']) {
    // Holds even while the platform has no user yet.
    await withPlugin({ workspace: null, users: [customer], signInEmail }, async ({ baseUrl, sessions, createdUsers }) => {
      await signIn(baseUrl)
      assert.deepEqual(sessions, [], signInEmail)
      assert.deepEqual(createdUsers, [], signInEmail)
    })
  }
})

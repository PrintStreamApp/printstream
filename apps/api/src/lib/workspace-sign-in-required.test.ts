/** When a request or connection to a workspace must be signed in, on each kind of deployment. */
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, mock, test } from 'node:test'
import express from 'express'
import { WebSocket } from 'ws'
import { PRINTERS_MANAGE_PERMISSION, PRINTERS_VIEW_PERMISSION, PUBLIC_DEMO_WORKSPACE_SLUG } from '@printstream/shared'
import { usePrismaStubs } from '../test-utils/prisma-stubs.js'
import { installAuthContext } from './auth-context.js'
import { authProviderRegistry, type RegisteredAuthProvider } from './auth-registry.js'
import { requireRequestPermission } from './authorization.js'
import { CameraSnapshotHub } from './camera-snapshot-hub.js'
import { env } from './env.js'
import { HttpError } from './http-error.js'
import { prisma, rootPrisma } from './prisma.js'
import { withWorkspaceRequestContext } from './workspace-context.js'
import { attachWebSocketServer } from './ws-server.js'

const stub = usePrismaStubs()
const originalSelfHosted = env.SELF_HOSTED

afterEach(() => {
  env.SELF_HOSTED = originalSelfHosted
  authProviderRegistry.clear()
  mock.restoreAll()
})

/** The states a workspace's sign-in can be in without anyone being able to sign in. */
const WITHOUT_SIGN_IN: Record<string, Pick<RegisteredAuthProvider, 'enabled' | 'setupRequired'> | null> = {
  'no provider': null,
  'a provider turned off': { enabled: false, setupRequired: false },
  'a provider with no members to sign in': { enabled: true, setupRequired: true }
}

function registerProvider(state: Pick<RegisteredAuthProvider, 'enabled' | 'setupRequired'> | null): void {
  authProviderRegistry.clear()
  if (!state) return
  authProviderRegistry.register({
    id: 'auth-local',
    label: 'Local Auth',
    methods: ['passkey', 'email-code'],
    capabilities: {
      signIn: true,
      setup: true,
      accountSecurity: true,
      adminUserProvisioning: true,
      adminUserCredentials: true,
      recentVerificationMethods: ['passkey']
    },
    ...state
  })
}

/** Visit a workspace without signing in, over HTTP and over a WebSocket. */
async function visit(slug: string): Promise<{ view: number; manage: number; socket: number }> {
  const workspace = { id: 'workspace-1', slug, name: 'Alpha' }
  stub(prisma.workspace, 'findFirst', async () => workspace)
  stub(rootPrisma.setting, 'findUnique', async () => null)
  stub(rootPrisma.setting, 'findMany', async () => [])
  stub(rootPrisma.bridge, 'findMany', async () => [])
  stub(rootPrisma.printer, 'findMany', async () => [])
  stub(prisma.printer, 'findMany', async () => [])
  mock.method(CameraSnapshotHub.prototype, 'start', () => {})

  const app = express()
  app.use(installAuthContext({ demoMode: false }))
  app.get('/view', requireRequestPermission(PRINTERS_VIEW_PERMISSION), (_request, response) => { response.end() })
  app.get('/manage', requireRequestPermission(PRINTERS_MANAGE_PERMISSION), (_request, response) => { response.end() })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(error instanceof HttpError ? error.statusCode : 500).end()
  })

  const server: Server = createServer(app)
  const attached = attachWebSocketServer(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`
  const headers = { 'x-printstream-workspace': slug }
  try {
    const view = (await fetch(`http://${host}/view`, { headers })).status
    const manage = (await fetch(`http://${host}/manage`, { headers })).status
    const socket = await new Promise<number>((resolve, reject) => {
      const client = new WebSocket(`ws://${host}/ws`, { headers })
      client.once('open', () => { client.close(); resolve(101) })
      client.once('unexpected-response', (_request, response) => { response.resume(); client.terminate(); resolve(response.statusCode ?? 0) })
      client.once('error', reject)
    })
    return { view, manage, socket }
  } finally {
    await attached.close()
    server.closeAllConnections()
    await new Promise((resolve) => { server.close(resolve) })
  }
}

test('a hosted workspace requires a sign-in even when nobody can sign in yet', async () => {
  env.SELF_HOSTED = false
  for (const [name, state] of Object.entries(WITHOUT_SIGN_IN)) {
    registerProvider(state)
    assert.deepEqual(await visit('alpha'), { view: 401, manage: 401, socket: 401 }, name)

    const bootstrap = await withWorkspaceRequestContext(
      { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
      () => authProviderRegistry.buildBootstrap({ demoMode: false })
    )
    assert.equal(bootstrap.authEnabled, true, name)
    assert.equal(bootstrap.setupRequired, false, name)
  }
})

test('a self-hosted workspace stays open until sign-in is set up', async () => {
  env.SELF_HOSTED = true
  for (const [name, state] of Object.entries(WITHOUT_SIGN_IN)) {
    registerProvider(state)
    assert.deepEqual(await visit('alpha'), { view: 200, manage: 200, socket: 101 }, name)
  }
  registerProvider({ enabled: true, setupRequired: false })
  assert.deepEqual(await visit('alpha'), { view: 401, manage: 401, socket: 401 })
})

test('the public demo workspace keeps its guest access', async () => {
  env.SELF_HOSTED = false
  registerProvider(null)
  assert.deepEqual(await visit(PUBLIC_DEMO_WORKSPACE_SLUG), { view: 200, manage: 403, socket: 101 })
})

test('a hosted workspace with no members tells a required sign-in apart from a usable one', async () => {
  env.SELF_HOSTED = false
  registerProvider(WITHOUT_SIGN_IN['a provider with no members to sign in']!)
  // A sign-in is required, and none is set up yet.
  await withWorkspaceRequestContext({ id: 'workspace-1', slug: 'alpha', name: 'Alpha' }, async () => {
    assert.equal(await authProviderRegistry.hasUsableProvider(), false)
    assert.equal(await authProviderRegistry.requiresSignIn(), true)
  })
})

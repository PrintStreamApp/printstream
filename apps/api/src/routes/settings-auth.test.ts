process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import express from 'express'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION, AUTH_RECENT_VERIFICATION_REQUIRED_MESSAGE, DEFAULT_APP_LANDING_PAGE, SETTINGS_MANAGE_PERMISSION } from '@printstream/shared'
import { AUTH_SESSION_COOKIE_NAME } from '../lib/auth-session.js'
import { authProviderRegistry } from '../lib/auth-registry.js'
import { DEMO_SETTINGS_MUTATION_MESSAGE } from '../lib/demo-mode.js'
import { settingsRouter } from './settings.js'
import type { RequestAuthContext } from '../lib/auth-context.js'
import { env } from '../lib/env.js'
import { prisma, rootPrisma } from '../lib/prisma.js'
import { restorePrismaMethodsAfterEach } from '../test-utils/prisma-stubs.js'
import { HttpError } from '../lib/http-error.js'
import { listAllWorkspaceSupportPermissions } from '../lib/support-access.js'
import { installWorkspaceContext } from '../lib/workspace-context.js'
import { pricedRecordSources, type PricedRecordSource } from '../lib/priced-record-registry.js'
import { wsBroadcaster } from '../lib/ws-server.js'

const p = prisma as unknown as Record<string, Record<string, unknown>>
const rp = rootPrisma as unknown as Record<string, Record<string, unknown>>
// Auto-restore the prisma/rootPrisma methods these tests override (was a per-method save/restore block).
restorePrismaMethodsAfterEach([
  [p.setting, 'findUnique'],
  [p.setting, 'upsert'],
  [p.authSession, 'findUnique'],
  [p.authUser, 'count'],
  [rp.workspace, 'findMany'],
  [rp.setting, 'findUnique'],
  [p as unknown as Record<string, unknown>, '$transaction']
])

const originalSelfHosted = env.SELF_HOSTED

afterEach(() => {
  env.SELF_HOSTED = originalSelfHosted
  authProviderRegistry.clear()
})

test('settings read remains available without auth permissions', async () => {
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique

  await withSettingsApp({
    authEnabled: true,
    actor: { type: 'anonymous' },
    permissions: [],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`)

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      appTheme: 'default',
      unconstrainedWidth: false,
      slicerDeveloperMode: false,
      landingPage: DEFAULT_APP_LANDING_PAGE,
      printersDefaultViewId: null,
      navTabOrder: [],
      quickStartDismissed: false,
      supportAccessEnabled: true,
      supportAccessPermissions: listAllWorkspaceSupportPermissions(),
      editorShowBedModel: true,
      editorSidebarSide: 'right',
      language: null,
      messageLanguage: null,
      currency: 'USD'
    })
  })
})

test('settings write requires authentication once auth is enabled', async () => {
  await withSettingsApp({
    authEnabled: true,
    actor: { type: 'anonymous' },
    permissions: [],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unconstrainedWidth: true })
    })

    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'Authentication required.' })
  })
})

test('settings write returns 403 without settings.manage permission', async () => {
  await withSettingsApp({
    authEnabled: true,
    actor: { type: 'user', userId: 'user-1' },
    permissions: [],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unconstrainedWidth: true })
    })

    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'You do not have permission to perform this action.' })
  })
})

test('settings write allows actors with settings.manage permission', async () => {
  prisma.setting.upsert = ((async () => ({})) as unknown) as typeof prisma.setting.upsert
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique

  await withSettingsApp({
    authEnabled: true,
    actor: { type: 'user', userId: 'user-1' },
    permissions: [SETTINGS_MANAGE_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unconstrainedWidth: true })
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      appTheme: 'default',
      unconstrainedWidth: true,
      slicerDeveloperMode: false,
      landingPage: DEFAULT_APP_LANDING_PAGE,
      printersDefaultViewId: null,
      navTabOrder: [],
      quickStartDismissed: false,
      supportAccessEnabled: true,
      supportAccessPermissions: listAllWorkspaceSupportPermissions(),
      editorShowBedModel: true,
      editorSidebarSide: 'right',
      language: null,
      messageLanguage: null,
      currency: 'USD'
    })
  })
})

test('settings write accepts a quick-start-only update when auth is disabled', async () => {
  // Open access exists on self-hosted installs only.
  env.SELF_HOSTED = true
  prisma.setting.upsert = ((async () => ({})) as unknown) as typeof prisma.setting.upsert
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  // The expected 200 relies on the wide-open workspace fallback resolving the
  // install's single workspace; pin its rootPrisma reads so the result does not
  // depend on what the test database happens to contain (a fresh CI database
  // has no workspace rows, which otherwise turns this into a 401).
  rootPrisma.workspace.findMany = ((async () => [{ id: 'workspace-1', slug: 'alpha', name: 'Alpha' }]) as unknown) as typeof rootPrisma.workspace.findMany
  rootPrisma.setting.findUnique = ((async () => null) as unknown) as typeof rootPrisma.setting.findUnique

  await withSettingsApp({
    authEnabled: false,
    actor: { type: 'anonymous' },
    permissions: [],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quickStartDismissed: true })
    })

    assert.equal(response.status, 200)
    assert.equal((await response.json() as { quickStartDismissed: boolean }).quickStartDismissed, true)
  })
})

test('settings write is blocked in demo mode even with settings.manage permission', async () => {
  prisma.setting.upsert = ((async () => {
    throw new Error('demo-mode settings writes must not persist')
  }) as unknown) as typeof prisma.setting.upsert

  await withSettingsApp({
    authEnabled: false,
    publicDemoGuest: true,
    actor: { type: 'anonymous' },
    permissions: [SETTINGS_MANAGE_PERMISSION],
    runtimePolicy: { demoMode: true }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unconstrainedWidth: true })
    })

    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: DEMO_SETTINGS_MUTATION_MESSAGE })
  })
})

test('settings write is blocked in the demo workspace even for a signed-in platform admin', async () => {
  prisma.setting.upsert = ((async () => {
    throw new Error('demo workspace settings writes must not persist')
  }) as unknown) as typeof prisma.setting.upsert

  await withSettingsApp({
    authEnabled: true,
    actor: {
      type: 'user',
      userId: 'platform-user-1',
      isPlatformUser: true,
      workspace: {
        id: 'workspace-demo',
        slug: 'demo',
        name: 'Public Demo'
      }
    },
    permissions: [SETTINGS_MANAGE_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unconstrainedWidth: true })
    })

    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: DEMO_SETTINGS_MUTATION_MESSAGE })
  })
})

test('settings write for support access requires the dedicated permission', async () => {
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique

  await withSettingsApp({
    authEnabled: true,
    actor: {
      type: 'user',
      userId: 'user-1',
      workspace: {
        id: 'workspace-1',
        slug: 'alpha',
        name: 'Alpha'
      }
    },
    permissions: [SETTINGS_MANAGE_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: `${AUTH_SESSION_COOKIE_NAME}=session-token` },
      body: JSON.stringify({ supportAccessEnabled: false })
    })

    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'You do not have permission to perform this action.' })
  })
})

test('settings write for support access requires recent verification', async () => {
  authProviderRegistry.register({
    id: 'auth-local',
    label: 'Local Auth',
    enabled: true,
    methods: ['passkey', 'email-code'],
    setupRequired: false,
    capabilities: {
      signIn: true,
      setup: true,
      accountSecurity: true,
      adminUserProvisioning: true,
      adminUserCredentials: true,
      recentVerificationMethods: ['passkey', 'email-code']
    }
  })
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  prisma.authSession.findUnique = ((async () => ({
    userId: 'user-1',
    createdAt: new Date(Date.now() - (16 * 60 * 1000)),
    expiresAt: new Date(Date.now() + (60 * 60 * 1000)),
    revokedAt: null
  })) as unknown) as typeof prisma.authSession.findUnique

  await withSettingsApp({
    authEnabled: true,
    actor: {
      type: 'user',
      userId: 'user-1',
      workspace: {
        id: 'workspace-1',
        slug: 'alpha',
        name: 'Alpha'
      }
    },
    permissions: [AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: `${AUTH_SESSION_COOKIE_NAME}=session-token` },
      body: JSON.stringify({ supportAccessEnabled: false })
    })

    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: AUTH_RECENT_VERIFICATION_REQUIRED_MESSAGE })
  })
})

test('settings write for support access allows a recently verified admin', async () => {
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  prisma.setting.upsert = ((async () => ({})) as unknown) as typeof prisma.setting.upsert
  prisma.authSession.findUnique = ((async () => ({
    userId: 'user-1',
    createdAt: new Date(Date.now() - (5 * 60 * 1000)),
    expiresAt: new Date(Date.now() + (60 * 60 * 1000)),
    revokedAt: null
  })) as unknown) as typeof prisma.authSession.findUnique
  prisma.authUser.count = ((async () => 1) as unknown) as typeof prisma.authUser.count

  await withSettingsApp({
    authEnabled: true,
    actor: {
      type: 'user',
      userId: 'user-1',
      workspace: {
        id: 'workspace-1',
        slug: 'alpha',
        name: 'Alpha'
      }
    },
    permissions: [AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: `${AUTH_SESSION_COOKIE_NAME}=session-token` },
      body: JSON.stringify({ supportAccessEnabled: false, supportAccessPermissions: ['printers.view'] })
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      appTheme: 'default',
      unconstrainedWidth: false,
      slicerDeveloperMode: false,
      landingPage: DEFAULT_APP_LANDING_PAGE,
      printersDefaultViewId: null,
      navTabOrder: [],
      quickStartDismissed: false,
      supportAccessEnabled: false,
      supportAccessPermissions: ['printers.view'],
      editorShowBedModel: true,
      editorSidebarSide: 'right',
      language: null,
      messageLanguage: null,
      currency: 'USD'
    })
  })
})

test('settings write for support access rejects disabling support when auth has no enabled admin users', async () => {
  authProviderRegistry.register({
    id: 'auth-local',
    label: 'Local Auth',
    enabled: true,
    methods: ['passkey', 'email-code'],
    setupRequired: false,
    capabilities: {
      signIn: true,
      setup: true,
      accountSecurity: true,
      adminUserProvisioning: true,
      adminUserCredentials: true,
      recentVerificationMethods: ['passkey', 'email-code']
    }
  })
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  prisma.setting.upsert = ((async () => {
    throw new Error('support access should not be disabled without an enabled admin')
  }) as unknown) as typeof prisma.setting.upsert
  prisma.authSession.findUnique = ((async () => ({
    userId: 'user-1',
    createdAt: new Date(Date.now() - (5 * 60 * 1000)),
    expiresAt: new Date(Date.now() + (60 * 60 * 1000)),
    revokedAt: null
  })) as unknown) as typeof prisma.authSession.findUnique
  prisma.authUser.count = ((async () => 0) as unknown) as typeof prisma.authUser.count

  await withSettingsApp({
    authEnabled: true,
    actor: {
      type: 'user',
      userId: 'user-1',
      workspace: {
        id: 'workspace-1',
        slug: 'alpha',
        name: 'Alpha'
      }
    },
    permissions: [AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: `${AUTH_SESSION_COOKIE_NAME}=session-token` },
      body: JSON.stringify({ supportAccessEnabled: false })
    })

    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), {
      error: 'At least one enabled Admin user must remain before disabling support access.'
    })
  })
})

test('settings write for support access also rejects setup-incomplete auth with no enabled admin users', async () => {
  authProviderRegistry.register({
    id: 'auth-local',
    label: 'Local Auth',
    enabled: true,
    methods: ['passkey', 'email-code'],
    setupRequired: true,
    capabilities: {
      signIn: true,
      setup: true,
      accountSecurity: true,
      adminUserProvisioning: true,
      adminUserCredentials: true,
      recentVerificationMethods: ['passkey', 'email-code']
    }
  })
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  prisma.setting.upsert = ((async () => {
    throw new Error('support access should not be disabled while setup-incomplete auth has no admin')
  }) as unknown) as typeof prisma.setting.upsert
  prisma.authSession.findUnique = ((async () => ({
    userId: 'user-1',
    createdAt: new Date(Date.now() - (5 * 60 * 1000)),
    expiresAt: new Date(Date.now() + (60 * 60 * 1000)),
    revokedAt: null
  })) as unknown) as typeof prisma.authSession.findUnique
  prisma.authUser.count = ((async () => 0) as unknown) as typeof prisma.authUser.count

  await withSettingsApp({
    authEnabled: false,
    actor: {
      type: 'user',
      userId: 'user-1',
      workspace: {
        id: 'workspace-1',
        slug: 'alpha',
        name: 'Alpha'
      }
    },
    permissions: [AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION],
    runtimePolicy: { demoMode: false }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: `${AUTH_SESSION_COOKIE_NAME}=session-token` },
      body: JSON.stringify({ supportAccessEnabled: false })
    })

    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), {
      error: 'At least one enabled Admin user must remain before disabling support access.'
    })
  })
})

const WORKSPACE_ACTOR = {
  type: 'user' as const,
  userId: 'user-1',
  workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' }
}

/** Register a fake priced-record source for one test; returns its calls and a remover. */
function fakePricedRecords(pricedCount: number) {
  const relabels: Array<{ workspaceId: string; currency: string; inTransaction: boolean }> = []
  let inTransaction = false
  const source: PricedRecordSource = {
    countPriced: async () => pricedCount,
    relabel: async (_db, workspaceId, currency) => {
      relabels.push({ workspaceId, currency, inTransaction })
      return pricedCount
    }
  }
  const off = pricedRecordSources.register(source)
  prisma.$transaction = (async (run: (tx: unknown) => Promise<unknown>) => {
    inTransaction = true
    try {
      return await run(prisma)
    } finally {
      inTransaction = false
    }
  }) as unknown as typeof prisma.$transaction
  return { relabels, off, inTransaction: () => inTransaction }
}

test('a currency change requires settings.manage, like every other general setting', async () => {
  const records = fakePricedRecords(2)
  try {
    await withSettingsApp({
      authEnabled: true,
      actor: WORKSPACE_ACTOR,
      permissions: [],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currency: 'CAD' })
      })
      assert.equal(response.status, 403)
    })
    assert.deepEqual(records.relabels, [], 'nothing is relabelled without permission')
  } finally {
    records.off()
  }
})

test('a currency change saves the code and relabels the workspace\'s prices in the same transaction', async () => {
  const writes = new Map<string, string>()
  prisma.setting.upsert = ((async (args: { where: { key: string }; create: { value: string } }) => {
    writes.set(args.where.key, args.create.value)
    return {}
  }) as unknown) as typeof prisma.setting.upsert
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  const records = fakePricedRecords(3)
  try {
    await withSettingsApp({
      authEnabled: true,
      actor: WORKSPACE_ACTOR,
      permissions: [SETTINGS_MANAGE_PERMISSION],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        // Lowercase is accepted and stored as the ISO code.
        body: JSON.stringify({ currency: 'cad' })
      })
      assert.equal(response.status, 200)
      assert.equal((await response.json() as { currency: string }).currency, 'CAD')
    })
    assert.deepEqual([...writes.values()], ['CAD'])
    assert.deepEqual(records.relabels, [{ workspaceId: 'workspace-1', currency: 'CAD', inTransaction: true }])
  } finally {
    records.off()
  }
})

test('a currency change tells the workspace\'s other open tabs to refetch settings, after the commit', async () => {
  prisma.setting.upsert = ((async () => ({})) as unknown) as typeof prisma.setting.upsert
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  const records = fakePricedRecords(1)
  const sent: Array<{ event: unknown; workspaceId: string | null; transactionOpen: boolean }> = []
  const originalBroadcast = wsBroadcaster.broadcast
  wsBroadcaster.broadcast = (event, workspaceId) => {
    sent.push({ event, workspaceId, transactionOpen: records.inTransaction() })
  }
  try {
    await withSettingsApp({
      authEnabled: true,
      actor: WORKSPACE_ACTOR,
      permissions: [SETTINGS_MANAGE_PERMISSION],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currency: 'JPY' })
      })
      assert.equal(response.status, 200)
    })
    assert.deepEqual(sent, [{
      event: { type: 'resource.changed', resource: 'settings', printerId: undefined, pluginName: undefined },
      workspaceId: 'workspace-1',
      transactionOpen: false
    }])
  } finally {
    wsBroadcaster.broadcast = originalBroadcast
    records.off()
  }
})

test('a failing relabel fails the currency change instead of saving over mislabelled prices', async () => {
  prisma.setting.upsert = ((async () => ({})) as unknown) as typeof prisma.setting.upsert
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  let transactionFailed = false
  const off = pricedRecordSources.register({
    countPriced: async () => 1,
    relabel: async () => {
      throw new Error('database unavailable')
    }
  })
  prisma.$transaction = (async (run: (tx: unknown) => Promise<unknown>) => {
    try {
      return await run(prisma)
    } catch (error) {
      // A real transaction rolls the settings write back here.
      transactionFailed = true
      throw error
    }
  }) as unknown as typeof prisma.$transaction
  try {
    await withSettingsApp({
      authEnabled: true,
      actor: WORKSPACE_ACTOR,
      permissions: [SETTINGS_MANAGE_PERMISSION],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currency: 'CAD' })
      })
      assert.equal(response.status, 500)
    })
    assert.equal(transactionFailed, true)
  } finally {
    off()
  }
})

test('an unknown currency code is rejected before anything is written', async () => {
  prisma.setting.upsert = ((async () => {
    throw new Error('an invalid currency must not be stored')
  }) as unknown) as typeof prisma.setting.upsert
  const records = fakePricedRecords(1)
  try {
    await withSettingsApp({
      authEnabled: true,
      actor: WORKSPACE_ACTOR,
      permissions: [SETTINGS_MANAGE_PERMISSION],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currency: 'ZZZ' })
      })
      assert.equal(response.status, 400)
    })
    assert.deepEqual(records.relabels, [])
  } finally {
    records.off()
  }
})

test('a currency-only update counts as a general setting when auth is disabled', async () => {
  // Open access exists on self-hosted installs only.
  env.SELF_HOSTED = true
  prisma.setting.upsert = ((async () => ({})) as unknown) as typeof prisma.setting.upsert
  prisma.setting.findUnique = ((async () => null) as unknown) as typeof prisma.setting.findUnique
  rootPrisma.workspace.findMany = ((async () => [{ id: 'workspace-1', slug: 'alpha', name: 'Alpha' }]) as unknown) as typeof rootPrisma.workspace.findMany
  rootPrisma.setting.findUnique = ((async () => null) as unknown) as typeof rootPrisma.setting.findUnique
  const records = fakePricedRecords(0)
  try {
    await withSettingsApp({
      authEnabled: false,
      actor: { type: 'anonymous' },
      permissions: [],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currency: 'EUR' })
      })
      assert.equal(response.status, 200)
      assert.equal((await response.json() as { currency: string }).currency, 'EUR')
    })
  } finally {
    records.off()
  }
})

test('the currency usage count needs settings.manage and sums the priced records', async () => {
  const records = fakePricedRecords(4)
  try {
    await withSettingsApp({
      authEnabled: true,
      actor: WORKSPACE_ACTOR,
      permissions: [],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings/currency-usage`)
      assert.equal(response.status, 403)
    })
    await withSettingsApp({
      authEnabled: true,
      actor: WORKSPACE_ACTOR,
      permissions: [SETTINGS_MANAGE_PERMISSION],
      runtimePolicy: { demoMode: false }
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings/currency-usage`)
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { pricedRecordCount: 4 })
    })
  } finally {
    records.off()
  }
})

async function withSettingsApp(
  auth: RequestAuthContext,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.auth = auth
    next()
  })
  app.use(installWorkspaceContext())
  app.use('/api/settings', settingsRouter)
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof HttpError) {
      response.status(error.statusCode).json({ error: error.message })
      return
    }
    response.status(500).json({ error: 'Internal server error' })
  })

  const server = await listen(app)
  const address = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${address.port}`
  try {
    await run(baseUrl)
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
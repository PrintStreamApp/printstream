/** Which stored sign-ins other plugins (MakerWorld imports) may still use. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Router } from 'express'
import type { BambuAccountResolver } from '../../lib/bambu-account-registry.js'
import type { ApiPluginContext } from '../../plugin/types.js'
import { bambuCloudSyncPlugin } from './index.js'

const DAY = 86_400_000

/** Registers the plugin over one stored sign-in and asks its resolver for a credential. */
async function resolveStoredSignIn(status: 'connected' | 'expired', expiresInDays: number) {
  const stored = JSON.stringify({
    region: 'global',
    account: 'user@example.com',
    accessToken: 'made-up',
    expiresAt: new Date(Date.now() + expiresInDays * DAY).toISOString(),
    connectedAt: '2026-09-20T17:00:00.000Z',
    connectedByUserId: null,
    status
  })
  let resolver: BambuAccountResolver | null = null
  const shutdownHandlers: Array<() => unknown> = []
  const context = {
    router: Router(),
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    settings: { forWorkspace: () => ({ get: async () => stored }) },
    registerBambuAccountResolver(registered: BambuAccountResolver) {
      resolver = registered
      return () => undefined
    },
    onShutdown(handler: () => unknown) { shutdownHandlers.push(handler) }
  } as unknown as ApiPluginContext

  await bambuCloudSyncPlugin.register(context)
  try {
    assert.ok(resolver, 'the plugin registers a resolver')
    return await (resolver as BambuAccountResolver)({ workspaceId: 'workspace-1' })
  } finally {
    // Stops the renewal timer the plugin starts.
    for (const handler of shutdownHandlers) handler()
  }
}

test('a sign-in past its stated expiry is still offered, because Bambu may still accept it', async () => {
  assert.equal((await resolveStoredSignIn('connected', -5))?.accountLabel, 'user@example.com')
})

test('a sign-in Bambu has refused is not offered, whatever its stated expiry', async () => {
  assert.equal(await resolveStoredSignIn('expired', 40), null)
})

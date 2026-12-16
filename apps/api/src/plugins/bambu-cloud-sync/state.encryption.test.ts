/** How a Bambu Lab sign-in is stored when the server has an encryption key. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PluginLogger, PluginSettingStore } from '../../plugin/types.js'
import type { BambuCloudConnection } from './state.js'

// The env module captures process.env at first import (this file runs in its own process).
process.env.SECRETS_KEY = 'test-master-key'
const { readConnection, sealStoredConnection, writeConnection } = await import('./state.js')

const logger = { info() {}, warn() {}, error() {}, debug() {} } as unknown as PluginLogger
const connection: BambuCloudConnection = {
  region: 'global',
  account: 'user@example.com',
  accessToken: 'made-up-access',
  refreshToken: 'made-up-refresh',
  expiresAt: '2027-03-01T00:00:00.000Z',
  connectedAt: '2026-12-01T00:00:00.000Z',
  connectedByUserId: null,
  status: 'connected',
  quotaBlockedKinds: [],
  pendingDeletes: [],
  ignoredRemoteSettingIds: []
}

/** A store holding one value, as the plugin sees its workspace settings. */
function memoryStore(initial: string | null = null) {
  let value = initial
  const store = {
    get: async () => value,
    set: async (_key: string, next: string) => { value = next }
  } as unknown as PluginSettingStore
  return { store, stored: () => value ?? '' }
}

test('neither token is readable in storage, and both come back', async () => {
  const { store, stored } = memoryStore()
  await writeConnection(store, connection)
  assert.ok(!stored().includes('made-up'))

  const read = await readConnection(store, logger)
  assert.equal(read?.accessToken, 'made-up-access')
  assert.equal(read?.refreshToken, 'made-up-refresh')
})

test('a sign-in with no refresh token still works', async () => {
  const { store } = memoryStore()
  await writeConnection(store, { ...connection, refreshToken: null })
  assert.equal((await readConnection(store, logger))?.refreshToken, null)
})

test('a sign-in stored before the key was set is encrypted in place, keeping everything else', async () => {
  const sealed = sealStoredConnection(JSON.stringify({ ...connection, addedByANewerBuild: 1 }))
  assert.ok(!sealed.includes('made-up'))
  assert.equal(JSON.parse(sealed).addedByANewerBuild, 1)
  assert.equal(sealStoredConnection(sealed), sealed, 'already encrypted, so left alone')

  const read = await readConnection(memoryStore(sealed).store, logger)
  assert.equal(read?.accessToken, 'made-up-access')
  assert.equal(read?.refreshToken, 'made-up-refresh')
  assert.equal(read?.expiresAt, connection.expiresAt)
})

test('finishes the job when only the access token had been encrypted', async () => {
  const { store, stored } = memoryStore()
  await writeConnection(store, connection)
  const half = JSON.stringify({ ...JSON.parse(stored()), refreshToken: 'made-up-refresh' })
  const read = await readConnection(memoryStore(sealStoredConnection(half)).store, logger)
  assert.ok(!sealStoredConnection(half).includes('made-up'))
  assert.equal(read?.refreshToken, 'made-up-refresh')
})

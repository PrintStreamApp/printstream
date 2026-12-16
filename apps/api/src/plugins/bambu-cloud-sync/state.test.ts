/** What the browser may learn about a stored Bambu Lab sign-in. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publicConnectionState, type BambuCloudConnection } from './state.js'

const connection: BambuCloudConnection = {
  region: 'global',
  account: 'user@example.com',
  accessToken: 'made-up-secret',
  // Bambu often issues one value as both tokens, so leaking this one leaks the sign-in.
  refreshToken: 'made-up-secret',
  expiresAt: '2027-03-01T00:00:00.000Z',
  refreshExpiresAt: '2027-03-01T00:00:00.000Z',
  issuedAt: '2026-12-01T00:00:00.000Z',
  connectedAt: '2026-12-01T00:00:00.000Z',
  connectedByUserId: null,
  status: 'connected',
  quotaBlockedKinds: [],
  pendingDeletes: [],
  ignoredRemoteSettingIds: []
}

test('neither token reaches the browser', () => {
  const visible = publicConnectionState(connection)
  assert.ok(visible)
  assert.equal('accessToken' in visible, false)
  assert.equal('refreshToken' in visible, false)
  assert.equal(JSON.stringify(visible).includes('made-up-secret'), false)
})

test('the browser still gets what the reconnect banner needs', () => {
  const visible = publicConnectionState(connection)
  assert.equal(visible?.status, 'connected')
  assert.equal(visible?.expiresAt, '2027-03-01T00:00:00.000Z')
  assert.equal(visible?.hasCredential, true)
  assert.equal(publicConnectionState(null), null)
})

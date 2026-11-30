import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bridgeRuntimeOutboundMessageSchema, bridgeRuntimeWelcomeMessageSchema } from './bridge-runtime.js'

const welcome = { type: 'bridge.welcome', bridgeId: 'bridge-1', connected: true, workspaceId: 'workspace-1', heartbeatIntervalSeconds: 15 }

test('a welcome carries the workspace language additively', () => {
  // An older server sends no language; a bridge then keeps its device language.
  assert.equal(bridgeRuntimeWelcomeMessageSchema.parse(welcome).workspaceLanguage, undefined)
  assert.equal(bridgeRuntimeWelcomeMessageSchema.parse({ ...welcome, workspaceLanguage: null }).workspaceLanguage, null)
  assert.equal(bridgeRuntimeWelcomeMessageSchema.parse({ ...welcome, workspaceLanguage: 'ja-JP' }).workspaceLanguage, 'ja-JP')
  // A language this bridge does not know must not make the welcome (and the connection) fail.
  assert.equal(bridgeRuntimeWelcomeMessageSchema.parse({ ...welcome, workspaceLanguage: 'it-IT' }).workspaceLanguage, 'it-IT')
})

test('no workspace language value, however malformed, fails the welcome', () => {
  for (const value of [42, { locale: 'de-DE' }, 'x'.repeat(500), ['fr-FR']]) {
    assert.equal(bridgeRuntimeWelcomeMessageSchema.safeParse({ ...welcome, workspaceLanguage: value }).success, true)
  }
})

test('a live workspace language change is its own outbound message', () => {
  const parsed = bridgeRuntimeOutboundMessageSchema.parse({ type: 'bridge.workspace.language', workspaceLanguage: 'de-DE' })
  assert.deepEqual(parsed, { type: 'bridge.workspace.language', workspaceLanguage: 'de-DE' })
  assert.equal(bridgeRuntimeOutboundMessageSchema.safeParse({ type: 'bridge.workspace.language', workspaceLanguage: null }).success, true)
})

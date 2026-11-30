import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BridgeRuntimeOutboundMessage } from '@printstream/shared'
import { bridgeSessionManager } from './bridge-session-manager.js'

function fakeConnection(bridgeId: string, workspaceId: string | null, inbox: BridgeRuntimeOutboundMessage[]) {
  return {
    bridgeId,
    workspaceId,
    send(message: BridgeRuntimeOutboundMessage) { inbox.push(message) },
    close() {}
  }
}

test('a workspace language change reaches only that workspace\'s connected bridges', () => {
  const ours: BridgeRuntimeOutboundMessage[] = []
  const theirs: BridgeRuntimeOutboundMessage[] = []
  const unpaired: BridgeRuntimeOutboundMessage[] = []
  const connections = [
    fakeConnection('lang-bridge-a', 'lang-workspace-1', ours),
    fakeConnection('lang-bridge-b', 'lang-workspace-2', theirs),
    fakeConnection('lang-bridge-c', null, unpaired)
  ]
  for (const connection of connections) bridgeSessionManager.registerConnection(connection)
  try {
    const sent = bridgeSessionManager.sendToWorkspace('lang-workspace-1', { type: 'bridge.workspace.language', workspaceLanguage: 'de-DE' })
    assert.equal(sent, 1)
    assert.deepEqual(ours, [{ type: 'bridge.workspace.language', workspaceLanguage: 'de-DE' }])
    assert.deepEqual(theirs, [])
    assert.deepEqual(unpaired, [])
  } finally {
    for (const connection of connections) bridgeSessionManager.unregisterConnection(connection.bridgeId, connection)
  }
})

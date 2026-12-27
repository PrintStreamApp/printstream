/**
 * What a simulated bridge may still answer for itself. Anything its simulator leaves unanswered must
 * be refused, never handed to a handler that talks to a printer or to the internet.
 */
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type WebSocket from 'ws'
import type { BridgeRuntimeOutboundMessage } from '@printstream/shared'
import { isBridgeLocalRpcMethod } from './local-rpc-methods.js'
import { BridgeRuntimeClient, type BridgeRuntimeSimulator } from './runtime.js'

type RpcRequest = Extract<BridgeRuntimeOutboundMessage, { type: 'bridge.rpc.request' }>
type Reply = { type: string; id: string; error?: string }

/** Send one request to a bridge whose simulator answers nothing, and return what it replied. */
async function ask(method: string, params: unknown = {}): Promise<Reply> {
  const silent: BridgeRuntimeSimulator = {
    start: () => undefined, stop: () => undefined, updatePrinters: () => undefined, handleCommand: () => undefined,
    handleRpcRequest: () => false, watchCamera: () => undefined, unwatchCamera: () => undefined
  }
  const replies: Reply[] = []
  const socket = { send: (message: string) => { replies.push(JSON.parse(message) as Reply) } } as unknown as WebSocket
  const client = new BridgeRuntimeClient({ simulator: silent }) as unknown as {
    handleRpcRequest(target: WebSocket, request: RpcRequest): Promise<void>
  }
  await client.handleRpcRequest(socket, { type: 'bridge.rpc.request', id: 'r1', method, params } as RpcRequest)
  assert.equal(replies.length, 1, method)
  return replies[0]!
}

test('a simulated bridge refuses what would reach a printer or the internet', async () => {
  const fetched = mock.method(globalThis, 'fetch', async () => { throw new Error('the network was reached') })
  try {
    for (const method of ['bambu.cloud.request', 'firmware.upload', 'storage.delete', 'printer.validateConnection', 'bridge.update.install', 'camera.snapshot', 'a.later.method']) {
      const reply = await ask(method)
      assert.equal(reply.type, 'bridge.rpc.error', method)
      assert.equal(reply.error, `The simulated bridge does not support ${method}`)
    }
    assert.equal(fetched.mock.callCount(), 0)
  } finally {
    fetched.mock.restore()
  }
})

test('a simulated bridge still answers for its own files and process', async () => {
  assert.equal((await ask('bridge.ping')).type, 'bridge.rpc.success')
  for (const method of ['library.store', 'library.inspect3mf', 'system.logs', 'debug.capture.read', 'bridge.backup.list']) assert.equal(isBridgeLocalRpcMethod(method), true, method)
})

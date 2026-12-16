process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, IncomingMessage, type Server } from 'node:http'
import { Socket, type AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, mock, test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { attachBridgeSessionServer } from './bridge-session-server.js'
import { attachWebSocketServer } from './ws-server.js'

/** Both endpoints carry the same guarantee, so every case runs against each of them. */
const endpoints = [
  { name: 'client', path: '/ws', attach: attachWebSocketServer },
  { name: 'bridge', path: '/api/bridge-runtime/connect', attach: attachBridgeSessionServer }
]

afterEach(() => mock.restoreAll())

for (const endpoint of endpoints) {
  test(`${endpoint.name} endpoint contains an error on a socket it has not accepted yet`, async () => {
    const server = createServer()
    const attached = endpoint.attach(server)
    try {
      // A path the endpoint does not own: the socket is still handed to it, and never to `ws`.
      const request = new IncomingMessage(new Socket())
      request.url = '/elsewhere'
      const socket = new PassThrough()
      server.emit('upgrade', request, socket, Buffer.alloc(0))

      assert.doesNotThrow(() => socket.emit('error', new Error('connection lost')))
    } finally {
      await attached.close()
    }
  })

  test(`${endpoint.name} endpoint logs an accepted connection's error and keeps serving`, async () => {
    const warn = mock.method(console, 'warn', () => undefined)
    const server = createServer()
    const attached = endpoint.attach(server)
    try {
      const url = await listen(server, endpoint.path)
      const accepted = captureAcceptedSocket()
      const client = new WebSocket(url)
      await once(client, 'open')
      const serverSocket = await accepted

      assert.doesNotThrow(() => serverSocket.emit('error', new Error('connection lost')))
      assert.equal(warn.mock.calls.filter((call) => call.arguments[1] === 'connection lost').length, 1)

      const next = new WebSocket(url)
      await once(next, 'open')
      client.terminate()
      next.terminate()
    } finally {
      await attached.close()
      await new Promise((resolve) => server.close(resolve))
    }
  })
}

test('client endpoint contains a socket error while the session is being looked up', async () => {
  const server = createServer()
  const attached = attachWebSocketServer(server)
  try {
    const request = new IncomingMessage(new Socket())
    request.url = '/ws'
    const socket = new PassThrough()
    // Emitting runs the handler up to its first await, which is the lookup.
    server.emit('upgrade', request, socket, Buffer.alloc(0))

    assert.doesNotThrow(() => socket.emit('error', new Error('connection lost')))
    socket.destroy()
  } finally {
    await attached.close()
  }
})

/** Resolves with the next server-side socket any endpoint accepts. */
function captureAcceptedSocket(): Promise<WebSocket> {
  return new Promise((resolve) => {
    const original = WebSocketServer.prototype.emit
    mock.method(WebSocketServer.prototype, 'emit', function (this: WebSocketServer, event: string, ...args: unknown[]) {
      const handled = original.call(this, event, ...args)
      if (event === 'connection') resolve(args[0] as WebSocket)
      return handled
    })
  })
}

async function listen(server: Server, path: string): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `ws://127.0.0.1:${(server.address() as AddressInfo).port}${path}`
}

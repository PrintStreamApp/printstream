/**
 * Error handling shared by the API's WebSocket endpoints (`/ws` and the bridge session).
 *
 * Node raises an `error` event that nobody listens for as an uncaught exception, and
 * `process-crash-handlers.ts` then exits the server. One connection failing must only ever end
 * that connection, so both endpoints attach these listeners to every socket they are handed.
 */
import type { Duplex } from 'node:stream'
import type { WebSocket } from 'ws'

/**
 * Keeps a connection error on a raw upgrade socket from reaching the process. Node hands the
 * socket over without its own listener, and `ws` adds one only once it takes the socket, so call
 * this first thing in the `upgrade` handler, before any check or asynchronous lookup.
 *
 * The error is dropped on purpose: a peer that goes away mid-connect is routine, Node has already
 * destroyed the socket, and `ws` ignores a destroyed socket if the upgrade still goes ahead.
 */
export function guardUpgradeSocket(socket: Duplex): void {
  socket.on('error', () => undefined)
}

/**
 * Logs an accepted WebSocket's error instead of letting it reach the process. `ws` closes the
 * connection itself and reports at most one error per socket, so the endpoint's `close` handler
 * still does the cleanup and the log stays at one line per connection.
 *
 * @param label the endpoint's log prefix, for example `ws`.
 */
export function logWebSocketErrors(socket: WebSocket, label: string): void {
  socket.on('error', (error) => {
    console.warn(`[${label}] connection closed after an error`, error.message)
  })
}

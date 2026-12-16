/**
 * Outbound bridge session server.
 *
 * Handles the long-lived WebSocket connections initiated by bridge
 * runtimes. Each session authenticates with the bridge runtime token,
 * then carries RPC traffic and status snapshots back to the API.
 */
import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, WebSocket } from 'ws'
import {
  bridgeRuntimeInboundMessageSchema,
  exceedsJsonLimits,
  type BridgeRuntimeInboundMessage,
  type JsonLimits
} from '@printstream/shared'
import { Prisma } from '@prisma/client'
import { rootPrisma } from './prisma.js'
import { recoverBridgePrinterAssignments } from './bridge-assignment-recovery.js'
import { bridgeRuntimeTokenMatches } from './bridge-runtime-auth.js'
import { syncBridgePrinterConfig } from './bridge-printer-config.js'
import { bridgeSessionManager } from './bridge-session-manager.js'
import { welcomeWorkspaceLanguage } from './general-settings.js'
import {
  clearBridgeDebugCaptureStatus,
  setBridgeDebugCaptureStatus
} from './bridge-debug-capture.js'
import {
  clearBridgeBackupStatus,
  setBridgeBackupStatus
} from './bridge-backup-status.js'
import { inactiveBridgeDebugCaptureStatus } from '@printstream/shared'
import { printerDiscovery } from './printer-discovery.js'
import { printerManager } from './printer-manager.js'
import { wsBroadcaster } from './ws-server.js'
import { recordBridgeMessageDropped, recordBridgeMetricsSnapshot, clearBridgeMetrics } from './metrics.js'
import { ingestBridgeCrashReport } from './bridge-crash-reports.js'
import { broadcastBridgesChanged, broadcastPrinterViewsChanged } from './ws-resource-events.js'
import { guardUpgradeSocket, logWebSocketErrors } from './websocket-errors.js'

const CONNECT_PATH = '/api/bridge-runtime/connect'
const HELLO_TIMEOUT_MS = 5_000
const BRIDGE_LAST_SEEN_UPDATE_INTERVAL_MS = 60_000

/**
 * Server->bridge WebSocket ping cadence. Reverse proxies (Cloudflare, nginx)
 * idle-close a proxied WebSocket after ~100s with no traffic in the
 * server->client direction; the bridge's upstream `bridge.heartbeat` does not
 * reset that timer, so without a server-originated frame the session is reaped
 * roughly every 100s: flipping every printer on the bridge offline until it
 * reconnects. Pinging well inside that window keeps the session alive (and, as
 * with the /ws client heartbeat, reaps half-open bridge sockets). The bridge's
 * `ws` client auto-responds to these pings with pongs, so no bridge change is
 * needed for liveness to be observed.
 */
const HEARTBEAT_INTERVAL_MS = 30_000

/** All a connection may send before it is identified. A hello is under 2 KB; the rest is margin. */
const MAX_BYTES_BEFORE_HELLO = 1024 * 1024

/** A hello is one flat object of about a dozen fields. */
const HELLO_JSON_LIMITS: JsonLimits = { maxArrayItems: 1_000, maxObjectEntries: 1_000, maxContainers: 100 }

/**
 * Any message but an RPC result. The largest is a printer's full status report, at a few thousand
 * values.
 */
const MESSAGE_JSON_LIMITS: JsonLimits = { maxArrayItems: 50_000, maxObjectEntries: 50_000, maxContainers: 10_000 }

export interface AttachedBridgeSessionServer {
  close(): Promise<void>
}

/** Liveness flag the bridge heartbeat sweep tracks on each session socket. */
type BridgeHeartbeatSocket = WebSocket & { isAlive?: boolean }

/**
 * One heartbeat pass over the connected bridge sockets: terminate any that did
 * not pong since the previous sweep (half-open / proxy-dropped), then ping the
 * rest. The ping doubles as the keepalive that stops an idle reverse proxy from
 * reaping an otherwise-healthy bridge session. Extracted for unit testing.
 */
export function sweepBridgeSessionHeartbeat(clients: Iterable<WebSocket>): void {
  for (const socket of clients) {
    const liveSocket = socket as BridgeHeartbeatSocket
    if (liveSocket.isAlive === false) {
      socket.terminate()
      continue
    }
    liveSocket.isAlive = false
    try {
      socket.ping()
    } catch {
      // Ping on an already-broken socket throws; the next sweep terminates it.
    }
  }
}

export function attachBridgeSessionServer(server: HttpServer): AttachedBridgeSessionServer {
  const wss = new WebSocketServer({ noServer: true })
  let closed = false

  // Keep proxied bridge sessions alive (and reap dead ones); see HEARTBEAT_INTERVAL_MS.
  const heartbeat = setInterval(() => sweepBridgeSessionHeartbeat(wss.clients), HEARTBEAT_INTERVAL_MS)
  heartbeat.unref()

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    guardUpgradeSocket(socket)
    const url = request.url?.split('?')[0]
    if (url !== CONNECT_PATH) {
      return
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, socket)
    })
  }

  server.on('upgrade', handleUpgrade)

  wss.on('connection', (socket: WebSocket, transport: Duplex) => {
    logWebSocketErrors(socket, 'bridge-session')
    // Heartbeat liveness: a pong to our periodic ping marks the socket alive;
    // the sweep terminates any that miss a round-trip (see HEARTBEAT_INTERVAL_MS).
    const liveSocket = socket as BridgeHeartbeatSocket
    liveSocket.isAlive = true
    socket.on('pong', () => { liveSocket.isAlive = true })

    let authenticatedBridgeId: string | null = null
    let authenticatedConnection: Parameters<typeof bridgeSessionManager.registerConnection>[0] | null = null
    // Set synchronously when the first hello is seen so a frame arriving before
    // the async authenticate resolves can't spawn a second authenticate/register
    // or get a spurious 4002 close while a valid hello is in flight.
    let authenticating = false
    let lastHeartbeatPersistedAtMs = 0
    // Surface contract drift (a bridge frame this server can't decode) once per
    // socket: enough to be observable without letting a noisy/pre-auth socket
    // flood the log buffer.
    let loggedParseFailure = false
    const helloTimer = setTimeout(() => {
      socket.close(4001, 'bridge hello timeout')
    }, HELLO_TIMEOUT_MS)
    // `ws` has one message size limit per server, which must leave room for the file transfers of a
    // bridge that is signed in, so what an unidentified one may send is counted here instead.
    let bytesBeforeHello = 0
    const countBytesBeforeHello = (chunk: Buffer) => {
      bytesBeforeHello += chunk.length
      if (bytesBeforeHello > MAX_BYTES_BEFORE_HELLO) socket.terminate()
    }
    transport.on('data', countBytesBeforeHello)
    const takeHeartbeatLastSeenAt = (): Date | null => {
      const now = Date.now()
      if (lastHeartbeatPersistedAtMs !== 0 && now - lastHeartbeatPersistedAtMs < BRIDGE_LAST_SEEN_UPDATE_INTERVAL_MS) {
        return null
      }
      lastHeartbeatPersistedAtMs = now
      return new Date(now)
    }

    socket.on('message', (data) => {
      const parsed = parseBridgeMessage(data, authenticatedBridgeId == null)
      if (!parsed.ok) {
        recordBridgeMessageDropped(parsed.reason)
        if (!loggedParseFailure) {
          loggedParseFailure = true
          console.warn('[bridge-session] dropped malformed inbound message', {
            bridgeId: authenticatedBridgeId,
            reason: parsed.reason,
            type: parsed.type,
            issues: parsed.issues
          })
        }
        return
      }
      const message = parsed.message

      if (!authenticatedBridgeId) {
        if (authenticating) {
          // A hello is already being authenticated; drop further frames (a
          // duplicate hello or a pipelined message) until it resolves rather
          // than racing a second register or closing 4002 prematurely.
          return
        }
        if (message.type !== 'bridge.hello') {
          socket.close(4002, 'bridge hello required')
          return
        }

        authenticating = true
        void authenticateBridgeHello(socket, message).then(async (context) => {
          if (!context) return
          // Read before the connection is registered: once registered, a pairing can send its own
          // welcome, and a hello welcome still waiting on this read must not overtake it. Read
          // before this socket claims the bridge id, too: the close handler tears a bridge down by
          // that id, so a socket that closed during the read would otherwise take the bridge's
          // older live session down with it.
          const workspaceLanguage = await welcomeWorkspaceLanguage(context.workspaceId)
          // Closed during the read: register nothing, so the older session (if any) stays live and
          // a dead socket never becomes the bridge's connection.
          if (socket.readyState !== WebSocket.OPEN) return
          clearTimeout(helloTimer)
          lastHeartbeatPersistedAtMs = Date.now()
          transport.off('data', countBytesBeforeHello)
          authenticatedBridgeId = context.bridgeId
          authenticatedConnection = {
            bridgeId: context.bridgeId,
            workspaceId: context.workspaceId,
            send(outboundMessage) {
              if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify(outboundMessage))
              }
            },
            close(code, reason) {
              socket.close(code, reason)
            }
          }
          bridgeSessionManager.registerConnection(authenticatedConnection)
          socket.send(JSON.stringify({
            type: 'bridge.welcome',
            bridgeId: context.bridgeId,
            connected: context.workspaceId != null,
            workspaceId: context.workspaceId,
            heartbeatIntervalSeconds: 15,
            workspaceLanguage
          }))
          void recoverAndSyncBridgePrinters(context.bridgeId, context.workspaceId)
        }).catch((error) => {
          console.warn('[bridge-session] hello handling failed', (error as Error).message)
          socket.close(4003, 'bridge authentication failed')
        }).finally(() => {
          authenticating = false
        })
        return
      }

      handleAuthenticatedMessage(
        authenticatedBridgeId,
        authenticatedConnection?.workspaceId ?? null,
        message,
        takeHeartbeatLastSeenAt
      )
    })

    socket.on('close', () => {
      clearTimeout(helloTimer)
      if (authenticatedBridgeId) {
        // A reconnect/duplicate replaces the connection (registerConnection closes
        // the old socket) before this close fires. If a newer session already owns
        // this bridge id, skip all bridge-wide teardown: marking its printers
        // offline / clearing discovery here would clobber the live new session.
        if (!bridgeSessionManager.isActiveConnection(authenticatedBridgeId, authenticatedConnection ?? undefined)) {
          return
        }
        const workspaceId = authenticatedConnection?.workspaceId ?? null
        const clearedPrinterIds = bridgeSessionManager.clearBridgePrinterFtpActivity(authenticatedBridgeId)
        clearBridgeDebugCaptureStatus(authenticatedBridgeId)
        clearBridgeBackupStatus(authenticatedBridgeId)
        clearBridgeMetrics(authenticatedBridgeId)
        if (workspaceId) {
          for (const printerId of clearedPrinterIds) {
            wsBroadcaster.broadcast({ type: 'printer.ftps.active', printerId, active: false }, workspaceId)
          }
          // A disconnected bridge can no longer be controlled or report capture
          // progress; clear the banner. It re-announces on reconnect.
          wsBroadcaster.broadcast(
            { type: 'bridge.debug.capture', bridgeId: authenticatedBridgeId, status: inactiveBridgeDebugCaptureStatus },
            workspaceId
          )
          broadcastBridgesChanged(workspaceId)
        }
        bridgeSessionManager.unregisterConnection(authenticatedBridgeId, authenticatedConnection ?? undefined)
        printerDiscovery.clearBridge(authenticatedBridgeId)
        printerManager.markBridgeDisconnected(authenticatedBridgeId)
      }
    })
  })

  return {
    async close(): Promise<void> {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      server.off('upgrade', handleUpgrade)
      for (const socket of wss.clients) {
        socket.terminate()
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve())
      })
    }
  }
}

/** A WebSocket message's bytes, whichever form `ws` delivered them in. */
function rawDataToBuffer(data: WebSocket.RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.isBuffer(data) ? data : Buffer.from(data)
}

function isRpcSuccess(message: unknown): boolean {
  return (message as { type?: unknown } | null)?.type === 'bridge.rpc.success'
}

type ParsedBridgeMessage =
  | { ok: true; message: BridgeRuntimeInboundMessage }
  | { ok: false; reason: 'invalid-json' | 'schema' | 'too-large'; type?: unknown; issues?: unknown }

/**
 * Parse and validate one inbound frame.
 *
 * @param beforeHello Whether the bridge has yet to identify itself, when only a hello is expected.
 */
function parseBridgeMessage(data: WebSocket.RawData, beforeHello: boolean): ParsedBridgeMessage {
  const bytes = rawDataToBuffer(data)
  if (beforeHello && exceedsJsonLimits(bytes, HELLO_JSON_LIMITS)) return { ok: false, reason: 'too-large' }

  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }

  // An RPC result is opaque here and can be a whole debug capture; its caller validates it. Every
  // other message is validated below, so it must be a plausible size first.
  if (!isRpcSuccess(parsed) && exceedsJsonLimits(bytes, MESSAGE_JSON_LIMITS)) {
    return { ok: false, reason: 'too-large', type: (parsed as { type?: unknown } | null)?.type }
  }
  const result = bridgeRuntimeInboundMessageSchema.safeParse(parsed)
  if (!result.success) {
    const type = typeof parsed === 'object' && parsed !== null && 'type' in parsed
      ? (parsed as { type?: unknown }).type
      : undefined
    return { ok: false, reason: 'schema', type, issues: result.error.issues.slice(0, 5) }
  }
  return { ok: true, message: result.data }
}

async function authenticateBridgeHello(
  socket: WebSocket,
  message: Extract<BridgeRuntimeInboundMessage, { type: 'bridge.hello' }>
): Promise<{ bridgeId: string; workspaceId: string | null } | null> {
  const bridge = await rootPrisma.bridge.findUnique({
    where: { id: message.bridgeId },
    select: {
      id: true,
      workspaceId: true,
      version: true,
      releaseFingerprint: true,
      buildRevision: true,
      sourceFingerprint: true,
      protocolVersion: true,
      runnerAbiVersion: true,
      updateChannel: true,
      runtimeTokenHash: true
    }
  })

  if (!bridge || !bridgeRuntimeTokenMatches(message.runtimeToken, bridge.runtimeTokenHash)) {
    socket.close(4003, 'bridge authentication failed')
    return null
  }

  await rootPrisma.bridge.update({
    where: { id: bridge.id },
    data: {
      lastSeenAt: new Date(),
      ...(message.version ? { version: message.version } : {}),
      ...(message.releaseFingerprint ? { releaseFingerprint: message.releaseFingerprint } : {}),
      ...(message.buildRevision ? { buildRevision: message.buildRevision } : {}),
      // "Don't know" must not preserve a stale value: a bridge whose image
      // changed underneath it (rebuild while running an activated bundle)
      // would otherwise be pinned to the old image fingerprint forever.
      sourceFingerprint: message.sourceFingerprint ?? null,
      ...(message.protocolVersion != null ? { protocolVersion: message.protocolVersion } : {}),
      ...(message.runnerAbiVersion ? { runnerAbiVersion: message.runnerAbiVersion } : {}),
      updateStatus: null,
      latestAvailableVersion: null,
      lastUpdateCheckAt: new Date(),
      lastUpdateError: null,
      lastUpdateErrorText: Prisma.DbNull
    }
  })
  if (bridge.workspaceId) {
    broadcastBridgesChanged(bridge.workspaceId)
  }

  return {
    bridgeId: bridge.id,
    workspaceId: bridge.workspaceId
  }
}

function handleAuthenticatedMessage(
  bridgeId: string,
  workspaceId: string | null,
  message: BridgeRuntimeInboundMessage,
  takeHeartbeatLastSeenAt: () => Date | null
): void {
  switch (message.type) {
    case 'bridge.heartbeat': {
      const lastSeenAt = takeHeartbeatLastSeenAt()
      if (!lastSeenAt) return
      void rootPrisma.bridge.update({
        where: { id: bridgeId },
        data: { lastSeenAt }
      }).catch((error) => {
        console.warn(`[bridge-session] heartbeat lastSeenAt write failed for bridge ${bridgeId}`, (error as Error).message)
      })
      return
    }
    case 'bridge.rpc.success': {
      bridgeSessionManager.resolveRpcSuccess(message.id, message.result)
      return
    }
    case 'bridge.rpc.progress': {
      bridgeSessionManager.resolveRpcProgress(message.id, message.bytesSent, message.totalBytes ?? null)
      return
    }
    case 'bridge.rpc.error': {
      bridgeSessionManager.resolveRpcError(message.id, message.error)
      return
    }
    case 'bridge.camera.frame': {
      bridgeSessionManager.handleCameraFrame(bridgeId, message.printerId, message.jpegBase64)
      return
    }
    case 'bridge.printer.ftps.active': {
      const changed = bridgeSessionManager.setPrinterFtpActivity(bridgeId, message.printerId, message.active)
      if (changed && workspaceId) {
        wsBroadcaster.broadcast({ type: 'printer.ftps.active', printerId: message.printerId, active: message.active }, workspaceId)
      }
      return
    }
    case 'bridge.printer.report': {
      printerManager.ingestBridgeReport(message.printerId, message.report, bridgeId)
      return
    }
    case 'bridge.printer.discovered': {
      printerDiscovery.setBridgePrinters(bridgeId, message.printers)
      if (workspaceId) {
        void recoverAndSyncBridgePrinters(bridgeId, workspaceId)
      }
      return
    }
    case 'bridge.printer.offline': {
      printerManager.markBridgePrinterOffline(message.printerId, bridgeId)
      return
    }
    case 'bridge.printer.connection': {
      printerManager.ingestBridgeConnectionValidation(message.printerId, message.validation, bridgeId)
      return
    }
    case 'bridge.printer.status': {
      bridgeSessionManager.setPrinterStatus(bridgeId, message.printer)
      printerManager.ingestBridgeStatus(message.printer, bridgeId, message.faultSources)
      return
    }
    case 'bridge.printer.removed': {
      bridgeSessionManager.removePrinterStatus(message.printerId)
      return
    }
    case 'bridge.debug.capture.status': {
      setBridgeDebugCaptureStatus(bridgeId, message.status)
      if (workspaceId) {
        wsBroadcaster.broadcast({ type: 'bridge.debug.capture', bridgeId, status: message.status }, workspaceId)
      }
      return
    }
    case 'bridge.backup.status': {
      setBridgeBackupStatus(bridgeId, message.status)
      if (workspaceId) {
        wsBroadcaster.broadcast({ type: 'bridge.backup', bridgeId, status: message.status }, workspaceId)
      }
      return
    }
    case 'bridge.metrics': {
      recordBridgeMetricsSnapshot(bridgeId, workspaceId, message.metrics)
      return
    }
    case 'bridge.crash.report': {
      // Fire-and-forget: recording a crash must never stall the session loop.
      void ingestBridgeCrashReport({ bridgeId, sessionWorkspaceId: workspaceId, report: message.report })
        .catch((error) => console.error(`[bridge-crash] failed to record crash report for bridge ${bridgeId}`, (error as Error).message))
      return
    }
    case 'bridge.hello': {
      return
    }
  }
}

async function recoverAndSyncBridgePrinters(bridgeId: string, workspaceId: string | null): Promise<void> {
  const recoveredPrinters = workspaceId
    ? await recoverBridgePrinterAssignments({ bridgeId, workspaceId })
    : []
  await syncBridgePrinterConfig(bridgeId)
  if (workspaceId && recoveredPrinters.length > 0) {
    broadcastPrinterViewsChanged(workspaceId)
  }
}


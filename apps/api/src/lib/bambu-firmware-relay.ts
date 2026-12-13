/**
 * Where the API reaches Bambu Lab's firmware pages and packages from: the printer's
 * own bridge when it can, this server otherwise.
 *
 * **Bridge-preferred, and why.** A cloud server reaches Bambu from one shared
 * datacenter IP for every workspace, and Bambu's edge rate-limits and challenges
 * clients it sees as busy. A bridge spreads that traffic over each household's own
 * connection, as Bambu Studio does, and is where the firmware package has to land
 * anyway. The direct path
 * stays for a printer with no connected bridge, or a bridge too old to know the
 * firmware methods; falling back is logged, so traffic quietly drifting back onto the
 * shared IP shows up in the logs.
 *
 * Owns only routing. URL construction lives in the shared relay contract
 * (`packages/shared/src/bambu-firmware-relay.ts`) and the page fetch in
 * `packages/bridge-runtime/src/bambu-firmware-page.ts`, both of which the bridge runs too; parsing
 * belongs to the firmware-updates plugin. Counterpart: `apps/bridge/src/firmware-rpc.ts`.
 */
import {
  BRIDGE_FIRMWARE_RPC_METHODS,
  bambuFirmwarePageResultSchema,
  bridgeFirmwareDownloadResultSchema,
  bridgeFirmwareUploadResultSchema,
  isUnsupportedBridgeRpcError,
  type BambuFirmwarePageRequest,
  type BambuFirmwarePageResult,
  type BridgeFirmwareDownloadResult,
  type BridgeFirmwareUploadResult,
  type Printer
} from '@printstream/shared'
import { fetchBambuFirmwarePage } from '@printstream/bridge-runtime'
import { bridgeSessionManager } from './bridge-session-manager.js'

/** Outlives the shared page timeout, so the bridge reports its own timeout first. */
const PAGE_RPC_TIMEOUT_MS = 45_000

/**
 * Idle timeout for the package download and upload, matching the printer storage
 * uploads (`BRIDGE_STORAGE_UPLOAD_TIMEOUT_MS`). Each progress report resets it, so
 * it bounds a silent stretch: waiting behind another transfer in the printer's FTP
 * queue, or the printer finishing a 1.5 GB write, not the whole transfer.
 */
const TRANSFER_RPC_IDLE_TIMEOUT_MS = 30 * 60_000

export type BambuFirmwareRoute = 'bridge' | 'direct'

export interface BambuFirmwareRelayLogger {
  info(message: string, meta?: unknown): void
}

type ProgressCallback = (bytes: number, totalBytes: number | null) => void

type DirectPageFetcher = (request: BambuFirmwarePageRequest, signal?: AbortSignal) => Promise<BambuFirmwarePageResult>

let directPageFetcher: DirectPageFetcher = fetchBambuFirmwarePage

/** Replaces the direct page fetch (tests stand in for Bambu); `null` restores it. */
export function setDirectFirmwarePageFetcherForTests(fetcher: DirectPageFetcher | null): void {
  directPageFetcher = fetcher ?? fetchBambuFirmwarePage
}

/**
 * Fetches one firmware page, preferring `bridgeId`.
 *
 * Falls back to a direct fetch when there is no bridge, it is not connected, it is
 * too old to know the method, or the RPC itself fails. Network failures on the
 * direct path throw; an HTTP error status is a result, not a failure.
 */
export async function fetchBambuFirmwarePageRouted(
  request: BambuFirmwarePageRequest,
  options: { bridgeId: string | null; logger: BambuFirmwareRelayLogger; signal?: AbortSignal }
): Promise<{ result: BambuFirmwarePageResult; route: BambuFirmwareRoute }> {
  const { bridgeId, logger, signal } = options

  if (bridgeId && bridgeSessionManager.isConnected(bridgeId)) {
    try {
      const raw = await bridgeSessionManager.requestCancellableRpc<unknown>(
        bridgeId,
        BRIDGE_FIRMWARE_RPC_METHODS.page,
        request,
        signal,
        { timeoutMs: PAGE_RPC_TIMEOUT_MS }
      )
      return { result: bambuFirmwarePageResultSchema.parse(raw), route: 'bridge' }
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw error
      const reason = isUnsupportedBridgeRpcError(error)
        ? 'the bridge is too old to fetch firmware pages'
        : (error as Error).message
      logger.info(`Firmware page fetch fell back to a direct server call (${reason})`)
    }
  }

  return { result: await directPageFetcher(request, signal), route: 'direct' }
}

/**
 * Whether `bridgeId` can stage firmware itself. False for a missing or disconnected
 * bridge; an old bridge is only discovered when {@link downloadFirmwareOnBridge}
 * rejects with an unsupported-method error.
 */
export function canStageFirmwareOnBridge(bridgeId: string | null): bridgeId is string {
  return Boolean(bridgeId && bridgeSessionManager.isConnected(bridgeId))
}

/**
 * Has the bridge download a firmware package from Bambu's CDN into its own cache.
 * `onProgress` receives bytes downloaded and the total when known. Rejects with the
 * bridge's unsupported-method error on a bridge too old for it.
 */
export async function downloadFirmwareOnBridge(
  bridgeId: string,
  url: string,
  onProgress: ProgressCallback,
  signal?: AbortSignal
): Promise<BridgeFirmwareDownloadResult> {
  const raw = await bridgeSessionManager.requestCancellableRpc<unknown>(
    bridgeId,
    BRIDGE_FIRMWARE_RPC_METHODS.download,
    { url },
    signal,
    { timeoutMs: TRANSFER_RPC_IDLE_TIMEOUT_MS, onProgress }
  )
  return bridgeFirmwareDownloadResultSchema.parse(raw)
}

/**
 * Has the bridge copy a package it downloaded onto the printer's storage at
 * `remotePath`. The bridge deletes its cached copy once the copy succeeds.
 */
export async function uploadFirmwareFromBridge(
  bridgeId: string,
  printer: Printer,
  fileName: string,
  remotePath: string,
  onProgress: ProgressCallback,
  signal?: AbortSignal
): Promise<BridgeFirmwareUploadResult> {
  const raw = await bridgeSessionManager.requestCancellableRpc<unknown>(
    bridgeId,
    BRIDGE_FIRMWARE_RPC_METHODS.upload,
    { printer, fileName, remotePath },
    signal,
    { timeoutMs: TRANSFER_RPC_IDLE_TIMEOUT_MS, onProgress }
  )
  return bridgeFirmwareUploadResultSchema.parse(raw)
}

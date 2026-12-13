/**
 * Firmware relay RPCs served by the bridge: Bambu's firmware pages, and staging a
 * firmware package on a printer straight from Bambu's CDN.
 *
 * The runtime owns request ids, socket replies and abort-controller cleanup. This
 * module owns the HTTP and file work: it fetches pages and packages from the bridge's
 * own network, so firmware traffic leaves from the household rather than one shared
 * cloud server IP, keeps at most one package in the firmware cache (unless two
 * printers are copying different ones), and copies it to the printer over FTPS.
 *
 * Policy stays API-side because the bridge deploys separately and lags: this module
 * does not parse pages, choose versions, or decide whether a status means success.
 * Contracts and URL rules: `packages/shared/src/bambu-firmware-relay.ts`.
 */
import { randomUUID } from 'node:crypto'
import { createWriteStream, type Stats } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  BAMBU_FIRMWARE_FILE_HOSTS,
  BAMBU_FIRMWARE_USER_AGENT,
  BRIDGE_FIRMWARE_RPC_METHODS,
  FIRMWARE_PACKAGE_NOT_CACHED_ERROR_PREFIX,
  bambuFirmwarePageRequestSchema,
  bambuFirmwarePageResultSchema,
  bridgeFirmwareDownloadParamsSchema,
  bridgeFirmwareDownloadResultSchema,
  bridgeFirmwareUploadParamsSchema,
  bridgeFirmwareUploadResultSchema,
  createAbortError,
  fetchWithinAllowedHosts,
  firmwareFileNameFromUrl,
  requireHttpsUrlOnHosts
} from '@printstream/shared'
import { fetchBambuFirmwarePage, uploadFileToPrinterPath } from '@printstream/bridge-runtime'
import { env } from './env.js'

type FirmwareRpcResult = { handled: true; result: unknown } | { handled: false }

type ProgressReporter = (bytesSent: number, totalBytes: number | null) => void

/** Partial downloads carry this prefix so a crash never leaves a "cached" half file. */
const PARTIAL_PREFIX = '.partial-'

/** Room kept free beyond the package itself, so staging never fills the bridge's disk. */
const FREE_SPACE_MARGIN_BYTES = 256 * 1024 * 1024

/**
 * A cached package younger than this is kept by the prune even when no copy is reading it:
 * the API downloads and copies in two separate RPCs, so a package another printer has just
 * downloaded sits unread until its copy starts. Matches the API's transfer idle timeout.
 */
const RECENT_PACKAGE_MS = 30 * 60_000

/** Progress is sent at most this often: a 1.5 GB package would otherwise send ~25,000 messages. */
const PROGRESS_INTERVAL_MS = 250

/**
 * Cached packages a printer copy is reading right now, with how many copies use each.
 * Two printers of one model share a package: neither the post-copy cleanup nor the
 * prune may remove it while the other is still copying.
 */
const packagesInUse = new Map<string, number>()

export interface FirmwareRpcOptions {
  /** Overrides the cache directory (tests). Defaults to `BRIDGE_FIRMWARE_CACHE_DIR`. */
  cacheDir?: string
  /** Overrides the page fetch (tests stand in for Bambu). */
  fetchPage?: typeof fetchBambuFirmwarePage
}

/**
 * Handles a firmware RPC, or returns unhandled for another method family.
 * `signal` cancels the page fetch, the package download and the printer upload.
 */
export async function handleFirmwareRpc(
  method: string,
  params: unknown,
  signal: AbortSignal,
  reportProgress: ProgressReporter,
  options: FirmwareRpcOptions = {}
): Promise<FirmwareRpcResult> {
  const cacheDir = options.cacheDir ?? env.BRIDGE_FIRMWARE_CACHE_DIR

  switch (method) {
    case BRIDGE_FIRMWARE_RPC_METHODS.page: {
      const request = bambuFirmwarePageRequestSchema.parse(params)
      const fetchPage = options.fetchPage ?? fetchBambuFirmwarePage
      const result = await fetchPage(request, signal)
      return { handled: true, result: bambuFirmwarePageResultSchema.parse(result) }
    }
    case BRIDGE_FIRMWARE_RPC_METHODS.download: {
      const parsed = bridgeFirmwareDownloadParamsSchema.parse(params)
      const result = await downloadFirmwarePackage(parsed.url, cacheDir, signal, reportProgress)
      return { handled: true, result: bridgeFirmwareDownloadResultSchema.parse(result) }
    }
    case BRIDGE_FIRMWARE_RPC_METHODS.upload: {
      const parsed = bridgeFirmwareUploadParamsSchema.parse(params)
      const localPath = path.join(cacheDir, parsed.fileName)
      const info = await statOrNull(localPath)
      if (!info?.isFile()) throw new Error(`${FIRMWARE_PACKAGE_NOT_CACHED_ERROR_PREFIX} ${parsed.fileName}`)
      throwIfAborted(signal)

      markPackageInUse(parsed.fileName, 1)
      let uploadedPath: string
      try {
        const progress = createThrottledProgress(reportProgress)
        progress(0, info.size)
        uploadedPath = await uploadFileToPrinterPath(
          parsed.printer,
          localPath,
          parsed.remotePath,
          (bytesSent) => progress(bytesSent, info.size),
          { signal }
        )
      } finally {
        markPackageInUse(parsed.fileName, -1)
      }

      // Once the package is on the printer the bridge has no further use for it,
      // unless another printer is still copying it. A failed or cancelled copy keeps
      // it for a retry; the next download of any package prunes it.
      if (!packagesInUse.has(parsed.fileName)) await removeQuietly(localPath)
      return { handled: true, result: bridgeFirmwareUploadResultSchema.parse({ path: uploadedPath, sizeBytes: info.size }) }
    }
    default:
      return { handled: false }
  }
}

/**
 * Downloads a firmware package into the cache and returns its file name and size.
 *
 * A package already in the cache is reused. Otherwise the package streams into a
 * uniquely named partial file (so two printers staging the same version cannot
 * clobber each other) and is renamed into place only when complete. Every other
 * package in the cache is then removed, so the cache never holds more than one.
 */
async function downloadFirmwarePackage(
  rawUrl: string,
  cacheDir: string,
  signal: AbortSignal,
  reportProgress: ProgressReporter
): Promise<{ fileName: string; sizeBytes: number }> {
  // The URL is scraped from Bambu's page by the API: pin it to Bambu's hosts here too.
  const url = requireHttpsUrlOnHosts(rawUrl, BAMBU_FIRMWARE_FILE_HOSTS)
  const fileName = firmwareFileNameFromUrl(url)
  const finalPath = path.join(cacheDir, fileName)
  await mkdir(cacheDir, { recursive: true })

  // Reuse a finished download (a retry after a failed or cancelled printer upload).
  const cached = await statOrNull(finalPath)
  if (cached?.isFile()) {
    reportProgress(cached.size, cached.size)
    return { fileName, sizeBytes: cached.size }
  }

  const response = await fetchWithinAllowedHosts(url, BAMBU_FIRMWARE_FILE_HOSTS, {
    signal,
    headers: { 'User-Agent': BAMBU_FIRMWARE_USER_AGENT }
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Firmware download failed with HTTP ${response.status}`)
  }

  // Clear out packages nobody is copying before measuring free space, so a
  // package left by a failed copy does not crowd out its replacement.
  await pruneCache(cacheDir, fileName)
  const totalBytes = parseContentLength(response.headers.get('content-length'))
  try {
    await assertFreeSpace(cacheDir, totalBytes)
  } catch (error) {
    await response.body.cancel().catch(() => undefined)
    throw error
  }

  // Stream to a partial file, counting bytes for progress. Progress is reported
  // even without a content length, because each report keeps the RPC alive.
  const partialPath = path.join(cacheDir, `${PARTIAL_PREFIX}${randomUUID()}`)
  const progress = createThrottledProgress(reportProgress)
  let received = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      progress(received, totalBytes)
      callback(null, chunk)
    }
  })

  try {
    progress(0, totalBytes)
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      counter,
      createWriteStream(partialPath),
      { signal }
    )
    if (totalBytes !== null && received !== totalBytes) {
      throw new Error(`Firmware download ended early (${received} of ${totalBytes} bytes)`)
    }
    // Another printer may have finished the same package meanwhile and be copying it
    // (Windows cannot rename over an open file): keep its copy and drop ours.
    if ((await statOrNull(finalPath))?.isFile()) await removeQuietly(partialPath)
    else await rename(partialPath, finalPath)
  } catch (error) {
    await removeQuietly(partialPath)
    throw error
  }

  await pruneCache(cacheDir, fileName)
  progress.flush(received, totalBytes)
  return { fileName, sizeBytes: received }
}

/**
 * Refuses a download that would leave less than the safety margin free. Skipped
 * when the size is unknown or the platform cannot report free space.
 */
async function assertFreeSpace(directory: string, requiredBytes: number | null): Promise<void> {
  if (requiredBytes === null) return
  let available: number
  try {
    const info = await statfs(directory)
    available = Number(info.bavail) * Number(info.bsize)
  } catch {
    return
  }
  if (available < requiredBytes + FREE_SPACE_MARGIN_BYTES) {
    const neededMb = Math.ceil((requiredBytes + FREE_SPACE_MARGIN_BYTES) / (1024 * 1024))
    const availableMb = Math.floor(available / (1024 * 1024))
    throw new Error(`Not enough free disk space on the bridge for this firmware (${neededMb} MB needed, ${availableMb} MB free)`)
  }
}

/** Removes every cached package and leftover partial file except `keepFileName`. */
async function pruneCache(cacheDir: string, keepFileName: string): Promise<void> {
  let names: string[]
  try {
    names = await readdir(cacheDir)
  } catch {
    return
  }
  for (const name of names) {
    if (name === keepFileName || packagesInUse.has(name)) continue
    const info = await statOrNull(path.join(cacheDir, name))
    // A partial file younger than a minute may belong to a concurrent download, and a
    // recently finished package may be waiting for its printer copy (see RECENT_PACKAGE_MS).
    const keepFor = name.startsWith(PARTIAL_PREFIX) ? 60_000 : RECENT_PACKAGE_MS
    if (info && Date.now() - info.mtimeMs < keepFor) continue
    await removeQuietly(path.join(cacheDir, name))
  }
}

/** Adjusts how many printer copies are reading `fileName`, forgetting it at zero. */
function markPackageInUse(fileName: string, delta: 1 | -1): void {
  const count = (packagesInUse.get(fileName) ?? 0) + delta
  if (count > 0) packagesInUse.set(fileName, count)
  else packagesInUse.delete(fileName)
}

/**
 * Wraps a progress reporter so it sends at most one report per interval, plus a
 * final report through `flush`. The first report always goes out immediately.
 */
function createThrottledProgress(reportProgress: ProgressReporter): ProgressReporter & {
  flush: ProgressReporter
} {
  let lastSentAt = 0
  const send: ProgressReporter = (bytesSent, totalBytes) => {
    const now = Date.now()
    if (lastSentAt !== 0 && now - lastSentAt < PROGRESS_INTERVAL_MS) return
    lastSentAt = now
    reportProgress(bytesSent, totalBytes)
  }
  return Object.assign(send, {
    flush: (bytesSent: number, totalBytes: number | null) => reportProgress(bytesSent, totalBytes)
  })
}

function parseContentLength(value: string | null): number | null {
  if (!value) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

async function statOrNull(filePath: string): Promise<Stats | null> {
  try {
    return await stat(filePath)
  } catch {
    return null
  }
}

/** Best-effort removal: a file still open elsewhere (Windows) is left for the next prune. */
async function removeQuietly(filePath: string): Promise<void> {
  try {
    await rm(filePath, { force: true })
  } catch (error) {
    console.warn(`[bridge:firmware] could not remove ${path.basename(filePath)}: ${(error as Error).message}`)
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw createAbortError('Bridge RPC cancelled')
}

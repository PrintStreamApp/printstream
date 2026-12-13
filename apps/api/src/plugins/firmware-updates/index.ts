/**
 * Firmware-updates plugin (built-in, API side).
 *
 * Adds two related capabilities on top of the core printer manager:
 *
 * 1. Tells the user which Bambu Lab firmware version is currently
 *    installed on each printer and whether a newer version has been
 *    announced on bambulab.com / the Bambu wiki.
 * 2. For LAN-only updates, stages the requested firmware file on the
 *    printer's SD card root. The printer's bridge downloads it from
 *    Bambu's CDN and copies it over FTPS, so the package (about 1.5 GB
 *    for an H2D) never passes through this server; a bridge too old for
 *    that falls back to the server for packages small enough to relay.
 *    The actual flash still happens from the printer screen
 *    (Settings > Firmware): Bambu does not expose a remote trigger.
 *
 * Upload progress is broadcast to web clients via the shared
 * `plugin.event` envelope so the firmware page can show a live
 * progress bar without polling.
 */
import { z } from 'zod'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import {
  BAMBU_FIRMWARE_FILE_HOSTS,
  BAMBU_FIRMWARE_USER_AGENT,
  PRINTERS_MANAGE_PERMISSION,
  PRINTERS_VIEW_PERMISSION,
  LocalizedError,
  fetchWithinAllowedHosts,
  isFirmwarePackageNotCachedError,
  isUnsupportedBridgeRpcError,
  renderText,
  throwIfAborted,
  text,
  type LocalizedText,
  type Printer
} from '@printstream/shared'
import type { ApiPlugin } from '../../plugin/types.js'
import { annotateRequestAuditLog } from '../../lib/audit-logs.js'
import { requireRequestPermission } from '../../lib/authorization.js'
import { env } from '../../lib/env.js'
import { printerManager } from '../../lib/printer-manager.js'
import { assertWorkspaceOwnsPrinter, requireWorkspaceOwnedConnectedPrinter } from '../../lib/printer-access.js'
import { MAX_RPC_UPLOAD_BYTES, listPrinterDirectory, uploadFileToPrinter } from '../../lib/printer-ftp.js'
import {
  canStageFirmwareOnBridge,
  downloadFirmwareOnBridge,
  uploadFirmwareFromBridge
} from '../../lib/bambu-firmware-relay.js'
import { HttpError, badRequest, conflict, notFound } from '../../lib/http-error.js'
import { assertSafeOutboundUrl } from '../../lib/outbound-url-guard.js'
import { requireRouteParam } from '../../lib/request-helpers.js'
import { FirmwareSource, compareVersions, resolveApiKey, type FirmwareVersion } from './firmware-source.js'
import { evaluateOfflineUpdate, evaluatePrerequisite } from './firmware-constraints.js'
import { invalidRequest } from '../../lib/validation-error.js'

type UploadStatus = 'idle' | 'preparing' | 'downloading' | 'uploading' | 'complete' | 'cancelled' | 'error'
const DEFAULT_FIRMWARE_VERSION_REFRESH_TIMEOUT_MS = 1_500
let firmwareVersionRefreshTimeoutMs = DEFAULT_FIRMWARE_VERSION_REFRESH_TIMEOUT_MS

export function setFirmwareVersionRefreshTimeoutMsForTests(timeoutMs: number | null): void {
  firmwareVersionRefreshTimeoutMs = timeoutMs ?? DEFAULT_FIRMWARE_VERSION_REFRESH_TIMEOUT_MS
}

interface UploadState {
  status: UploadStatus
  progress: number
  /** English, for older clients; empty while idle. */
  message: string
  /** `message` as catalog text, so the web shows it in the reader's language; null while idle. */
  messageText: LocalizedText | null
  /** English failure reason. */
  error: string | null
  /** The failure reason as catalog text, when PrintStream worded it. */
  errorText: LocalizedText | null
  firmwareFilename: string | null
  firmwareVersion: string | null
}

/** An upload refusal PrintStream words itself (download status, a disconnected printer, a step-up). */
class FirmwareUploadError extends LocalizedError {}

/** Sets the upload's status line as catalog text and its English beside it. */
function setUploadMessage(state: UploadState, value: LocalizedText): void {
  state.message = renderText('en-US', value)
  state.messageText = value
}

/**
 * Records why an upload failed: the English every client reads, and the same reason as catalog
 * text when PrintStream worded it. A reason from elsewhere (a network or FTP error) stays English,
 * inserted as written into the translated "Firmware upload failed" line.
 */
function setUploadFailure(state: UploadState, error: unknown): void {
  const worded = error instanceof HttpError || error instanceof LocalizedError ? error.text : null
  const fallback = text('error.firmware-updates.unknown-error')
  const english = error instanceof Error ? error.message : renderText('en-US', fallback)
  state.error = english
  state.errorText = worded ?? (error instanceof Error ? null : fallback)
  setUploadMessage(state, text('firmware.upload.failed', { reason: state.errorText ?? english }))
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function isActiveUploadState(state: UploadState): boolean {
  return state.status === 'preparing' || state.status === 'downloading' || state.status === 'uploading'
}

function makeIdleState(): UploadState {
  return {
    status: 'idle',
    progress: 0,
    message: '',
    messageText: null,
    error: null,
    errorText: null,
    firmwareFilename: null,
    firmwareVersion: null
  }
}

const startUploadSchema = z
  .object({
    /** Specific version to install. Defaults to the latest published version. */
    version: z.string().trim().min(1).max(64).optional()
  })
  .strict()

export const firmwareUpdatesPlugin: ApiPlugin = {
  name: 'firmware-updates',
  version: '0.1.0',
  description: 'Check for Bambu Lab firmware updates and copy firmware to a printer\'s SD card.',
  async register(context) {
    const source = new FirmwareSource(context.logger)
    const cacheDir = path.resolve(env.PLUGINS_DIR, 'firmware-updates', 'cache')
    await mkdir(cacheDir, { recursive: true })

    /** Per-printer upload state. */
    const states = new Map<string, UploadState>()
    const uploadControllers = new Map<string, AbortController>()
    const stateFor = (printerId: string): UploadState => {
      let s = states.get(printerId)
      if (!s) {
        s = makeIdleState()
        states.set(printerId, s)
      }
      return s
    }
    const resetState = (printerId: string): UploadState => {
      const next = makeIdleState()
      states.set(printerId, next)
      return next
    }

    const broadcast = (printerId: string, state: UploadState): void => {
      // A null workspaceId fans out to every connected client across all workspaces, so skip
      // the broadcast rather than leak when the printer's workspace can't be resolved.
      const workspaceId = printerManager.getWorkspaceId(printerId)
      if (!workspaceId) return
      context.ws.broadcast({
        type: 'plugin.event',
        pluginName: 'firmware-updates',
        event: {
          kind: 'upload-progress',
          printerId,
          status: state.status,
          progress: state.progress,
          message: state.message,
          messageText: state.messageText,
          error: state.error,
          errorText: state.errorText,
          firmwareFilename: state.firmwareFilename,
          firmwareVersion: state.firmwareVersion
        }
      }, workspaceId)
    }

    const refreshFirmwareStatus = async (
      printerId: string
    ): Promise<ReturnType<typeof printerManager.getStatus>> => {
      const status = printerManager.getStatus(printerId)
      if (!status?.online || status.firmwareVersion) return status

      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined

      return await new Promise<ReturnType<typeof printerManager.getStatus>>((resolve) => {
        const finish = (timedOut: boolean): void => {
          if (done) return
          done = true
          if (timer) clearTimeout(timer)
          context.printerEvents.off('status', onStatus)
          if (timedOut) {
            context.logger.warn(`firmware version refresh timed out for printer ${printerId}`)
          }
          resolve(printerManager.getStatus(printerId))
        }

        const onStatus = (nextStatus: { printerId: string; online: boolean; firmwareVersion: string | null }) => {
          if (nextStatus.printerId !== printerId) return
          if (!nextStatus.online || nextStatus.firmwareVersion) finish(false)
        }

        context.printerEvents.on('status', onStatus)

        if (!printerManager.publishCommand(printerId, { info: { command: 'get_version' } })) {
          context.printerEvents.off('status', onStatus)
          context.logger.warn(`firmware version refresh request failed for printer ${printerId}`)
          resolve(printerManager.getStatus(printerId))
          return
        }

        timer = setTimeout(() => finish(true), firmwareVersionRefreshTimeoutMs)
      })
    }

    /**
     * `complete` is only trustworthy if the firmware is still present on
     * the printer SD card and the printer has not already installed it.
     * Manual SD cleanup or a successful flash would otherwise leave the
     * in-memory state stuck at "ready to flash" forever.
     */
    const reconcileUploadState = async (printerId: string): Promise<UploadState> => {
      const state = stateFor(printerId)
      if (state.status !== 'complete') return state

      const printer = printerManager.getPrinter(printerId)
      if (!printer) return state
      let status = printerManager.getStatus(printerId)
      if (status?.online && !status.firmwareVersion) {
        status = await refreshFirmwareStatus(printerId)
      }

      if (
        state.firmwareVersion
        && status?.firmwareVersion
        && compareVersions(status.firmwareVersion, state.firmwareVersion) >= 0
      ) {
        const next = resetState(printerId)
        broadcast(printerId, next)
        return next
      }

      if (!state.firmwareFilename || status?.sdCardPresent === false) {
        const next = resetState(printerId)
        broadcast(printerId, next)
        return next
      }

      try {
        const entries = await listPrinterDirectory(printer, '/')
        const firmwareStillPresent = entries.some(
          (entry) => entry.type === 'file' && entry.name === state.firmwareFilename
        )
        if (!firmwareStillPresent) {
          const next = resetState(printerId)
          broadcast(printerId, next)
          return next
        }
      } catch (error) {
        // Keep the current state when we cannot verify the SD card. Log it so
        // an unreachable printer is distinguishable from a deleted file.
        context.logger.warn(`Could not verify firmware file on ${printerId} SD card`, error)
      }

      return state
    }

    /**
     * Build the user-facing update report for one printer. Shape mirrors
     * what the web plugin renders so we don't have to map twice.
     */
    const buildReport = async (printerId: string): Promise<UpdateReport | null> => {
      const printer = printerManager.getPrinter(printerId)
      if (!printer) return null
      let status = printerManager.getStatus(printerId)
      if (status?.online && !status.firmwareVersion) {
        status = await refreshFirmwareStatus(printerId)
      }
      const currentVersion = status?.firmwareVersion ?? null
      const apiKey = resolveApiKey(printer.model)
      const versions = await source.listVersions(printer.model, { bridgeId: printerManager.getBridgeId(printerId) })
      const latestPublished = versions[0] ?? null
      const latest = versions.find((version) => Boolean(version.downloadUrl)) ?? null
      const updateAvailable = Boolean(
        latest && currentVersion && compareVersions(latest.version, currentVersion) > 0
      )
      return {
        printerId,
        printerName: printer.name,
        model: printer.model,
        online: status?.online ?? false,
        currentVersion,
        sdCardPresent: status?.sdCardPresent ?? null,
        latestPublishedVersion: latestPublished?.version ?? null,
        latestVersion: latest?.version ?? null,
        updateAvailable,
        downloadUrl: latest?.downloadUrl || null,
        releaseNotes: latest?.releaseNotes ?? null,
        // Whether the printer can flash an SD-staged package at all. When the
        // installed firmware is below the model's offline floor, the printer has
        // no "Update Offline" option yet and must be updated online once first.
        offlineUpdate: evaluateOfflineUpdate(apiKey, currentVersion),
        // Per-module versions (each AMS unit, controllers) minus `ota`, which is
        // already reported as `currentVersion`. Bambu publishes no separate
        // "latest" for these, so they are display-only, they let the user see
        // whether an AMS unit lags the main firmware.
        modules: (status?.firmwareModules ?? [])
          .filter((module) => module.name !== 'ota')
          .map((module) => ({
            name: module.name,
            version: module.version,
            hardwareVersion: module.hardwareVersion,
            isAms: isAmsModuleName(module.name)
          })),
        availableVersions: versions.map((v) => ({
          version: v.version,
          fileAvailable: Boolean(v.downloadUrl),
          releaseNotes: v.releaseNotes,
          releaseTime: v.releaseTime,
          // The intermediate "stepping-stone" build (if any) this printer must
          // install before it can flash this version directly. Null when the jump
          // is allowed or the installed version is still unknown.
          prerequisite: evaluatePrerequisite(apiKey, currentVersion, v.version)
        }))
      }
    }

    /**
     * Resolve the firmware version to install for an upload request.
     * Defaults to the latest published version with a download URL.
     * Throws when nothing installable is available.
     */
    const resolveTarget = async (
      printer: { id: string; model: string },
      requestedVersion: string | undefined,
      signal?: AbortSignal
    ): Promise<FirmwareVersion> => {
      const lookup = { bridgeId: printerManager.getBridgeId(printer.id) }
      if (requestedVersion) {
        const found = await source.findVersion(printer.model, requestedVersion, lookup)
        // The shared lookup ignores cancellation, so honour it once it returns.
        throwIfAborted(signal)
        if (!found) throw badRequest(text('error.firmware-updates.version-not-published', { version: requestedVersion }))
        if (!found.downloadUrl) throw badRequest(text('error.firmware-updates.announced-no-download', { version: requestedVersion }))
        return found
      }
      const versions = await source.listVersions(printer.model, lookup)
      throwIfAborted(signal)
      const installable = versions.find((v) => Boolean(v.downloadUrl))
      if (!installable) throw badRequest(text('error.firmware-updates.no-installable-firmware-available'))
      return installable
    }

    /**
     * Returns a progress callback that moves `state` through whole percentages
     * (capped at 99 until the step finishes), broadcasting each new value with
     * the message `describe` builds. Reports without a known total are ignored.
     */
    const percentReporter = (
      printerId: string,
      state: UploadState,
      describe: (percent: number) => LocalizedText
    ): ((bytes: number, totalBytes: number | null) => void) => {
      let lastPercent = -1
      return (bytes, totalBytes) => {
        if (!totalBytes || totalBytes <= 0) return
        const percent = Math.min(99, Math.round((bytes / totalBytes) * 100))
        if (percent <= lastPercent) return
        lastPercent = percent
        state.progress = percent
        setUploadMessage(state, describe(percent))
        broadcast(printerId, state)
      }
    }

    /** Moves `state` into the download step and broadcasts it. */
    const beginDownloadStep = (printerId: string, state: UploadState): void => {
      state.status = 'downloading'
      state.progress = 0
      setUploadMessage(state, text('firmware.upload.downloading'))
      broadcast(printerId, state)
    }

    /** Moves `state` into the printer-copy step and broadcasts it. */
    const beginUploadStep = (printerId: string, state: UploadState): void => {
      state.status = 'uploading'
      state.progress = 0
      setUploadMessage(state, state.firmwareFilename
        ? text('firmware.upload.uploading', { file: state.firmwareFilename })
        : text('firmware.upload.uploading-unnamed'))
      broadcast(printerId, state)
    }

    const uploadPercentMessage = (state: UploadState) => (percent: number): LocalizedText => (
      state.firmwareFilename
        ? text('firmware.upload.uploading-percent', { file: state.firmwareFilename, percent })
        : text('firmware.upload.uploading-unnamed-percent', { percent })
    )

    const downloadPercentMessage = (percent: number): LocalizedText => (
      text('firmware.upload.downloading-percent', { percent })
    )

    /**
     * Stages the package through the printer's bridge: the bridge downloads it from
     * Bambu's CDN and copies it to the printer, so it never passes through this
     * server. Returns false, having done nothing, when the bridge is too old for
     * the firmware methods.
     *
     * Two printers of one model share the bridge's cached package, so another
     * printer's finished copy can remove it between this download and this copy;
     * that case downloads once more instead of failing.
     */
    const stageThroughBridge = async (
      printerId: string,
      printer: Printer,
      bridgeId: string,
      downloadUrl: URL,
      state: UploadState,
      signal: AbortSignal
    ): Promise<boolean> => {
      for (let attempt = 0; ; attempt += 1) {
        beginDownloadStep(printerId, state)
        let fileName: string
        try {
          const downloaded = await downloadFirmwareOnBridge(
            bridgeId,
            downloadUrl.toString(),
            percentReporter(printerId, state, downloadPercentMessage),
            signal
          )
          fileName = downloaded.fileName
        } catch (error) {
          if (isUnsupportedBridgeRpcError(error)) return false
          throw error
        }
        throwIfAborted(signal)

        state.firmwareFilename = fileName
        beginUploadStep(printerId, state)
        try {
          await uploadFirmwareFromBridge(
            bridgeId,
            printer,
            fileName,
            `/${fileName}`,
            percentReporter(printerId, state, uploadPercentMessage(state)),
            signal
          )
          return true
        } catch (error) {
          if (attempt === 0 && isFirmwarePackageNotCachedError(error)) continue
          throw error
        }
      }
    }

    /**
     * Older-bridge fallback: downloads the package to this server and relays it to
     * the printer over the bridge RPC. Only packages within the RPC upload limit can
     * be relayed, so a larger one is refused from its size header, before any of it
     * is downloaded.
     */
    const stageThroughServer = async (
      printerId: string,
      printer: Printer,
      downloadUrl: URL,
      state: UploadState,
      signal: AbortSignal
    ): Promise<void> => {
      beginDownloadStep(printerId, state)
      const localPath = await downloadFirmwareOnServer(printerId, downloadUrl, state, signal)
      throwIfAborted(signal)

      beginUploadStep(printerId, state)
      const totalBytes = (await stat(localPath)).size
      const reportUpload = percentReporter(printerId, state, uploadPercentMessage(state))
      await uploadFileToPrinter(
        printer,
        localPath,
        path.basename(localPath),
        (bytesSent) => reportUpload(bytesSent, totalBytes),
        { signal }
      )
    }

    /**
     * Streams the firmware package from Bambu's CDN into this server's cache dir,
     * keyed by the file's basename so a repeat install of the same version skips
     * the download. Returns the cached file path.
     */
    const downloadFirmwareOnServer = async (
      printerId: string,
      downloadUrl: URL,
      state: UploadState,
      signal: AbortSignal
    ): Promise<string> => {
      throwIfAborted(signal)
      const filename = path.basename(downloadUrl.pathname) || 'firmware.bin'
      const cachePath = path.join(cacheDir, filename)
      try {
        const cached = await stat(cachePath)
        throwIfAborted(signal)
        if (cached.size > MAX_RPC_UPLOAD_BYTES) {
          // Cached by an older release, before packages went through the bridge: it can never
          // be relayed, so free the space rather than keep refusing it.
          await unlink(cachePath).catch(() => undefined)
          throw new FirmwareUploadError(text('error.firmware-updates.large-firmware-needs-bridge-update'))
        }
        state.firmwareFilename = filename
        return cachePath
      } catch (error) {
        if (error instanceof FirmwareUploadError) throw error
        if ((error as Error).name === 'AbortError') throw error
        // not cached, fall through to download
      }

      const tempPath = path.join(cacheDir, `.downloading_${filename}`)
      await unlink(tempPath).catch(() => undefined)
      try {
        const response = await fetchWithinAllowedHosts(downloadUrl, BAMBU_FIRMWARE_FILE_HOSTS, {
          signal,
          headers: { 'User-Agent': BAMBU_FIRMWARE_USER_AGENT }
        })
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => undefined)
          throw new FirmwareUploadError(text('error.firmware-updates.download-failed', { status: response.status }))
        }

        // Refuse a package the RPC cannot relay before downloading any of it.
        const total = Number(response.headers.get('content-length') ?? 0)
        if (total > MAX_RPC_UPLOAD_BYTES) {
          await response.body.cancel().catch(() => undefined)
          throw new FirmwareUploadError(text('error.firmware-updates.large-firmware-needs-bridge-update'))
        }

        const reportDownload = percentReporter(printerId, state, downloadPercentMessage)
        let received = 0
        const bodyStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
        bodyStream.on('data', (chunk: Buffer) => {
          received += chunk.length
          reportDownload(received, total)
        })
        await pipeline(bodyStream, createWriteStream(tempPath), { signal })
        // A package sent without a size header is only measurable once downloaded.
        if (received > MAX_RPC_UPLOAD_BYTES) {
          throw new FirmwareUploadError(text('error.firmware-updates.large-firmware-needs-bridge-update'))
        }
        await rename(tempPath, cachePath)
        state.firmwareFilename = filename
        return cachePath
      } catch (error) {
        await unlink(tempPath).catch(() => undefined)
        throw error
      }
    }

    /** Background driver for an upload. Updates `state` and broadcasts. */
    const runUpload = async (
      printerId: string,
      requestedVersion: string | undefined,
      controller: AbortController
    ): Promise<void> => {
      const state = stateFor(printerId)
      try {
        const printer = printerManager.getPrinter(printerId)
        if (!printer) throw new FirmwareUploadError(text('error.firmware-updates.printer-not-connected'))
        throwIfAborted(controller.signal)

        state.status = 'preparing'
        state.progress = 0
        state.error = null
        state.errorText = null
        setUploadMessage(state, text('firmware.upload.resolving'))
        broadcast(printerId, state)

        const target = await resolveTarget(printer, requestedVersion, controller.signal)
        state.firmwareVersion = target.version

        // Some target versions need an intermediate "stepping-stone" build first;
        // staging the target would leave a file the printer refuses to flash directly.
        const currentVersion = printerManager.getStatus(printerId)?.firmwareVersion ?? null
        const hop = evaluatePrerequisite(resolveApiKey(printer.model), currentVersion, target.version)
        if (hop) {
          const step = { target: target.version, required: hop.requiredVersion, label: hop.labelText }
          throw new FirmwareUploadError(currentVersion
            ? text('error.firmware-updates.needs-intermediate', { ...step, current: currentVersion })
            : text('error.firmware-updates.needs-intermediate-unknown-current', step))
        }
        throwIfAborted(controller.signal)

        // The URL is scraped from Bambu's page: pin it to Bambu's CDN over https
        // before anything (this server or the bridge) fetches it.
        const downloadUrl = assertSafeOutboundUrl(target.downloadUrl, { allowedHosts: BAMBU_FIRMWARE_FILE_HOSTS })
        const bridgeId = printerManager.getBridgeId(printerId)
        if (!canStageFirmwareOnBridge(bridgeId)) {
          throw new FirmwareUploadError(text('error.firmware-updates.printer-not-connected'))
        }

        const stagedOnBridge = await stageThroughBridge(printerId, printer, bridgeId, downloadUrl, state, controller.signal)
        if (!stagedOnBridge) {
          context.logger.info(`firmware staging for printer ${printerId} fell back to the server (the bridge is too old to download firmware)`)
          await stageThroughServer(printerId, printer, downloadUrl, state, controller.signal)
        }

        state.status = 'complete'
        state.progress = 100
        setUploadMessage(state, text('firmware.upload.complete', { version: target.version }))
        broadcast(printerId, state)
      } catch (error) {
        if (isAbortError(error)) {
          state.status = 'cancelled'
          state.error = null
          state.errorText = null
          setUploadMessage(state, text('firmware.upload.cancelled'))
          broadcast(printerId, state)
          return
        }
        context.logger.warn(`firmware upload failed for printer ${printerId}`, error)
        state.status = 'error'
        setUploadFailure(state, error)
        broadcast(printerId, state)
      } finally {
        if (uploadControllers.get(printerId) === controller) {
          uploadControllers.delete(printerId)
        }
      }
    }

    // --- HTTP routes --------------------------------------------------

    context.router.get('/updates', requireRequestPermission(PRINTERS_VIEW_PERMISSION), async (_request, response) => {
      const printers = await context.prisma.printer.findMany({ orderBy: { position: 'asc' }, select: { id: true } })
      const reports: UpdateReport[] = []
      for (const row of printers) {
        const report = await buildReport(row.id)
        if (report) reports.push(report)
      }
      response.json({
        updates: reports,
        updatesAvailable: reports.filter((r) => r.updateAvailable).length
      })
    })

    context.router.get('/updates/:printerId', requireRequestPermission(PRINTERS_VIEW_PERMISSION), async (request, response) => {
      const printerId = requireRouteParam(request.params.printerId, 'printerId')
      await assertWorkspaceOwnsPrinter(printerId)
      const report = await buildReport(printerId)
      if (!report) throw notFound(text('error.firmware-updates.printer-not-found'))
      response.json(report)
    })

    context.router.post('/updates/:printerId/upload', requireRequestPermission(PRINTERS_MANAGE_PERMISSION), async (request, response) => {
      const printerId = requireRouteParam(request.params.printerId, 'printerId')
      // Firmware upload is a safety-relevant SD write: gate on workspace ownership, not
      // just the bare printer id from the manager.
      const printer = await requireWorkspaceOwnedConnectedPrinter(printerId)

      const status = printerManager.getStatus(printerId)
      if (status?.sdCardPresent === false) {
        throw badRequest(text('error.firmware-updates.no-sd-card-detected'))
      }

      // Below the model's offline floor the printer has no "Update Offline" option,
      // so a staged package can never be flashed: reject rather than upload a dead
      // file. (The UI also blocks this; this is the boundary backstop.)
      const offlineUpdate = evaluateOfflineUpdate(resolveApiKey(printer.model), status?.firmwareVersion ?? null)
      if (offlineUpdate.belowMinimum && offlineUpdate.minimumVersion) {
        throw badRequest(text('error.firmware-updates.offline-below-minimum', {
          minimum: offlineUpdate.minimumVersion,
          current: status?.firmwareVersion ?? ''
        }))
      }

      const parsed = startUploadSchema.safeParse(request.body ?? {})
      if (!parsed.success) throw invalidRequest(parsed.error)

      const state = stateFor(printerId)
      if (isActiveUploadState(state)) {
        throw conflict(text('error.firmware-updates.firmware-upload-already-progress'))
      }

      // Reset and kick off background work
      resetState(printerId)
      const controller = new AbortController()
      uploadControllers.set(printerId, controller)
      void runUpload(printerId, parsed.data.version, controller)

      // Firmware pushes are safety-relevant, so audit the request. The exact
      // version may resolve to "latest" in the background; record what was asked.
      annotateRequestAuditLog(request, {
        action: 'start-firmware-upload',
        resource: 'printer firmware',
        summary: `Started a firmware upload to ${printer.name}${parsed.data.version ? ` (version ${parsed.data.version})` : ' (latest version)'}.`,
        metadata: {
          printerId,
          printerName: printer.name,
          version: parsed.data.version ?? null
        }
      })

      response.status(202).json({ started: true })
    })

    context.router.post('/updates/:printerId/upload/cancel', requireRequestPermission(PRINTERS_MANAGE_PERMISSION), async (request, response) => {
      const printerId = requireRouteParam(request.params.printerId, 'printerId')
      await assertWorkspaceOwnsPrinter(printerId)
      const printerName = printerManager.getPrinter(printerId)?.name ?? printerId
      const state = stateFor(printerId)
      if (!isActiveUploadState(state)) {
        response.json(state)
        return
      }

      setUploadMessage(state, text('firmware.dialog.cancelling'))
      broadcast(printerId, state)
      uploadControllers.get(printerId)?.abort()

      annotateRequestAuditLog(request, {
        action: 'cancel-firmware-upload',
        resource: 'printer firmware',
        summary: `Cancelled the firmware upload to ${printerName}.`,
        metadata: {
          printerId,
          printerName
        }
      })

      response.status(202).json({ cancelled: true })
    })

    context.router.get('/updates/:printerId/upload/status', requireRequestPermission(PRINTERS_VIEW_PERMISSION), async (request, response) => {
      const printerId = requireRouteParam(request.params.printerId, 'printerId')
      await assertWorkspaceOwnsPrinter(printerId)
      response.json(await reconcileUploadState(printerId))
    })
  }
}

interface UpdateReport {
  printerId: string
  printerName: string
  model: string
  /** Whether the printer is currently reachable: firmware can only be uploaded when online. */
  online: boolean
  currentVersion: string | null
  sdCardPresent: boolean | null
  /** Newest release Bambu has announced, even when its package is not downloadable yet. */
  latestPublishedVersion: string | null
  /** Newest release Bambu currently provides as a downloadable offline package. */
  latestVersion: string | null
  updateAvailable: boolean
  downloadUrl: string | null
  releaseNotes: string | null
  /**
   * Whether offline (SD-card) updates are usable on this printer right now. Below
   * the model's floor the printer cannot flash a staged package, it must be
   * updated online once first, so the UI warns instead of staging a dead file.
   */
  offlineUpdate: {
    minimumVersion: string | null
    belowMinimum: boolean
  }
  /**
   * Installed firmware versions for the printer's sub-modules (each AMS unit,
   * controllers), excluding the main board (`ota`, already in `currentVersion`).
   * Display-only: Bambu ships these inside the main OTA package and publishes
   * no separate "latest" to compare against.
   */
  modules: Array<{
    name: string
    version: string
    hardwareVersion: string | null
    /** True for AMS units (`ams/0`, `ams/1`, ...) so the UI can group them. */
    isAms: boolean
  }>
  availableVersions: Array<{
    version: string
    fileAvailable: boolean
    releaseNotes: string | null
    releaseTime: string | null
    /**
     * Intermediate "stepping-stone" build this printer must install before it can
     * flash this version directly, or null when the jump is allowed.
     */
    prerequisite: { requiredVersion: string; label: string; labelText: LocalizedText } | null
  }>
}

/** AMS module names look like `ams/0`, `ams/1`, ... (and bare `ams`). */
function isAmsModuleName(name: string): boolean {
  return name === 'ams' || name.startsWith('ams/')
}

import { isLocalizedText, wsEventSchema, type LocalizedText } from '@printstream/shared'
import { readStoredValue, writeStoredValue } from '../../lib/browserStorageKeys'
import { firmwareUpdatesCacheKeys } from './storageKeys'
import { tr } from '../../localization/i18n'

/**
 * Intermediate "stepping-stone" firmware a printer must install before it can flash
 * a given target version directly (e.g. Bambu's P1 "Bridge Firmware").
 */
export interface FirmwarePrerequisite {
  requiredVersion: string
  /** Bambu's English name for the intermediate build, e.g. "Bridge Firmware". */
  label: string
  /** The same name as catalog text; absent from an older server. */
  labelText?: LocalizedText | null
}

export interface AvailableVersion {
  version: string
  fileAvailable: boolean
  releaseNotes: string | null
  releaseTime: string | null
  /** The hop required before this version can be flashed, or null when the jump is allowed. */
  prerequisite: FirmwarePrerequisite | null
}

/**
 * Whether offline (SD-card) updates are usable on a printer right now. Below the
 * model's floor the printer has no on-screen "Update Offline" option, so a staged
 * package can never be flashed, it must be updated online once first.
 */
export interface OfflineUpdateInfo {
  minimumVersion: string | null
  belowMinimum: boolean
}

export interface FirmwareModule {
  name: string
  version: string
  hardwareVersion: string | null
  isAms: boolean
}

export interface UpdateReport {
  printerId: string
  printerName: string
  model: string
  /** Whether the printer is currently reachable: firmware can only be uploaded when online. */
  online: boolean
  currentVersion: string | null
  sdCardPresent: boolean | null
  /** Newest release Bambu has announced, even when no package is available yet. */
  latestPublishedVersion: string | null
  /** Newest release that can actually be uploaded to the printer. */
  latestVersion: string | null
  updateAvailable: boolean
  downloadUrl: string | null
  releaseNotes: string | null
  /** Whether offline (SD-card) updates are usable on this printer's installed firmware. */
  offlineUpdate: OfflineUpdateInfo
  /** Installed firmware for the printer's sub-modules (AMS units, controllers). Display-only. */
  modules: FirmwareModule[]
  availableVersions: AvailableVersion[]
}

export interface UpdatesResponse {
  updates: UpdateReport[]
  updatesAvailable: number
}

export type UploadStatus = 'idle' | 'preparing' | 'downloading' | 'uploading' | 'complete' | 'cancelled' | 'error'

export interface UploadProgress {
  printerId: string
  status: UploadStatus
  progress: number
  message: string
  /** `message` as catalog text; absent from older servers. */
  messageText?: LocalizedText | null
  error: string | null
  /** `error` as catalog text, when the server worded it. */
  errorText?: LocalizedText | null
  firmwareFilename: string | null
  firmwareVersion: string | null
}

export interface FirmwareStatusSnapshot {
  printerId: string
  online: boolean
  firmwareVersion: string | null
  sdCardPresent: boolean | null
}

export function isActiveUploadStatus(status: UploadStatus | undefined): boolean {
  return status === 'preparing' || status === 'downloading' || status === 'uploading'
}

export function shouldPollUploadProgress(progress: UploadProgress | undefined): boolean {
  return isActiveUploadStatus(progress?.status)
}

export function readStoredUpdates(scopeKey: string): UpdatesResponse | undefined {
  try {
    const raw = readStoredValue(firmwareUpdatesCacheKeys.at(scopeKey))
    if (!raw) return undefined
    return JSON.parse(raw) as UpdatesResponse
  } catch {
    return undefined
  }
}

export function writeStoredUpdates(scopeKey: string, data: UpdatesResponse): void {
  // Best-effort: after a storage failure the live query result still works.
  writeStoredValue(firmwareUpdatesCacheKeys.at(scopeKey), JSON.stringify(data))
}

export function parseUploadProgressEvent(raw: unknown): UploadProgress | null {
  const parsed = wsEventSchema.safeParse(raw)
  if (!parsed.success) return null

  const event = parsed.data
  if (event.type !== 'plugin.event' || event.pluginName !== 'firmware-updates') return null

  const inner = event.event as Partial<UploadProgress> & { kind?: string }
  if (inner.kind !== 'upload-progress' || typeof inner.printerId !== 'string') return null

  return {
    printerId: inner.printerId,
    status: (inner.status as UploadStatus) ?? 'idle',
    progress: typeof inner.progress === 'number' ? inner.progress : 0,
    message: typeof inner.message === 'string' ? inner.message : '',
    messageText: isLocalizedText(inner.messageText) ? inner.messageText : null,
    error: typeof inner.error === 'string' ? inner.error : null,
    errorText: isLocalizedText(inner.errorText) ? inner.errorText : null,
    firmwareFilename: typeof inner.firmwareFilename === 'string' ? inner.firmwareFilename : null,
    firmwareVersion: typeof inner.firmwareVersion === 'string' ? inner.firmwareVersion : null
  }
}

export function parseFirmwareStatusEvent(raw: unknown): FirmwareStatusSnapshot | null {
  const parsed = wsEventSchema.safeParse(raw)
  if (!parsed.success || parsed.data.type !== 'printer.status') return null

  return {
    printerId: parsed.data.status.printerId,
    online: parsed.data.status.online,
    firmwareVersion: parsed.data.status.firmwareVersion,
    sdCardPresent: parsed.data.status.sdCardPresent
  }
}

export function shouldInvalidateFirmwareUpdates(
  previous: FirmwareStatusSnapshot | undefined,
  next: FirmwareStatusSnapshot
): boolean {
  if (!previous) return true
  return previous.printerId !== next.printerId
    || previous.online !== next.online
    || previous.firmwareVersion !== next.firmwareVersion
    || previous.sdCardPresent !== next.sdCardPresent
}

export function getInstallableVersions(update: UpdateReport | undefined): AvailableVersion[] {
  return update?.availableVersions.filter((version) => version.fileAvailable) ?? []
}

export type FirmwareVersionsLoadState = 'ready' | 'loading' | 'unavailable'

/**
 * What the dialog should render in place of the version picker.
 *
 * The installed/latest versions and the downloadable version list arrive in the
 * same report, but a stale-cache `initialData` render can show installed/latest
 * while a slow remote refetch (Bambu's wiki + download pages) is still repopulating
 * the list, leaving the dropdown, changelog, and upload button blank with no hint
 * that anything is happening. This collapses that into one state:
 *
 * - `ready`, at least one installable version is known; show the picker.
 * - `loading`: none known yet and a fetch is in flight; show a spinner.
 * - `unavailable`: the fetch has settled and still found nothing installable.
 */
export function getFirmwareVersionsLoadState(
  installableVersions: AvailableVersion[],
  isFetching: boolean
): FirmwareVersionsLoadState {
  if (installableVersions.length > 0) return 'ready'
  return isFetching ? 'loading' : 'unavailable'
}

/**
 * Module firmware to show in the dialog, AMS units first (the common reason a
 * user opens this), each group keeping the printer's reported order.
 */
export function getModuleFirmware(update: UpdateReport | undefined): FirmwareModule[] {
  const modules = update?.modules ?? []
  return [...modules].sort((a, b) => Number(b.isAms) - Number(a.isAms))
}

/**
 * Human-facing label for a module row. AMS units are renumbered to a 1-based
 * "AMS N" to match the printer's on-screen labelling; other modules show their
 * raw reported name.
 */
export function formatModuleLabel(module: FirmwareModule): string {
  if (!module.isAms) return module.name
  const match = /^ams\/(\d+)$/.exec(module.name)
  if (match) return `AMS ${Number(match[1]) + 1}`
  return 'AMS'
}

export function getDefaultSelectedVersion(
  update: UpdateReport | undefined,
  installableVersions = getInstallableVersions(update)
): string | null {
  if (!update) return installableVersions[0]?.version ?? null
  if (update.latestVersion && installableVersions.some((version) => version.version === update.latestVersion)) {
    return update.latestVersion
  }
  return installableVersions[0]?.version ?? null
}

export function isInstallableVersionSelected(
  installableVersions: AvailableVersion[],
  selectedVersion: string | null
): boolean {
  return Boolean(selectedVersion && installableVersions.some((version) => version.version === selectedVersion))
}

export function isDowngradeSelection(update: UpdateReport | undefined, selectedVersion: string | null): boolean {
  return Boolean(selectedVersion && update?.currentVersion && selectedVersion !== update.latestVersion)
}

/**
 * A newer release can appear on Bambu's wiki before its offline package reaches
 * the download page. Keep that announcement distinct from the actionable latest
 * version so the picker and update badge never promise a package that does not exist.
 */
export function getPendingPublishedVersion(update: UpdateReport | undefined): string | null {
  if (!update?.latestPublishedVersion) return null
  return update.latestPublishedVersion === update.latestVersion
    ? null
    : update.latestPublishedVersion
}

/**
 * True when offline (SD-card) updates are blocked outright because the installed
 * firmware is below the model's offline floor. The printer must be updated online
 * once before PrintStream can stage a flashable package.
 */
export function isOfflineUpdateBlocked(update: UpdateReport | undefined): boolean {
  return update?.offlineUpdate.belowMinimum ?? false
}

/**
 * The stepping-stone hop required before the selected version can be flashed, or
 * null when the jump is allowed. Drives the "install X first" guidance.
 */
export function getSelectedPrerequisite(
  update: UpdateReport | undefined,
  selectedVersion: string | null
): FirmwarePrerequisite | null {
  if (!update || !selectedVersion) return null
  return update.availableVersions.find((version) => version.version === selectedVersion)?.prerequisite ?? null
}

export function getSelectedReleaseNotes(update: UpdateReport | undefined, selectedVersion: string | null): string | null {
  if (!selectedVersion || !update) return null
  return update.availableVersions.find((version) => version.version === selectedVersion)?.releaseNotes ?? null
}

export function isUploadedVersionLatest(
  update: UpdateReport | undefined,
  progress: UploadProgress | undefined
): boolean {
  return Boolean(
    progress?.firmwareVersion
    && update?.latestVersion
    && progress.firmwareVersion === update.latestVersion
  )
}

export function firmwareStillPendingInstall(
  update: UpdateReport | undefined,
  progress: UploadProgress | undefined
): boolean {
  return Boolean(
    update
    && progress?.status === 'complete'
    && progress.firmwareVersion
    && progress.firmwareVersion !== update.currentVersion
  )
}

export function shouldShowFirmwareUpdateChip(
  update: UpdateReport | undefined,
  _progress: UploadProgress | undefined
): boolean {
  return Boolean(update?.updateAvailable)
}

export function formatVersionTag(version: string | null | undefined): string {
  return version ? ` ${version}` : ''
}

export function formatFirmwareChipLabel(
  update: UpdateReport | undefined,
  progress: UploadProgress | undefined
): string {
  if (!progress || progress.status === 'idle') return update?.updateAvailable ? tr('firmware.chip.update') : tr('firmware.chip.firmware')
  if (progress.status === 'complete') {
    return progress.firmwareVersion
      ? tr('firmware.chip.flash-version', { version: progress.firmwareVersion })
      : tr('firmware.chip.flash')
  }
  if (progress.status === 'cancelled') return tr('firmware.chip.cancelled')
  if (progress.status === 'error') return tr('firmware.chip.upload-failed')
  if (progress.status === 'uploading') return progress.progress > 0 ? tr('firmware.chip.uploading-percent', { percent: progress.progress }) : tr('firmware.chip.uploading')
  if (progress.status === 'downloading') return progress.progress > 0 ? tr('firmware.chip.downloading-percent', { percent: progress.progress }) : tr('firmware.chip.downloading')
  return tr('firmware.chip.preparing')
}

export function firmwareChipColor(
  update: UpdateReport | undefined,
  progress: UploadProgress | undefined
): 'neutral' | 'warning' | 'primary' | 'success' | 'danger' {
  if (!progress || progress.status === 'idle') return update?.updateAvailable ? 'warning' : 'neutral'
  if (progress.status === 'complete') return 'success'
  if (progress.status === 'error') return 'danger'
  if (progress.status === 'cancelled') return 'warning'
  return 'primary'
}

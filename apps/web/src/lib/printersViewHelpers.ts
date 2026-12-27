/**
 * Pure, module-level helpers extracted from `pages/PrintersView.tsx`.
 *
 * Owns the printers-dashboard data transforms that carry no React state:
 * the saved-view input shaping and sort encode/decode, the printer/state
 * filter + sort comparators, AMS/filament label derivations, HMS error-code
 * formatting, dispatch/print-option status labels, and the assorted value
 * formatters the printer cards and dialogs render. (AMS drying presets and
 * safety checks live in `amsDrying.ts`.)
 *
 * Invariant: nothing here may touch React (no hooks, JSX, or component
 * state/props). These are deterministic helpers and constant tables so the
 * view and its sub-components can import them without pulling in render
 * concerns; keep new pure helpers here rather than re-growing the view.
 */
import { type Dispatch, type SetStateAction } from 'react'
import { currentDisplayLocale, tr, trText } from '../localization/i18n'
import {
  externalSpoolLabelText,
  classifyLibraryFileKind,
  defaultPrinterCardContentSettings,
  defaultPrinterViewGroup,
  defaultPrinterViewSort,
  fallbackPlateNumber,
  formatBytes,
  formatNozzleDiameterLabel,
  isPlateTypeRejectedByPrinter,
  isPrinterErrorState,
  normalizeNozzleDiameter,
  normalizePlateType,
  printerCardContentSettingsSchema,
  printerViewModelFilterSchema,
  resolvePrinterNozzleDiameters,
  wasPrintCancelled,
  type AmsSlot,
  type AmsUnit,
  type ExternalSpool,
  type LibraryFile,
  type PrintDispatchJob,
  type PrintJob,
  type Printer,
  type PrinterCardContentSettings,
  type PrinterCommand,
  type PrinterControllableLightNode,
  type PrinterFanId,
  type PrinterLightMode,
  type PrinterModel,
  type PrinterPrintOptionKey,
  type PrinterPrintOptionSensitivity,
  type PrinterStatus,
  type PrinterView,
  type PrinterViewInput,
  type PrinterViewGroup,
  type PrinterViewSort,
  type PrinterViewStateFilter
} from '@printstream/shared'
import { formatElapsedMinutes, formatEtaFromNow } from './time'
import { hasBambuRfidTag, isRawTrayCode, resolveCompactFilamentTypeLabel } from './filamentColor'
import { BAMBU_FILAMENT_PRESETS, filamentTypeDefaults } from '../data/filamentSetupCatalog'
import { BAMBU_FILAMENT_PRESET_NAMES } from '../data/bambuFilamentPresets'
import { type DirectoryViewMode } from '../components/DirectoryControls'
import { type LibrarySort, type LibraryViewMode } from '../components/LibraryBrowser'
import { type ChunkedLibraryUploadPhase } from './chunkedLibraryUpload'

export const HISTORY_RESULTS: PrintJob['result'][] = ['success', 'failed', 'cancelled', 'unknown']

/** The history Result filter's label for each stored result; the stored value stays the filter's id. */
const HISTORY_RESULT_LABELS: Record<PrintJob['result'], () => string> = {
  success: () => tr('printer.history.result.success'),
  failed: () => tr('printer.history.result.failed'),
  cancelled: () => tr('printer.history.result.cancelled'),
  unknown: () => tr('printer.history.result.unknown')
}

/** Shown label for one stored print result in the history Result filter. */
export function historyResultLabel(result: PrintJob['result']): string {
  return HISTORY_RESULT_LABELS[result]()
}

export const CARDS_PER_ROW_OPTIONS = [1, 2, 3, 4, 5, 6] as const

export const PRINTER_STATE_FILTER_OPTIONS = ['all', 'idle', 'printing', 'paused', 'error', 'offline'] as const

export const NOZZLE_DIAMETER_OPTIONS = ['0.2', '0.4', '0.6', '0.8', '1.0']

export const COMMON_PLATE_TYPES = ['Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Smooth PEI Plate', 'Supertack Plate', 'Textured PEI Plate']

/**
 * The plates the printer form offers as "installed" for a printer model: the common ones minus
 * those the model does not take (an H3C has no Cool Plate). A plate the printer is ALREADY set to
 * stays in the list whatever it is, so opening the form never shows a blank or quietly drops it.
 */
export function installedPlateTypeChoices(printerModel: string, currentPlateType: string | null): string[] {
  const offered = COMMON_PLATE_TYPES.filter((plateType) => !isPlateTypeRejectedByPrinter(plateType, printerModel))
  return currentPlateType && !offered.includes(currentPlateType) ? [currentPlateType, ...offered] : offered
}

/** The overview's name in the current language. */
export function overviewViewLabel(): string {
  return tr('printer.view.overview')
}

export const DEFAULT_PRINTER_CARD_CONTENT_SETTINGS: PrinterCardContentSettings = defaultPrinterCardContentSettings

/** The saved-view sort orders, labelled in the current language. */
export function printerViewSortOptions(): Array<{ value: PrinterViewSort; label: string }> {
  return [
    { value: { key: 'manual', direction: 'asc' }, label: tr('printer.sort.manual-order') },
    { value: defaultPrinterViewSort, label: tr('printer.sort.name-asc') },
    { value: { key: 'name', direction: 'desc' }, label: tr('printer.sort.name-desc') },
    { value: { key: 'model', direction: 'asc' }, label: tr('printer.sort.model-asc') },
    { value: { key: 'model', direction: 'desc' }, label: tr('printer.sort.model-desc') },
    { value: { key: 'state', direction: 'asc' }, label: tr('printer.sort.state') },
    { value: { key: 'state', direction: 'desc' }, label: tr('printer.sort.state-reverse') }
  ]
}

export const AI_MONITORING_SENSITIVITY_OPTIONS: PrinterPrintOptionSensitivity[] = ['never_halt', 'low', 'medium', 'high']

export const DETECTION_SENSITIVITY_OPTIONS: PrinterPrintOptionSensitivity[] = ['low', 'medium', 'high']

export type PrinterStateFilter = PrinterViewStateFilter

export type PrinterControlCommand = Extract<
  PrinterCommand,
  {
    type:
      | 'light'
      | 'setAirductMode'
      | 'setNozzleTemperature'
      | 'setBedTemperature'
      | 'setChamberTemperature'
      | 'setFanSpeed'
      | 'setPrintSpeed'
      | 'moveAxis'
      | 'homeAxes'
      | 'extrudeFilament'
      | 'controlNozzleRack'
  }
>

export function moveListItem<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex) return items
  const next = items.slice()
  const [moved] = next.splice(fromIndex, 1)
  if (moved === undefined) return items
  next.splice(toIndex, 0, moved)
  return next
}

export function parseHistoryViewMode(raw: string): DirectoryViewMode | null {
  return raw === 'list' || raw === 'icon' ? raw : null
}

export function formatHistoryResultsSummary(results: ReadonlyArray<PrintJob['result']>): string {
  if (results.length === 0) return tr('printer.history.results-none')
  if (results.length === HISTORY_RESULTS.length) return tr('printer.history.results-all')
  const [only] = results
  if (results.length === 1 && only) return historyResultLabel(only)
  if (results.length === 1) return tr('printer.history.results-count', { count: 1 })
  return tr('printer.history.results-count', { count: results.length })
}

export function formatPrinterViewSelectValue(
  activePrinterViewId: string | null,
  printerViews: readonly PrinterView[],
  defaultPrinterViewId: string | null,
  isOverviewDefaultView: boolean
): string {
  if (!activePrinterViewId) {
    return isOverviewDefaultView ? tr('printer.view.default-suffix', { name: overviewViewLabel() }) : overviewViewLabel()
  }

  const view = printerViews.find((entry) => entry.id === activePrinterViewId)
  if (!view) return overviewViewLabel()
  return defaultPrinterViewId === view.id ? tr('printer.view.default-suffix', { name: view.name }) : view.name
}

export function parseCardsPerRow(raw: string): number | null {
  const parsed = Number(raw)
  return CARDS_PER_ROW_OPTIONS.includes(parsed as (typeof CARDS_PER_ROW_OPTIONS)[number]) ? parsed : null
}

export function parsePrinterStateFilter(raw: string): PrinterStateFilter | null {
  return PRINTER_STATE_FILTER_OPTIONS.includes(raw as PrinterStateFilter)
    ? (raw as PrinterStateFilter)
    : null
}

export function parseLibraryViewMode(raw: string): LibraryViewMode | null {
  return raw === 'list' || raw === 'icon' ? raw : null
}

export function parseLibrarySort(raw: string): LibrarySort | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LibrarySort>
    const key = parsed.key
    const dir = parsed.dir
    const validKey = key === 'name' || key === 'date' || key === 'size' || key === 'mostPrinted' || key === 'lastPrinted'
    const validDir = dir === 'asc' || dir === 'desc'
    return validKey && validDir ? { key, dir } : null
  } catch {
    return null
  }
}

export function updateViewCardContentSetting(
  setFormValues: Dispatch<SetStateAction<PrinterViewInput>>,
  key: keyof PrinterCardContentSettings,
  value: boolean
): void {
  setFormValues((current) => ({
    ...current,
    cardContentSettings: {
      ...current.cardContentSettings,
      [key]: value
    }
  }))
}

export function togglePrinterSelection(printerIds: readonly string[], printerId: string): string[] {
  return printerIds.includes(printerId)
    ? printerIds.filter((entry) => entry !== printerId)
    : [...printerIds, printerId]
}

/**
 * Build the option lists for the printer-view attribute filters. Each list is
 * the union of values that make sense to offer (those present on configured
 * printers plus the common defaults) and any value already selected, so a saved
 * filter referencing a now-absent printer still renders as a checked option.
 */
export function buildPrinterModelFilterOptions(printers: Printer[], selected: readonly PrinterModel[]): PrinterModel[] {
  const models = new Set<PrinterModel>()
  for (const printer of printers) {
    if (printer.model !== 'unknown') models.add(printer.model)
  }
  for (const model of selected) models.add(model)
  return Array.from(models).sort((left, right) => left.localeCompare(right))
}

export function buildNozzleDiameterFilterOptions(selected: readonly string[]): string[] {
  const diameters = new Set<string>(NOZZLE_DIAMETER_OPTIONS)
  for (const value of selected) {
    const normalized = normalizeNozzleDiameter(value)
    if (normalized) diameters.add(normalized)
  }
  return Array.from(diameters).sort((left, right) => Number.parseFloat(left) - Number.parseFloat(right))
}

export function buildPlateTypeFilterOptions(printers: Printer[], selected: readonly string[]): string[] {
  const plateTypes = new Set<string>(COMMON_PLATE_TYPES)
  for (const printer of printers) {
    const normalized = normalizePlateType(printer.currentPlateType)
    if (normalized) plateTypes.add(normalized)
  }
  for (const value of selected) {
    const normalized = normalizePlateType(value)
    if (normalized) plateTypes.add(normalized)
  }
  return Array.from(plateTypes).sort((left, right) => left.localeCompare(right))
}

export function clonePrinterViewInput(input: PrinterViewInput): PrinterViewInput {
  return {
    name: input.name,
    printerIds: [...input.printerIds],
    cardsPerRow: input.cardsPerRow,
    stateFilter: input.stateFilter,
    modelFilter: [...input.modelFilter],
    nozzleDiameterFilter: [...input.nozzleDiameterFilter],
    plateTypeFilter: [...input.plateTypeFilter],
    sort: { ...input.sort },
    group: input.group,
    cardContentSettings: { ...input.cardContentSettings }
  }
}

export function resetPrinterViewInput(input: PrinterViewInput): PrinterViewInput {
  return {
    name: input.name,
    printerIds: [],
    cardsPerRow: 3,
    stateFilter: 'all',
    modelFilter: [],
    nozzleDiameterFilter: [],
    plateTypeFilter: [],
    sort: { ...defaultPrinterViewSort },
    group: defaultPrinterViewGroup,
    cardContentSettings: { ...DEFAULT_PRINTER_CARD_CONTENT_SETTINGS }
  }
}

export function normalizePrinterViewInput(input: PrinterViewInput): PrinterViewInput {
  return {
    ...clonePrinterViewInput(input),
    name: input.name.trim()
  }
}

export function encodePrinterViewSort(sort: PrinterViewSort): string {
  return `${sort.key}:${sort.direction}`
}

export function decodePrinterViewSort(value: string): PrinterViewSort {
  const [key, direction] = value.split(':')
  const option = printerViewSortOptions().find((entry) => entry.value.key === key && entry.value.direction === direction)
  return option?.value ?? defaultPrinterViewSort
}

export function areNumberMapsEqual(left: Readonly<Record<string, number>>, right: Readonly<Record<string, number>>): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return rightKeys.every((key) => left[key] === right[key])
}

export function printerHistoryResultColor(result: PrintJob['result']): 'neutral' | 'success' | 'warning' | 'danger' {
  switch (result) {
    case 'success':
      return 'success'
    case 'failed':
      return 'danger'
    case 'cancelled':
      return 'warning'
    case 'unknown':
      return 'neutral'
  }
}

export function formatPrinterStatsWholeNumber(value: number): string {
  return new Intl.NumberFormat().format(value)
}

export function formatPrinterStatsDecimal(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)
}

export function jobToLibraryFile(job: PrintJob): LibraryFile {
  return {
    id: job.fileId!,
    name: job.fileName ?? job.jobName,
    sizeBytes: job.fileSizeBytes ?? 0,
    uploadedAt: job.startedAt,
    kind: classifyLibraryFileKind(job.fileName ?? job.jobName),
    thumbnailPath: job.thumbnailPath,
    folderId: null,
    compatiblePrinterModels: [],
    plateTypeChips: [],
    nozzleSizeChips: [],
    projectFilamentChips: [],
    favorite: false,
    printCount: 0,
    lastPrintedAt: null
  }
}

export function printOptionSupportsSensitivity(option: PrinterPrintOptionKey): boolean {
  return option === 'aiMonitoring'
    || option === 'spaghettiDetection'
    || option === 'purgeChutePileupDetection'
    || option === 'nozzleClumpingDetection'
    || option === 'airPrintingDetection'
}

export function printOptionSensitivityOptions(option: PrinterPrintOptionKey): PrinterPrintOptionSensitivity[] {
  return option === 'aiMonitoring' ? AI_MONITORING_SENSITIVITY_OPTIONS : DETECTION_SENSITIVITY_OPTIONS
}

export function defaultPrintOptionSensitivity(_option: PrinterPrintOptionKey): PrinterPrintOptionSensitivity {
  return 'medium'
}

export function printOptionSensitivityLabel(value: PrinterPrintOptionSensitivity): string {
  switch (value) {
    case 'never_halt':
      return tr('printer.options.sensitivity-never-halt')
    case 'low':
      return tr('printer.options.sensitivity-low')
    case 'medium':
      return tr('printer.options.sensitivity-medium')
    case 'high':
      return tr('printer.options.sensitivity-high')
  }
}

export function dispatchStatusColor(status: PrintDispatchJob['status']): 'neutral' | 'primary' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'queued':
      return 'neutral'
    case 'uploading':
    case 'starting':
      return 'primary'
    case 'sent':
      return 'success'
    case 'cancelled':
      return 'warning'
    case 'failed':
      return 'danger'
  }
}

export function dispatchStatusLabel(status: PrintDispatchJob['status']): string {
  switch (status) {
    case 'queued':
      return tr('printer.dispatch.status-queued')
    case 'uploading':
      return tr('printer.dispatch.status-sending')
    case 'starting':
      return tr('printer.dispatch.status-starting')
    case 'sent':
      return tr('printer.dispatch.status-sent')
    case 'cancelled':
      return tr('printer.dispatch.status-cancelled')
    case 'failed':
      return tr('printer.dispatch.status-failed')
  }
}

export function formatDispatchProgress(job: PrintDispatchJob): string {
  if (job.status === 'uploading' && job.uploadTotalBytes) {
    const values = {
      sent: formatBytes(job.uploadBytesSent),
      total: formatBytes(job.uploadTotalBytes),
      percent: job.uploadPercent != null ? Math.round(job.uploadPercent) : 0,
      attempt: job.uploadAttempt,
      attempts: job.uploadMaxAttempts
    }
    const retrying = job.uploadAttempt > 1 && job.uploadMaxAttempts > 1
    if (job.uploadPercent != null) {
      return retrying ? tr('printer.dispatch.progress-percent-attempt', values) : tr('printer.dispatch.progress-percent', values)
    }
    return retrying ? tr('printer.dispatch.progress-attempt', values) : tr('printer.dispatch.progress', values)
  }
  return `${job.progressMessage} - ${formatBytes(job.fileSizeBytes)}`
}

/** Convert a 0-based AMS unit id to its Bambu letter label (0 -> A, 1 -> B, ...). */
/**
 * Human label for a slot/spool's filament. Bambu preset names (e.g. "Bambu PLA Basic"), and the
 * "Bambu <material>" fallback, are only surfaced for a genuinely identified Bambu spool (an RFID
 * `trayUuid`). A custom filament that was merely assigned a Bambu slicing preset (`trayInfoIdx`)
 * reads as its plain filament type, so it is not mislabelled as a Bambu product. Pass the slot's
 * `trayUuid` via `options`.
 */
export function filamentPresetLabel(
  trayInfoIdx: string | null | undefined,
  fallbackMaterial: string | null,
  fallbackType: string | null | undefined,
  options: { trayUuid?: string | null } = {}
): string | null {
  const presetName = trayInfoIdx ? BAMBU_FILAMENT_PRESET_NAMES[trayInfoIdx] : null
  const filamentType = fallbackType?.trim() ?? ''

  if (hasBambuRfidTag(options.trayUuid)) {
    if (presetName) return presetName
    if (fallbackMaterial) return `Bambu ${fallbackMaterial}`
    return filamentType || null
  }

  // Non-RFID slot: never present a Bambu-branded preset name for custom filament.
  return filamentType || fallbackMaterial || null
}

/**
 * Plain-language label for the 1-5 humidity level reported by older AMS
 * units. Mirrors the descriptions Bambu Studio shows next to the dot icon.
 */
export function humidityLevelLabel(level: number): string {
  switch (level) {
    case 1: return tr('printer.ams.humidity-very-dry')
    case 2: return tr('printer.ams.humidity-dry')
    case 3: return tr('printer.ams.humidity-fair')
    case 4: return tr('printer.ams.humidity-damp')
    case 5: return tr('printer.ams.humidity-wet')
    default: return tr('printer.ams.humidity-unknown')
  }
}

export function resolveFilamentChangeTargetTemp(
  source:
    | Pick<AmsSlot, 'trayInfoIdx' | 'filamentType'>
    | Pick<ExternalSpool, 'trayInfoIdx' | 'filamentType'>
    | null
    | undefined
): number | null {
  if (!source) return null
  const preset = (typeof source.trayInfoIdx === 'string' && source.trayInfoIdx.trim() !== '')
    ? BAMBU_FILAMENT_PRESETS.find((entry) => entry.id === source.trayInfoIdx)
    : filamentTypeDefaults(source.filamentType)

  if (preset?.tempMin == null || preset.tempMax == null) return null
  return Math.round((preset.tempMin + preset.tempMax) / 2)
}

export function formatHmsDisplayCode(code: string): string {
  const normalized = code.toUpperCase()
  if (/^[0-9A-F]{16}$/.test(normalized)) {
    return `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}-${normalized.slice(8, 12)}-${normalized.slice(12, 16)}`
  }
  if (/^[0-9A-F]{8}$/.test(normalized)) {
    return `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}`
  }
  return normalized
}

export function bambuHmsLanguageCode(): string {
  const raw = typeof navigator === 'object' && typeof navigator.language === 'string'
    ? navigator.language
    : 'en'
  const normalized = raw.toLowerCase().replace('_', '-')
  if (normalized.startsWith('zh')) return 'zh-cn'

  const short = normalized.slice(0, 2)
  switch (short) {
    case 'uk':
    case 'cs':
    case 'ru':
    case 'tr':
    case 'pt':
    case 'ko':
      return 'en'
    default:
      return short || 'en'
  }
}

export function compactHmsCode(code: string): string {
  return formatHmsDisplayCode(code).replace(/-/g, '').trim().toUpperCase()
}

export function hmsSupportSearchUrl(
  code: string,
  _message: string | null,
  _printerModel?: PrinterModel,
  printerSerial?: string
): string {
  const language = bambuHmsLanguageCode() === 'zh-cn' ? 'zh' : 'en'
  const baseUrl = `https://wiki.bambulab.com/${language}/hms/home`
  const displayCode = formatHmsDisplayCode(code).trim()

  const compactCode = compactHmsCode(code)
  if (/^[0-9A-F]{16}$/i.test(compactCode)) {
    const params = new URLSearchParams({
      e: compactCode,
      s: 'device_hms',
      lang: language
    })
    if (printerSerial?.trim()) {
      params.set('d', printerSerial.trim())
    }
    return `https://e.bambulab.com/index.php?${params.toString()}`
  }

  if (!displayCode) {
    return baseUrl
  }

  return `${baseUrl}#:~:text=${encodeURIComponent(displayCode)}`
}

export function hmsFallbackMessage(code: string): string {
  if (/^[0-9A-F]{8}$/i.test(code)) {
    return tr('printer.hms.no-description-device-error')
  }
  if (/^[0-9A-F]{16}$/i.test(code)) {
    return tr('printer.hms.no-description-hms-code')
  }
  return tr('printer.hms.no-description-printer-error')
}

export function formatPrinterAttentionSummaryText(summary: { code: string; message: string | null; count: number }): string {
  const codeLabel = formatHmsDisplayCode(summary.code)
  const message = summary.message ?? hmsFallbackMessage(summary.code)
  if (summary.count > 1) {
    return tr('printer.hms.summary-with-more', { message, code: codeLabel, more: summary.count - 1 })
  }
  return `${message} (${codeLabel})`
}

export function formatFilamentRecoverySourceDetail(source: Pick<AmsSlot | ExternalSpool, 'filamentType' | 'trayInfoIdx' | 'trayName'>): string {
  const parts: string[] = []
  const filamentType = source.filamentType?.trim() ?? ''

  if (filamentType !== '') {
    parts.push(resolveCompactFilamentTypeLabel(filamentType) ?? filamentType)
  } else if (source.trayInfoIdx && source.trayInfoIdx.trim() !== '') {
    parts.push(tr('printer.filament.configured-filament'))
  } else {
    parts.push(tr('printer.filament.configured-source'))
  }

  if (
    source.trayName
    && source.trayName.trim() !== ''
    && !isRawTrayCode(source.trayName)
    && source.trayName !== source.filamentType
  ) {
    parts.push(source.trayName)
  }

  return parts.join(' · ')
}

/** A print's or drying cycle's remaining time in the shown language's units ("31m" in en-US). */
export function formatRemaining(minutes: number): string {
  return formatElapsedMinutes(minutes, currentDisplayLocale())
}

/**
 * "how long ago a print finished" label for the history footer, mirroring the compact
 * duration format used for remaining time. Returns null when the timestamp is missing or
 * unparseable; "just now" for sub-minute elapsed times.
 */
export function formatFinishedAgo(finishedAt: string | null | undefined): string | null {
  if (!finishedAt) return null
  const finishedAtMs = Date.parse(finishedAt)
  if (Number.isNaN(finishedAtMs)) return null
  const minutes = Math.max(0, Math.round((Date.now() - finishedAtMs) / 60_000))
  return minutes < 1 ? tr('printer.history.finished-just-now') : tr('printer.history.finished-ago', { duration: formatElapsedMinutes(minutes, currentDisplayLocale()) })
}

export function formatLayerSummary(status: Pick<PrinterStatus, 'currentLayer' | 'totalLayers'>): string {
  return `${status.currentLayer ?? 0} / ${status.totalLayers ?? 0}`
}

export function formatEstimatedCompletionTime(minutes: number): string {
  return formatEtaFromNow(minutes)
}

export function formatWifiSignal(signalDbm: number | null | undefined): string {
  if (signalDbm == null) return tr('printer.wifi.unavailable')
  return `${Math.round(signalDbm)} dBm`
}

/** The label for each air duct mode. */
const DUCT_MODE_LABELS: Record<NonNullable<PrinterStatus['ductMode']>, () => string> = {
  cooling: () => tr('printer.duct.cooling'),
  heating: () => tr('printer.duct.heating'),
  laser: () => tr('printer.duct.laser')
}

export function formatDuctMode(mode: NonNullable<PrinterStatus['ductMode']>): string {
  return DUCT_MODE_LABELS[mode]?.() ?? mode.charAt(0).toUpperCase() + mode.slice(1)
}

export function lightNodeLabel(node: 'work' | PrinterControllableLightNode): string {
  switch (node) {
    case 'chamber':
      return tr('printer.light.chamber')
    case 'heatbed':
      return tr('printer.light.heatbed')
    case 'work':
      return tr('printer.light.work')
  }
}

export function isActiveLightMode(mode: PrinterLightMode | null | undefined): boolean {
  return mode === 'on' || mode === 'flashing'
}

export function formatLightMode(mode: PrinterLightMode | null | undefined): string {
  switch (mode) {
    case 'on':
      return tr('printer.light.mode-on')
    case 'off':
      return tr('printer.light.mode-off')
    case 'flashing':
      return tr('printer.light.mode-flashing')
    case 'unknown':
      return tr('printer.light.mode-unknown')
    default:
      return tr('printer.light.mode-not-reported')
  }
}

export function lightModeForControl(status: PrinterStatus, node: PrinterControllableLightNode): PrinterLightMode | null {
  if (node === 'chamber') {
    return status.lightModes.chamber ?? (status.lightOn == null ? null : status.lightOn ? 'on' : 'off')
  }
  return status.lightModes[node]
}

/**
 * Human-readable stage label for the printer card header. Returns
 * `"Offline"` when no status frame is available, prefixes `"Offline · "`
 * to the stage when the printer is reachable but the MQTT bridge marks
 * it offline, and otherwise returns the capitalized stage name.
 */
/** The label for each printer stage, as shown on a connected printer. `finished` reads as idle. */
const STAGE_LABELS: Record<PrinterStatus['stage'], () => string> = {
  idle: () => tr('printer.stage.idle'),
  preparing: () => tr('printer.stage.preparing'),
  heating: () => tr('printer.stage.heating'),
  printing: () => tr('printer.stage.printing'),
  paused: () => tr('printer.stage.paused'),
  finished: () => tr('printer.stage.idle'),
  failed: () => tr('printer.stage.failed'),
  unknown: () => tr('printer.stage.unknown')
}

/**
 * The stage chip's label: the live stage, a calibration run named as such, and an offline printer
 * prefixed with its last known stage.
 */
export function formatStageLabel(status: PrinterStatus | undefined): string {
  if (!status) return tr('printer.stage.offline')
  const isCalibrating = (status.stage === 'preparing' || status.stage === 'heating') && status.jobName === 'Calibration'
  const stage = isCalibrating ? tr('printer.stage.calibrating') : STAGE_LABELS[status.stage]()
  return status.online ? stage : tr('printer.stage.offline-with-stage', { stage })
}

/** The label for each printer state filter in the overview toolbar. */
const STATE_FILTER_LABELS: Record<PrinterStateFilter, () => string> = {
  all: () => tr('printer.state-filter.all'),
  idle: () => tr('printer.stage.idle'),
  printing: () => tr('printer.stage.printing'),
  paused: () => tr('printer.stage.paused'),
  error: () => tr('printer.state-filter.error'),
  offline: () => tr('printer.stage.offline')
}

export function printerStateFilterLabel(filter: PrinterStateFilter): string {
  return (STATE_FILTER_LABELS[filter] ?? STATE_FILTER_LABELS.all)()
}

export function matchesPrinterStateFilter(
  status: PrinterStatus | undefined,
  filter: PrinterStateFilter
): boolean {
  if (filter === 'all') return true
  if (!status || !status.online) return filter === 'offline'

  switch (filter) {
    case 'idle':
      // A cancelled print leaves the printer on the FAILED stage with nothing
      // wrong with it, so it belongs here rather than falling through every
      // bucket and matching no filter at all.
      return status.stage === 'idle' || status.stage === 'finished' || wasPrintCancelled(status)
    case 'printing':
      return status.stage === 'printing' || status.stage === 'preparing' || status.stage === 'heating'
    case 'paused':
      return status.stage === 'paused'
    case 'error':
      return isPrinterErrorState(status)
    case 'offline':
      return false
    default:
      return true
  }
}

/**
 * Applies the optional attribute filters a printer view can layer on top of the
 * state filter. Each filter is a set of allowed values; an empty set is a no-op.
 * Nozzle diameters are resolved from live status merged with the printer's saved
 * selections so the filter still works while a printer is offline.
 */
export function matchesPrinterViewAttributeFilters(
  printer: Printer,
  status: PrinterStatus | undefined,
  filters: {
    modelFilter: readonly PrinterModel[]
    nozzleDiameterFilter: readonly string[]
    plateTypeFilter: readonly string[]
  }
): boolean {
  if (filters.modelFilter.length > 0 && !filters.modelFilter.includes(printer.model)) {
    return false
  }

  if (filters.nozzleDiameterFilter.length > 0) {
    const allowed = new Set(
      filters.nozzleDiameterFilter
        .map((value) => normalizeNozzleDiameter(value))
        .filter((value): value is string => value !== null)
    )
    const printerDiameters = resolvePrinterNozzleDiameters(status, printer.currentNozzleDiameters)
      .map((entry) => entry.diameter)
      .filter((value): value is string => value !== null)
    if (!printerDiameters.some((value) => allowed.has(value))) {
      return false
    }
  }

  if (filters.plateTypeFilter.length > 0) {
    const allowed = new Set(
      filters.plateTypeFilter
        .map((value) => normalizePlateType(value)?.toUpperCase())
        .filter((value): value is string => value != null)
    )
    const plateType = normalizePlateType(printer.currentPlateType)
    if (!plateType || !allowed.has(plateType.toUpperCase())) {
      return false
    }
  }

  return true
}

export function filterPrintersForView(printers: Printer[], printerIds: readonly string[]): Printer[] {
  if (printerIds.length === 0) return printers
  const allowed = new Set(printerIds)
  return printers.filter((printer) => allowed.has(printer.id))
}

export function sortPrintersForView(
  printers: Printer[],
  statuses: Record<string, PrinterStatus>,
  sort: PrinterViewSort
): Printer[] {
  if (sort.key === 'manual') return printers

  const direction = sort.direction === 'asc' ? 1 : -1
  return printers.slice().sort((left, right) => {
    let comparison = 0
    if (sort.key === 'name') {
      comparison = left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
    } else if (sort.key === 'model') {
      comparison = left.model.localeCompare(right.model, undefined, { sensitivity: 'base' })
      if (comparison === 0) {
        comparison = left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
      }
    } else if (sort.key === 'state') {
      comparison = printerStateSortRank(statuses[left.id]) - printerStateSortRank(statuses[right.id])
      if (comparison === 0) {
        comparison = left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
      }
    }

    if (comparison !== 0) return comparison * direction
    return left.position - right.position
  })
}

export function printerStateSortRank(status: PrinterStatus | undefined): number {
  if (!status || !status.online) return 4
  if (isPrinterErrorState(status)) return 3
  if (status.stage === 'paused') return 2
  if (status.stage === 'printing' || status.stage === 'preparing' || status.stage === 'heating') return 0
  return 1
}

// --- Printers overview directory toolbar (search / sort / group / pagination) ---

/** Directory controls and pagination only help when there is a fleet to organize. */
export function shouldShowPrinterOverviewDirectoryControls(printersCount: number): boolean {
  return printersCount > 1
}

/** Sort fields offered in the overview toolbar; direction is a separate toggle. */
export function printerOverviewSortFieldOptions(): ReadonlyArray<{ value: PrinterViewSort['key']; label: string }> {
  return [
    { value: 'name', label: tr('printer.sort.name') },
    { value: 'model', label: tr('printer.sort.model') },
    { value: 'state', label: tr('printer.sort.state') },
    { value: 'manual', label: tr('printer.sort.manual-order') }
  ]
}

export const PRINTER_OVERVIEW_PAGE_SIZE_OPTIONS = [12, 24, 48, 96] as const
const PRINTER_OVERVIEW_PAGE_SIZES = new Set<number>(PRINTER_OVERVIEW_PAGE_SIZE_OPTIONS)
export function parsePrinterOverviewPageSize(raw: string): number | null {
  const value = Number(raw)
  return PRINTER_OVERVIEW_PAGE_SIZES.has(value) ? value : null
}

/** What the overview's "Group by" control can partition printers on. */
export type PrinterGroupBy = PrinterViewGroup
export function printerGroupOptions(): ReadonlyArray<{ value: PrinterGroupBy; label: string }> {
  return [
    { value: 'none', label: tr('printer.group.none') },
    { value: 'status', label: tr('printer.group.status') },
    { value: 'model', label: tr('printer.group.model') },
    { value: 'bridge', label: tr('printer.group.bridge') },
    { value: 'nozzle', label: tr('printer.group.nozzle') }
  ]
}
const PRINTER_GROUP_VALUES = new Set<string>(['none', 'status', 'model', 'bridge', 'nozzle'] satisfies PrinterGroupBy[])
export function parsePrinterGroupBy(raw: string): PrinterGroupBy | null {
  return PRINTER_GROUP_VALUES.has(raw) ? (raw as PrinterGroupBy) : null
}

/** Order-insensitive equality for the string-array filters (model, nozzle, plate, printer ids). */
export function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const seen = new Set(left)
  return right.every((value) => seen.has(value))
}

/** Free-text overview search across a printer's name, model, and host. */
export function matchesPrinterSearch(printer: Printer, query: string): boolean {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return true
  return [printer.name, printer.model, printer.host]
    .filter((value): value is string => Boolean(value))
    .some((value) => value.toLowerCase().includes(normalized))
}

/** The discrete state bucket a printer falls in, used for "Group by → Status". */
export function derivePrinterStateBucket(status: PrinterStatus | undefined): Exclude<PrinterStateFilter, 'all'> {
  if (!status || !status.online) return 'offline'
  if (isPrinterErrorState(status)) return 'error'
  if (status.stage === 'paused') return 'paused'
  if (status.stage === 'printing' || status.stage === 'preparing' || status.stage === 'heating') return 'printing'
  return 'idle'
}

/** Status groups read most usefully in run-state order, not alphabetically. */
const PRINTER_STATUS_GROUP_ORDER: ReadonlyArray<Exclude<PrinterStateFilter, 'all'>> = ['printing', 'paused', 'error', 'idle', 'offline']

/** A printer's nozzle group: its diameters, or the `unknown` group (sorted last) when none is known. */
function printerNozzleGroup(printer: Printer, status: PrinterStatus | undefined): { key: string; label: string } {
  const diameters = Array.from(new Set(
    resolvePrinterNozzleDiameters(status, printer.currentNozzleDiameters)
      .map((entry) => entry.diameter)
      .filter((value): value is string => value != null)
  )).sort((left, right) => Number.parseFloat(left) - Number.parseFloat(right))
  if (diameters.length === 0) return { key: 'unknown', label: tr('printer.group.unknown-nozzle') }
  const label = `${diameters.join(', ')} mm`
  return { key: label, label }
}

export type PrinterGroup = { key: string; label: string; printers: Printer[] }

/**
 * Partition an already-sorted printer list into the overview's display groups.
 * `none` returns a single unlabelled group (the caller renders no header). Order
 * within each group is preserved from the input, so the active sort still holds.
 * Status groups follow run-state order; the rest sort alphabetically with the
 * unknown/none bucket pinned last. `resolveBridgeName` maps a printer's bridge id
 * to its name, or null when it has none or the bridge is not known, so this stays pure; the
 * unknown buckets are recognized by key, never by their translated labels.
 */
export function groupPrintersForOverview(
  printers: Printer[],
  statuses: Record<string, PrinterStatus>,
  group: PrinterGroupBy,
  resolveBridgeName: (bridgeId: string | null) => string | null
): PrinterGroup[] {
  if (group === 'none') return [{ key: 'all', label: '', printers }]

  const groups = new Map<string, PrinterGroup>()
  // Keys of the buckets pinned last: no bridge, an unnamed bridge, an unknown model or nozzle.
  const unknownKeys = new Set<string>(['__none__', 'unknown'])
  for (const printer of printers) {
    const status = statuses[printer.id]
    let key: string
    let label: string
    if (group === 'status') {
      const bucket = derivePrinterStateBucket(status)
      key = bucket
      label = printerStateFilterLabel(bucket)
    } else if (group === 'model') {
      key = printer.model
      label = printer.model === 'unknown' ? tr('printer.group.unknown-model') : printer.model
    } else if (group === 'bridge') {
      key = printer.bridgeId ?? '__none__'
      const name = printer.bridgeId ? resolveBridgeName(printer.bridgeId) : null
      if (name !== null) {
        label = name
      } else if (printer.bridgeId) {
        unknownKeys.add(key)
        label = tr('printer.overview.unknown-bridge')
      } else {
        label = tr('printer.overview.no-bridge')
      }
    } else {
      const nozzleGroup = printerNozzleGroup(printer, status)
      key = nozzleGroup.key
      label = nozzleGroup.label
    }
    const existing = groups.get(key)
    if (existing) existing.printers.push(printer)
    else groups.set(key, { key, label, printers: [printer] })
  }

  const ordered = Array.from(groups.values())
  if (group === 'status') {
    ordered.sort((left, right) =>
      PRINTER_STATUS_GROUP_ORDER.indexOf(left.key as Exclude<PrinterStateFilter, 'all'>)
      - PRINTER_STATUS_GROUP_ORDER.indexOf(right.key as Exclude<PrinterStateFilter, 'all'>))
    return ordered
  }
  // By key, since labels are in the user's language.
  const isUnknownGroup = (entry: PrinterGroup) => unknownKeys.has(entry.key)
  ordered.sort((left, right) =>
    (isUnknownGroup(left) ? 1 : 0) - (isUnknownGroup(right) ? 1 : 0)
    || left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }))
  return ordered
}

export function capitalize(value: string): string {
  if (!value) return value
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function speedLabel(level: number): string {
  switch (level) {
    case 1: return tr('printer.speed.silent')
    case 2: return tr('printer.speed.standard')
    case 3: return tr('printer.speed.sport')
    case 4: return tr('printer.speed.ludicrous')
    default: return String(level)
  }
}

export function isPrinterControlCommand(command: PrinterCommand): command is PrinterControlCommand {
  return (
    command.type === 'light' ||
    command.type === 'setAirductMode' ||
    command.type === 'setNozzleTemperature' ||
    command.type === 'setBedTemperature' ||
    command.type === 'setChamberTemperature' ||
    command.type === 'setFanSpeed' ||
    command.type === 'setPrintSpeed' ||
    command.type === 'moveAxis' ||
    command.type === 'homeAxes' ||
    command.type === 'extrudeFilament' ||
    command.type === 'controlNozzleRack'
  )
}

/** "<light> turned on/off", one sentence per light so each language words it its own way. */
const LIGHT_SWITCHED_MESSAGES: Record<'work' | PrinterControllableLightNode, Record<'on' | 'off', () => string>> = {
  work: { on: () => tr('printer.control.work-light-on'), off: () => tr('printer.control.work-light-off') },
  chamber: { on: () => tr('printer.control.chamber-light-on'), off: () => tr('printer.control.chamber-light-off') },
  heatbed: { on: () => tr('printer.control.heatbed-light-on'), off: () => tr('printer.control.heatbed-light-off') }
}

/** "<fan> updated", one sentence per fan. */
const FAN_UPDATED_MESSAGES: Record<PrinterFanId, () => string> = {
  part: () => tr('printer.control.part-fan-updated'),
  aux: () => tr('printer.control.aux-fan-updated'),
  chamber: () => tr('printer.control.chamber-fan-updated')
}

export function printerControlSuccessMessage(command: PrinterControlCommand): string {
  switch (command.type) {
    case 'light':
      return LIGHT_SWITCHED_MESSAGES[command.node][command.on ? 'on' : 'off']()
    case 'setAirductMode':
      return tr('printer.control.duct-mode-set', { mode: formatDuctMode(command.mode) })
    case 'setNozzleTemperature':
      return command.target > 0 ? tr('printer.control.nozzle-target-set', { target: command.target }) : tr('printer.control.nozzle-heater-off')
    case 'setBedTemperature':
      return tr('printer.control.bed-temperature-updated')
    case 'setChamberTemperature':
      return tr('printer.control.chamber-temperature-updated')
    case 'setFanSpeed':
      return FAN_UPDATED_MESSAGES[command.fan]()
    case 'setPrintSpeed':
      return tr('printer.control.print-speed-updated')
    case 'moveAxis':
      return tr('printer.control.axis-move-requested', { axis: command.axis })
    case 'homeAxes':
      return tr('printer.control.homing-requested')
    case 'extrudeFilament':
      return command.distanceMm > 0 ? tr('printer.control.extrusion-requested') : tr('printer.control.retraction-requested')
    case 'controlNozzleRack':
      return command.action === 'refreshAll' ? tr('printer.control.hotend-reread-requested') : tr('printer.control.nozzle-rack-move-requested')
  }
}

export function suggestedTemperatureInput(current: number | null, target: number | null): string {
  if (target != null && target > 0) return String(Math.round(target))
  if (current != null && current > 0) return String(Math.round(current))
  return ''
}

export function suggestedPercentInput(value: number | null): string {
  return value != null ? String(Math.round(value)) : ''
}

export function parseIntegerInput(value: string, min: number, max: number): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null
  return parsed
}

export function formatTemperatureValue(value: number | null): string {
  return value != null ? `${Math.round(value)}°` : '–'
}

export function formatPercentValue(value: number | null): string {
  return value != null ? `${Math.round(value)}%` : '–'
}

export function fanControlLabel(fan: PrinterFanId): string {
  switch (fan) {
    case 'part':
      return tr('printer.fan.part')
    case 'aux':
      return tr('printer.fan.aux')
    case 'chamber':
      return tr('printer.fan.chamber')
  }
}

/** Coerce a possibly 8-char `#RRGGBBAA` string to the 7-char `#RRGGBB` form HTML color inputs require. */
export function normalizeHex(value: string): string {
  const hex = value.replace('#', '').slice(0, 6)
  if (!/^[0-9a-fA-F]+$/.test(hex)) return '#000000'
  return `#${hex.padStart(6, '0')}`
}

export function formatLocalUploadPhase(phase: ChunkedLibraryUploadPhase): string {
  switch (phase) {
    case 'sending-to-bridge':
      return tr('printer.upload.sending-to-bridge')
    case 'finalizing':
      return tr('printer.upload.finalizing')
    case 'waiting-for-server':
      return tr('printer.upload.waiting-for-server')
    case 'uploading-to-server':
    default:
      return tr('printer.upload.uploading-to-server')
  }
}

export function collectDistinctLibraryFilterValues(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right))
}

export function shouldPreferTrackedActiveJobName(liveJobName: string | null, trackedJobName: string | null): boolean {
  if (!liveJobName || !trackedJobName || liveJobName === trackedJobName) return false
  const splitIndex = liveJobName.lastIndexOf(' - ')
  const livePlateLabel = splitIndex > 0 ? liveJobName.slice(splitIndex + 3).trim() : liveJobName.trim()
  return fallbackPlateNumber(livePlateLabel) != null
}

/** The short name of an external spool holder in the shown language ("Ext", "Ext-L", "Ext-R"). */
export function externalSpoolLabel(amsId: ExternalSpool['amsId'], spoolCount: number): string {
  return trText(externalSpoolLabelText(amsId, spoolCount))
}

export function printerCardAmsGridColumns(cardsPerRow: number): number {
  if (cardsPerRow === 1) return 8
  if (cardsPerRow === 2) return 4
  return 4
}

export function amsUnitSlotSpan(unit: AmsUnit): number {
  // Single-slot units (AMS HT) still get a two-column cell: one column is too
  // narrow for the unit header (letter, temp, humidity, drying/refresh), which
  // otherwise wraps mid-label and overlaps.
  return Math.max(2, Math.min(4, unit.slots.length))
}

export function parseStoredBoolean(raw: string): boolean | null {
  if (raw === 'true') return true
  if (raw === 'false') return false
  return null
}

export function parseStoredStringArray(raw: string): string[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return null
    return parsed.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
  } catch {
    return null
  }
}

export function parsePrinterModelFilter(raw: string): PrinterModel[] | null {
  try {
    const result = printerViewModelFilterSchema.safeParse(JSON.parse(raw) as unknown)
    return result.success ? result.data : null
  } catch {
    return null
  }
}

export function parsePrinterViewSort(raw: string): PrinterViewSort | null {
  if (!raw) return null
  return decodePrinterViewSort(raw)
}

export function parsePrinterCardContentSettings(raw: string): PrinterCardContentSettings | null {
  try {
    const result = printerCardContentSettingsSchema.safeParse(JSON.parse(raw) as unknown)
    return result.success ? result.data : null
  } catch {
    return null
  }
}

export function printerNozzles(status: PrinterStatus | undefined): PrinterStatus['nozzles'] {
  if (!status) return []
  if (status.nozzles.length > 0) return status.nozzles
  if (status.nozzleTemp == null && status.nozzleTarget == null) return []
  return [{ extruderId: 0, diameter: null, typeCode: null, material: null, flow: null, currentTemp: status.nozzleTemp, targetTemp: status.nozzleTarget }]
}

export function formatNozzleMaterial(material: PrinterStatus['nozzles'][number]['material']): string | null {
  switch (material) {
    case 'stainless-steel':
      return tr('printer.nozzle.material-stainless-steel')
    case 'hardened-steel':
      return tr('printer.nozzle.material-hardened-steel')
    case 'tungsten-carbide':
      return tr('printer.nozzle.material-tungsten-carbide')
    default:
      return null
  }
}

export function formatNozzleFlow(flow: PrinterStatus['nozzles'][number]['flow']): string | null {
  switch (flow) {
    case 'standard':
      return tr('printer.nozzle.flow-standard')
    case 'high':
      return tr('printer.nozzle.flow-high')
    case 'tpu-high':
      return tr('printer.nozzle.flow-tpu-high')
    case 'e3d-high':
      return tr('printer.nozzle.flow-e3d-high')
    case 'tpu-285':
      return tr('printer.nozzle.flow-tpu-285')
    default:
      return null
  }
}

export function formatNozzleHardwareSummary(nozzle: PrinterStatus['nozzles'][number]): string | null {
  const parts: string[] = []
  const diameterLabel = formatNozzleDiameterLabel(nozzle.diameter)
  if (diameterLabel) parts.push(diameterLabel)

  const materialLabel = formatNozzleMaterial(nozzle.material)
  if (materialLabel) parts.push(materialLabel)

  const flowLabel = formatNozzleFlow(nozzle.flow)
  if (flowLabel) parts.push(flowLabel)

  if (parts.length === 0 && nozzle.typeCode) parts.push(nozzle.typeCode)
  return parts.length > 0 ? parts.join(' · ') : null
}

/**
 * The nozzles of a two-nozzle printer in words: one line while both are the same, otherwise a line for
 * each that starts with its side, left first. Empty when the printer says nothing about them.
 */
export function formatDualNozzleHardware(nozzles: PrinterStatus['nozzles']): string[] {
  const summaryOf = (extruderId: number): string | null => {
    const nozzle = nozzles.find((entry) => entry.extruderId === extruderId)
    return nozzle ? formatNozzleHardwareSummary(nozzle) : null
  }
  const left = summaryOf(1)
  const right = summaryOf(0)
  if (left === null || right === null || left === right) return [right ?? left].filter((line) => line !== null)

  return [`${tr('printer.controls.left-nozzle')} · ${left}`, `${tr('printer.controls.right-nozzle')} · ${right}`]
}

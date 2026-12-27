import {
  getSlicingJobStatusLabel as getSharedSlicingJobStatusLabel,
  type SlicePlateFailure,
  type SlicingJob,
  type SlicingMetadata,
  type LocalizedText,
  type SlicingOutputLine
} from '@printstream/shared'
import { formatLibraryFileName } from './libraryDisplay'
import { formatElapsedSeconds, formatDurationSeconds } from './time'
import { formatMoney } from './money'
import { currentDisplayLocale, tr, trTextOr } from '../localization/i18n'
import { formatGrams } from './units'

// Status classification/labels and the history-result mapping moved to @printstream/shared
// (`slicing.ts` / `job-history.ts`) so the server-side job-history search filters on the same
// text these cards render; re-exported so the web's import sites keep one path.
export { isActiveSlicingJob, slicingHistoryResult } from '@printstream/shared'

export interface SlicingProgressFrame {
  message: string
  totalPercent: number | null
  plateIndex: number | null
  plateCount: number | null
}

interface SlicingPlateProgress {
  index: number
  count: number
}

/** The engine's own progress, parsed from the JSON frames it writes to stdout. */
export function getLatestSlicingProgressFrame(job: SlicingJob): SlicingProgressFrame | null {
  let latestFrame: SlicingProgressFrame | null = null

  for (const line of job.output) {
    const text = line?.text?.trim()
    if (!text) continue
    const frame = parseSlicingProgressFrame(text)
    if (frame) latestFrame = frame
  }

  return latestFrame
}

/**
 * The determinate percentage is meaningful only while the slicing engine owns the job.
 * Its final frame remains at 100% while the API saves the result, whose duration is not
 * measurable by that frame and must therefore render as indeterminate progress.
 */
export function getSlicingProgressPercent(
  job: SlicingJob,
  progressFrame: SlicingProgressFrame | null
): number | null {
  if (job.status !== 'slicing') return null
  return getLatestSlicingActivity(job)?.kind === 'engine'
    ? progressFrame?.totalPercent ?? null
    : null
}

/** Adds durable per-plate context to the status chip while an all-plates slice is running. */
export function getSlicingJobStatusLabel(job: SlicingJob): string {
  const baseLabel = getSharedSlicingJobStatusLabel(job)
  const missing = job.status === 'ready' ? job.metadata?.failedPlates?.length ?? 0 : 0
  if (missing > 0) {
    const sliced = job.metadata?.plates?.length ?? 0
    return tr('slicing.status-plates-sliced', { sliced, count: sliced + missing })
  }
  if (job.status !== 'slicing' || job.plate !== 0) return baseLabel

  const plate = getCurrentSlicingPlate(job)
  return plate ? tr('slicing.status-plate-progress', { status: baseLabel, index: plate.index, count: plate.count }) : baseLabel
}

export function formatSlicingProgress(job: SlicingJob, progressFrame: SlicingProgressFrame | null): string {
  // The engine's own progress belongs to a RUNNING slice only. Its last frame survives in the
  // output after the job ends, and rendering it left a finished slice reading "Exporting 3mf
  // (97%)" next to a "Ready" chip. A finished job reports its outcome instead, which `finish()`
  // wrote as the job's final system line ("Slicing complete", "Sliced file saved to the library").
  if (job.status === 'slicing') {
    const activity = getLatestSlicingActivity(job)
    if (activity?.kind === 'system') return activity.message
    if (activity?.kind === 'engine' && progressFrame) {
      if (progressFrame.totalPercent == null) return progressFrame.message
      return `${progressFrame.message} (${Math.round(progressFrame.totalPercent)}%)`
    }
  }

  // Before the engine emits a frame, the API's own status lines are all there is to show.
  const latestSystemLine = getLatestSystemOutputLine(job)
  if (latestSystemLine) return latestSystemLine

  if (job.status === 'ready' && job.outputFileName) return tr('slicing.saved-as', { name: formatLibraryFileName(job.outputFileName) })
  if (job.status === 'queued') return getSlicingJobStatusLabel(job)
  if (job.status === 'preparing') return tr('slicing.starting')
  if (job.status === 'slicing' || job.status === 'saving') return tr('slicing.slicing')
  if (job.status === 'cancelled') return tr('slicing.cancelled')
  if (job.status === 'failed') return formatSlicingJobError(job) ?? tr('slicing.failed')
  return job.sourceFileName
}

/**
 * A failed job's reason in the shown language: its catalog text when the server worded it, else
 * the English `error` as it came (a reason from elsewhere, or a server older than `errorText`).
 */
export function formatSlicingJobError(job: Pick<SlicingJob, 'error' | 'errorText'>): string | null {
  if (!job.error) return null
  return trTextOr(job.errorText, job.error)
}

/**
 * A finished slice's estimates as one line (time, weight, cost). `currency` is the workspace
 * currency the unit-less cost estimate is labelled with (`useWorkspaceCurrency`).
 */
export function formatSlicingMetadataDisplay(metadata: SlicingMetadata | undefined, currency: string): string {
  if (!metadata) return ''

  const parts: string[] = []
  if (metadata.estimatedPrintTimeSeconds != null && metadata.estimatedPrintTimeSeconds >= 60) {
    // Shared formatter rolls >24h estimates into days (e.g. `1d 6h`).
    parts.push(formatDurationSeconds(metadata.estimatedPrintTimeSeconds, currentDisplayLocale()))
  }

  if (metadata.estimatedFilamentWeightGrams != null) {
    parts.push(formatGrams(metadata.estimatedFilamentWeightGrams, currentDisplayLocale(), { fractionDigits: 1 }))
  }

  if (metadata.estimatedFilamentCost != null) {
    parts.push(formatMoney(metadata.estimatedFilamentCost, currency))
  }

  return parts.length > 0 ? parts.join(' • ') : ''
}

/**
 * The plates of a job that could not be sliced: from the result once there is one, and until then
 * from the slicer's status lines, so a problem shows while the other plates are still being sliced.
 */
export function slicingPlateFailures(job: Pick<SlicingJob, 'status' | 'metadata' | 'output'>): SlicePlateFailure[] {
  if (job.status === 'ready') return job.metadata?.failedPlates ?? []

  const byPlate = new Map<number, SlicePlateFailure>()
  for (const line of job.output) {
    if (line.messageText?.key !== 'slicing.progress.plate-failed') continue
    const { plate, reason } = line.messageText.params ?? {}
    if (typeof plate !== 'number') continue
    byPlate.set(plate, { plate, text: line.text, ...(typeof reason === 'object' && 'key' in reason ? { message: reason } : {}) })
  }
  return [...byPlate.values()]
}

/** The colour of a job's status; a result with plates missing is no plain success. */
export function slicingStatusColor(job: Pick<SlicingJob, 'status' | 'metadata'>): 'neutral' | 'primary' | 'success' | 'warning' | 'danger' {
  if (job.status === 'ready' && job.metadata?.failedPlates?.length) return 'warning'
  switch (job.status) {
    case 'queued': return 'neutral'
    case 'preparing':
    case 'slicing':
    case 'saving': return 'primary'
    case 'ready': return 'success'
    case 'cancelled': return 'warning'
    case 'failed': return 'danger'
  }
}

function getLatestSystemOutputLine(job: SlicingJob): string | null {
  for (let index = job.output.length - 1; index >= 0; index -= 1) {
    const line = job.output[index]
    if (line?.stream !== 'system') continue
    if (line.text.trim()) return systemLineText(line)
  }
  return null
}

/**
 * A status line in the shown language: its catalog text when the server sent one, else its English
 * text (a diagnostic line that stays English, or a line from an older server).
 */
function systemLineText(line: SlicingOutputLine): string {
  return trTextOr(withReaderElapsedTime(line.messageText), line.text.trim())
}

/**
 * A heartbeat's catalog text with its elapsed time written in the shown language. The API sends the
 * time twice: `elapsedSeconds`, formatted here, and `elapsed`, an English label ("8m 20s") kept for
 * builds older than this one. A line without `elapsedSeconds` (an older server) is left as sent.
 */
function withReaderElapsedTime(messageText: LocalizedText | undefined): LocalizedText | undefined {
  if (!messageText || !HEARTBEAT_KEYS.has(messageText.key)) return messageText
  const elapsedSeconds = messageText.params?.elapsedSeconds
  if (typeof elapsedSeconds !== 'number' || !Number.isFinite(elapsedSeconds)) return messageText
  return { ...messageText, params: { ...messageText.params, elapsed: formatElapsedSeconds(elapsedSeconds, currentDisplayLocale()) } }
}

/** The last user-facing phase emitted by either the engine or its surrounding pipeline. */
function getLatestSlicingActivity(job: SlicingJob):
  | { kind: 'engine'; frame: SlicingProgressFrame }
  | { kind: 'system'; message: string }
  | null {
  for (let index = job.output.length - 1; index >= 0; index -= 1) {
    const line = job.output[index]
    if (!line) continue
    const text = line.text.trim()
    if (!text) continue
    if (line.stream === 'system') return { kind: 'system', message: systemLineText(line) }
    const frame = parseSlicingProgressFrame(text)
    if (frame) return { kind: 'engine', frame }
  }
  return null
}

function parseSlicingProgressFrame(value: string): SlicingProgressFrame | null {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const message = firstNonEmptyString(parsed.message, parsed.status)
    if (!message) return null
    const totalPercent = normalizeProgressPercent(firstFiniteNumber(parsed.total_percent, parsed.totalPercent, parsed.percent))
    return {
      message,
      totalPercent,
      plateIndex: positiveIntegerOrNull(parsed.plate_index, parsed.plateIndex),
      plateCount: positiveIntegerOrNull(parsed.plate_count, parsed.plateCount)
    }
  } catch {
    return null
  }
}

/**
 * Tracks a multi-plate engine frame or the fallback slicer's explicit system phase.
 * Engine heartbeat lines are transparent so they cannot erase the current plate from the chip.
 */
function getCurrentSlicingPlate(job: SlicingJob): SlicingPlateProgress | null {
  let current: SlicingPlateProgress | null = null

  for (const line of job.output) {
    const text = line?.text?.trim()
    if (!text) continue

    const frame = parseSlicingProgressFrame(text)
    if (frame) {
      if (
        frame.plateIndex != null
        && frame.plateCount != null
        && frame.plateCount > 1
        && frame.plateIndex <= frame.plateCount
      ) {
        current = { index: frame.plateIndex, count: frame.plateCount }
      }
      continue
    }

    if (line.stream !== 'system') continue
    const fallbackPlate = parseFallbackPlateLine(line)
    if (fallbackPlate) {
      const { index, count } = fallbackPlate
      current = index > 0 && count > 1 && index <= count ? { index, count } : null
      continue
    }

    if (!isSlicerHeartbeat(line)) current = null
  }

  return current
}

/** Catalog keys of the API's periodic heartbeat lines (`slicer-contact.ts`). */
const HEARTBEAT_KEYS: ReadonlySet<string> = new Set([
  'slicing.progress.heartbeat',
  'slicing.progress.heartbeat-untracked',
  'slicing.progress.heartbeat-unreachable'
])

/**
 * The plate a fallback slicer's "Slicing plate N of M" line names, by its catalog key and values.
 * A line without catalog text (an older slicer service) is matched by its English instead.
 */
function parseFallbackPlateLine(line: SlicingOutputLine): { index: number; count: number } | null {
  if (line.messageText) {
    if (line.messageText.key !== 'slicing.progress.plate') return null
    const index = Number(line.messageText.params?.index)
    const count = Number(line.messageText.params?.count)
    return Number.isInteger(index) && Number.isInteger(count) ? { index, count } : null
  }
  const english = /^Slicing plate (\d+) of (\d+)$/.exec(line.text.trim())
  return english ? { index: Number(english[1]), count: Number(english[2]) } : null
}

/**
 * Whether a system line is a heartbeat, which must not erase the current plate. Classified by key;
 * the English prefixes are kept only for lines from servers older than catalog text.
 */
function isSlicerHeartbeat(line: SlicingOutputLine): boolean {
  if (line.messageText) return HEARTBEAT_KEYS.has(line.messageText.key)
  const message = line.text.trim()
  return /^Slicing\.\.\. \S+ elapsed$/.test(message)
    || message.startsWith('The slicer service is no longer tracking')
    || message.startsWith('Lost contact with the slicer service')
}

function positiveIntegerOrNull(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  }
  return null
}

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed) return trimmed
  }
  return null
}

function firstFiniteNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return null
}

function normalizeProgressPercent(value: number | null): number | null {
  if (value == null) return null
  return Math.max(0, Math.min(100, value))
}

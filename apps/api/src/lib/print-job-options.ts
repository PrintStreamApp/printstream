/**
 * The codec for `PrintJob.printOptionsJson` and `PrintJob.skippedInstanceIdsJson`: what a
 * print was started with (its options and the objects left out), and how a
 * re-print gets it back.
 *
 * Owns BOTH directions in one module on purpose. The jobs DTO (what the print dialog
 * restores from) and `reprintJobFromRow` (what an override-less `POST /jobs/:id/reprint`
 * dispatches) both ask this module what a row recorded. When they each derived it, they
 * disagreed: the API guessed `'on'` while the browser applied a different fallback, so
 * a print could come back one way through the dialog and another way through the API.
 *
 * Contract: `readRecordedPrintStartOptions` returns only what is actually KNOWN about a row,
 * so a caller can tell "recorded as off" from "never recorded" and fall back for itself
 * (the schema default on each side). It never
 * invents a value to fill the gap; inventing one is what issue #97 was.
 */
import { printStartOptionSelectionSchema, renderText, zodErrorText } from '@printstream/shared'
import type { PrintStartOptionSelection } from '@printstream/shared'
import { z } from 'zod'

/**
 * What a `PrintJob` row records about its print-start options. A field is ABSENT when the
 * row never captured it, which is not the same as a field recorded at its default value.
 */
export type RecordedPrintStartOptions = Partial<PrintStartOptionSelection>

/**
 * The subset of a `PrintJob` row this module reads. Both columns are optional so the legacy
 * jobs query (a raw SQL fallback that selects neither) still satisfies it.
 */
export interface RecordedPrintStartOptionsRow {
  printOptionsJson?: string | null
  /** Legacy tri-state-collapsed-to-Boolean bed leveling. See {@link readRecordedPrintStartOptions}. */
  bedLevel?: boolean | null
}

/**
 * Serialize the user's selection for storage. Takes the SELECTION, never the values
 * `normalizePrintStartOptionsForPrinter` produced: that function clamps to the target
 * printer (`'auto'` -> `'on'` where auto is unsupported) and overwrites
 * `vibrationCompensation`/`filamentDynamicsCalibration` with the Studio defaults outright,
 * so recording its output would store choices the user never made and would re-break Auto
 * the moment a re-print retargets a printer that does support it.
 *
 * Returns null for a missing selection so the column stays null rather than holding `"null"`.
 */
export function serializeRecordedPrintStartOptions(
  options: PrintStartOptionSelection | null | undefined
): string | null {
  return options ? JSON.stringify(printStartOptionSelectionSchema.parse(options)) : null
}

/**
 * Read back what a row knows about how its print was started, or null when it knows nothing.
 *
 * Two sources, newest first:
 *
 * 1. `printOptionsJson`: the full selection. Unparseable or schema-invalid JSON is treated
 *    as absent rather than throwing: a re-print falling back is far better than a history
 *    page that 500s on one bad row.
 * 2. The legacy `bedLevel` Boolean, for rows written before the column existed. Only
 *    `false` survives that conversion, and this is the subtle part: `false` means the user
 *    definitely chose Off, but `true` was written by `bedLevel !== 'off'` and so means
 *    "On OR Auto" with no way to tell which. Reporting the ambiguous case as `'on'` is
 *    exactly the guess that made re-printing an Auto job come back as On, so it is reported
 *    as UNKNOWN and the caller's own fallback applies. That costs nothing on the API path
 *    (`printFromLibrarySchema` already defaults `bedLevel` to `'on'`, so an override-less
 *    re-print of a legacy row dispatches identically to before) and gains the dialog the
 *    ability to reach Auto again.
 */
export function readRecordedPrintStartOptions(
  row: RecordedPrintStartOptionsRow
): RecordedPrintStartOptions | null {
  const recorded = parseRecordedPrintStartOptions(row.printOptionsJson)
  if (recorded) return recorded
  return row.bedLevel === false ? { bedLevel: 'off' } : null
}

function parseRecordedPrintStartOptions(json: string | null | undefined): RecordedPrintStartOptions | null {
  if (!json) return null
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return warnUnreadableRecordedOptions('invalid JSON')
  }
  const parsed = printStartOptionSelectionSchema.safeParse(raw)
  return parsed.success ? parsed.data : warnUnreadableRecordedOptions(renderText('en-US', zodErrorText(parsed.error)))
}

/**
 * A row we wrote ourselves from a validated selection should always read back, so a failure
 * here is either a corrupted column or an incompatible change to
 * `printStartOptionSelectionSchema`, and the latter would silently un-fix issue #97 for every
 * row already recorded. Degrading to "unknown" is still the right RUNTIME behavior (a re-print
 * that falls back beats a history page that 500s on one bad row), so this logs and continues.
 * Safe to log: the column holds print-start enums, never a secret.
 */
function warnUnreadableRecordedOptions(reason: string): null {
  console.warn(`[print-job-options] ignoring unreadable PrintJob.printOptionsJson: ${reason}`)
  return null
}

/**
 * The subset of a `PrintJob` row the skipped-objects codec reads. Optional so the legacy jobs
 * query (raw SQL that predates the column) still satisfies it.
 */
export interface RecordedSkippedInstancesRow {
  skippedInstanceIdsJson?: string | null
}

/**
 * Serialize the instance `identify_id`s a print skipped at start (the dispatcher's resolved
 * union of the request's `skipObjects` and `skipInstances`). Null when nothing was skipped, so
 * "every object printed" and "never recorded" both read back as no selection.
 */
export function serializeRecordedSkippedInstances(identifyIds: readonly number[] | null | undefined): string | null {
  if (!identifyIds || identifyIds.length === 0) return null
  return JSON.stringify([...new Set(identifyIds)])
}

/**
 * Read back the instance `identify_id`s a print skipped at start, or null when it skipped none
 * or the row never recorded any. The ids name placements in THIS job's file and plate, so a
 * caller restoring them onto another plate must drop them.
 *
 * Like the options above, an unreadable value degrades to null (print everything) rather than
 * failing the history page or the re-print.
 */
export function readRecordedSkippedInstances(row: RecordedSkippedInstancesRow): number[] | null {
  const json = row.skippedInstanceIdsJson
  if (!json) return null
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return warnUnreadableSkippedInstances('invalid JSON')
  }
  const parsed = recordedSkippedInstancesSchema.safeParse(raw)
  if (!parsed.success) return warnUnreadableSkippedInstances(renderText('en-US', zodErrorText(parsed.error)))
  return parsed.data.length > 0 ? parsed.data : null
}

const recordedSkippedInstancesSchema = z.array(z.number().int().positive())

/** See {@link warnUnreadableRecordedOptions}; the column holds object ids, never a secret. */
function warnUnreadableSkippedInstances(reason: string): null {
  console.warn(`[print-job-options] ignoring unreadable PrintJob.skippedInstanceIdsJson: ${reason}`)
  return null
}

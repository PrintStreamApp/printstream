/**
 * Which slice failures belong to one plate, and what to say about them.
 *
 * The engine slices plates one after the other and quits at the first that fails, so one bad plate
 * would cost every plate after it. A failure of the plate's own is therefore kept and the next plate
 * is sliced, as BambuStudio's "Slice all" does. Anything else (a preset that does not fit the
 * printer, a file that cannot be read, a full disk) would meet every plate alike, so it ends the slice.
 */
import { renderText, type LocalizedText, type SlicePlateFailure } from '@printstream/shared'
import { resolveCliReturnCode } from './cli-exit-codes.js'
import { SliceFailure } from './slice-failure.js'

/** `CLI_*` codes (`Utils.hpp`) the engine records with a plate number: from its checks of a plate up to its toolpaths. */
const FIRST_PLATE_RETURN_CODE = -50
const LAST_PLATE_RETURN_CODE = -105
/** The slice cache's codes, inside that range but about the disk. */
const FIRST_CACHE_RETURN_CODE = -53
const LAST_CACHE_RETURN_CODE = -57

/** Serialized size the kept failures may take: they travel in a response header (`engine-warnings.ts`). */
const MAX_FAILURES_JSON_BYTES = 2_000
const MAX_REASON_LENGTH = 300

/** Whether a failed run failed on the plate it was slicing. `output` is the run's console text. */
export function failedOnItsPlate(output: string, exitCode: number | null): boolean {
  const code = resolveCliReturnCode(output, exitCode)
  if (code === null || code > FIRST_PLATE_RETURN_CODE || code < LAST_PLATE_RETURN_CODE) return false
  return code > FIRST_CACHE_RETURN_CODE || code < LAST_CACHE_RETURN_CODE
}

/** Whether slicing can go on with the next plate after `error`. */
export function isPlateFailure(error: unknown): error is SliceFailure {
  return error instanceof SliceFailure && error.isPlateFailure
}

/**
 * The reason without what only makes sense for a whole slice: the exit code, and an engine line that
 * says no more than which plate it was ("plate 1: found gcode unprintable! ...").
 */
export function plateFailureReason(failure: LocalizedText): LocalizedText {
  const nested = (name: string): LocalizedText | null => {
    const value = failure.params?.[name]
    return typeof value === 'object' && value !== null && 'key' in value ? value as LocalizedText : null
  }
  if (failure.key === 'slicer.cli-exit.exited-explained') return nested('detail') ?? failure
  if (failure.key !== 'slicer.cli-exit.with-engine-line') return failure

  const message = nested('message')
  if (!message) return failure
  const reason = plateFailureReason(message)
  const saysOnlyThePlate = /^plate \d+\s*:/i.test(String(failure.params?.engine ?? ''))
  // Without an explanation of ours the engine's line is all there is.
  if (saysOnlyThePlate && reason !== message) return reason
  return { ...failure, params: { ...failure.params, message: reason } }
}

/**
 * The failures as the result carries them. Every failed plate is named; once the reasons would not
 * fit the response header, the rest come without one.
 */
export function boundPlateFailures(failures: ReadonlyArray<{ plate: number; reason: LocalizedText }>): SlicePlateFailure[] {
  let bytes = 0
  return failures.map(({ plate, reason }) => {
    const full = { plate, text: renderText('en-US', reason).slice(0, MAX_REASON_LENGTH), message: reason }
    bytes += Buffer.byteLength(JSON.stringify(full), 'utf8')
    return bytes <= MAX_FAILURES_JSON_BYTES ? full : { plate }
  })
}

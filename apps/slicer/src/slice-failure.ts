/**
 * A slice failure the slicer service words itself, as catalog text.
 *
 * The slice route answers a failed slice with its English `error`, which the API's retry rule and
 * older APIs read, and with the same sentence as `errorText` (a catalog key and its values), which
 * the API stores beside the English so the web shows it in the reader's language. Text that comes
 * from the engine itself (stage names, its own error lines, preset names) travels inside the values
 * as written.
 */
import { renderText, type LocalizedText } from '@printstream/shared'

/** A refusal or failure PrintStream words, carrying its catalog text; `message` is its English. */
export class SliceFailure extends Error {
  /** The catalog text this failure was built from. */
  readonly text: LocalizedText
  /** The failure is one plate's own, so the other plates can still be sliced (`plate-failure.ts`). */
  readonly isPlateFailure: boolean

  constructor(text: LocalizedText, options: { isPlateFailure?: boolean } = {}) {
    // Rendered once here rather than through an installed renderer, so the English never depends
    // on which module loaded first.
    super(renderText('en-US', text))
    this.name = 'SliceFailure'
    this.text = text
    this.isPlateFailure = options.isPlateFailure === true
  }
}

/** The response body fields for a failed slice. */
export interface SliceFailureBody {
  /** English, for the API's logs and retry rule and for older APIs. */
  error: string
  /** The same sentence as catalog text, when PrintStream worded it. */
  errorText?: LocalizedText
}

/**
 * The `error` and `errorText` to answer with for a caught slice error: a {@link SliceFailure}'s text
 * and English, an ordinary error's English alone (from code that has no catalog text, or the
 * engine's own words), or `fallback` when the error carries no message at all.
 */
export function sliceFailureBody(error: unknown, fallback: LocalizedText): SliceFailureBody {
  if (error instanceof SliceFailure) return { error: error.message, errorText: error.text }
  const message = error instanceof Error ? error.message : ''
  if (message) return { error: message }
  return { error: renderText('en-US', fallback), errorText: fallback }
}

/** The body for a refusal the route words before slicing: its English and its catalog text. */
export function sliceRefusalBody(value: LocalizedText): SliceFailureBody {
  return { error: renderText('en-US', value), errorText: value }
}

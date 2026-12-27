/**
 * What the user has to know about how a slice was made, such as a rack whose hotends could not be
 * read. A progress line is gone a moment later, so these also go onto the result
 * (`SlicingMetadata.notices`), where they are stored and shown beside the engine's warnings.
 */
import { renderText, type LocalizedText, type SliceNotice, type SlicingOutputLine } from '@printstream/shared'
import { appendStatusLine } from './slice-output.js'

/** Say it in the progress now, and keep it for the result. */
export function appendNotice(outputLines: SlicingOutputLine[], notices: SliceNotice[], message: LocalizedText): void {
  appendStatusLine(outputLines, message)
  keepNotice(notices, message)
}

/** Keep it for the result only: something that is true once the slice is done. */
export function keepNotice(notices: SliceNotice[], message: LocalizedText): void {
  notices.push({ text: renderText('en-US', message), message })
}

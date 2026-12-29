/**
 * Web Worker that reads one plate's G-code and builds its beads off the main thread.
 *
 * A large plate takes 4 to 11 seconds on a phone, which used to freeze the whole page. One worker
 * serves one load: `gcodePreviewClient.ts` ends it afterwards, which also gives back the working
 * memory the parse needs (several times the size of its result).
 *
 * This module owns the message shapes; the client imports them.
 */
/// <reference lib="webworker" />
import type { LocalizedText } from '@printstream/shared'
import { errorWire, text } from '../../../localization/textError'
import { arrayBuffersOf, prepareGcodePreview, type GcodePreviewData } from './gcodePreviewData'

/** Client -> worker, once. `gcode` is transferred, so the client sends bytes nobody else holds. */
export interface GcodePreviewRequest {
  gcode: Uint8Array
}

/** Worker -> client: `ready` once the module has loaded, then exactly one answer. */
export type GcodePreviewResponse =
  | { kind: 'ready' }
  | { kind: 'result'; data: GcodePreviewData }
  /** `error` is the message for logs; `text`, when present, is what the page shows. */
  | { kind: 'error'; error: string; text?: LocalizedText }

const ctx = self as unknown as DedicatedWorkerGlobalScope

ctx.onmessage = (event: MessageEvent<GcodePreviewRequest>) => {
  try {
    const data = prepareGcodePreview(event.data.gcode)
    ctx.postMessage(
      { kind: 'result', data } satisfies GcodePreviewResponse,
      [...arrayBuffersOf(data)]
    )
  } catch (error) {
    // Plain fields: an Error's attached catalog text would not survive the structured clone.
    const wire = errorWire(error, text('editor.preview.load-failed'))
    ctx.postMessage({ kind: 'error', error: wire.message, text: wire.text } satisfies GcodePreviewResponse)
  }
}

// Last, once the handler above can take a request: the client's only proof that this module ran.
ctx.postMessage({ kind: 'ready' } satisfies GcodePreviewResponse)

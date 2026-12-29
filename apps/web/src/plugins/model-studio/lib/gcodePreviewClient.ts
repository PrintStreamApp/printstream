/**
 * Main-thread client for `gcodePreviewWorker.ts`: reads a plate's G-code without freezing the page.
 *
 * Follows `meshSimplifyClient.ts`: one worker per load, ended as soon as it settles, so switching
 * plates stops obsolete work at once. A worker that never starts (a module graph that fails to
 * load, a webview that never runs it) falls back to the same code on the main thread, a freeze
 * being better than no preview. A failure AFTER it started is the file's or the device's, and
 * repeating it on the main thread would freeze the page on the way to the same error.
 */
import { errorFromWire } from '../../../localization/textError'
import { prepareGcodePreview, type GcodePreviewData } from './gcodePreviewData'
import type { GcodePreviewRequest, GcodePreviewResponse } from './gcodePreviewWorker'

/** How long the worker's module has to load before the main thread takes over. */
const WORKER_START_TIMEOUT_MS = 10_000

/** The worker never ran, so the bytes are still here to be read on the main thread. */
class WorkerNotStartedError extends Error {}

/**
 * Read plate G-code and build what the preview draws.
 *
 * @param gcode the file's bytes. They are handed over to the worker and unusable afterwards, so a
 *   caller that needs them again passes a copy.
 * @param signal aborts the work; the promise then rejects with the signal's reason.
 */
export async function loadGcodePreview(
  gcode: Uint8Array,
  signal?: AbortSignal
): Promise<GcodePreviewData> {
  signal?.throwIfAborted()
  // Quiet: tests and exotic embedders have no Worker, and nothing went wrong.
  if (typeof Worker === 'undefined') return prepareGcodePreview(gcode)

  try {
    return await prepareInWorker(gcode, signal)
  } catch (error) {
    if (!(error instanceof WorkerNotStartedError)) throw error
    console.warn('[gcodePreview] worker unavailable; reading the G-code on the main thread', error.message)
    return prepareGcodePreview(gcode)
  }
}

/** Run one load in its own worker, ending the worker however it settles. */
async function prepareInWorker(gcode: Uint8Array, signal?: AbortSignal): Promise<GcodePreviewData> {
  let worker: Worker
  try {
    worker = new Worker(new URL('./gcodePreviewWorker.ts', import.meta.url), { type: 'module' })
  } catch (error) {
    throw new WorkerNotStartedError(error instanceof Error ? error.message : String(error))
  }

  let startTimer: ReturnType<typeof setTimeout> | undefined
  let onAbort = () => {}
  try {
    return await new Promise<GcodePreviewData>((resolve, reject) => {
      let started = false
      onAbort = () => reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
      signal?.addEventListener('abort', onAbort, { once: true })
      startTimer = setTimeout(() => reject(new WorkerNotStartedError('it did not start in time')), WORKER_START_TIMEOUT_MS)

      worker.onerror = (event) => {
        const reason = event.message || 'the worker failed'
        reject(started ? new Error(reason) : new WorkerNotStartedError(reason))
      }
      // The answer arrived but could not be unpacked. Nothing else would ever settle the load.
      worker.onmessageerror = () => reject(new Error("the worker's answer could not be read"))
      worker.onmessage = (event: MessageEvent<GcodePreviewResponse>) => {
        const message = event.data
        if (message.kind === 'ready') {
          started = true
          clearTimeout(startTimer)
          worker.postMessage({ gcode } satisfies GcodePreviewRequest, [gcode.buffer as ArrayBuffer])
        } else if (message.kind === 'result') {
          resolve(message.data)
        } else {
          reject(errorFromWire({ message: message.error, text: message.text }, (reason) => new Error(reason)))
        }
      }
    })
  } finally {
    clearTimeout(startTimer)
    signal?.removeEventListener('abort', onAbort)
    worker.terminate()
  }
}

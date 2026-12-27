/**
 * Main-thread client for the colour palette worker.
 *
 * Each request owns one worker, so a newer request (or closing the dialog) ends the obsolete work
 * at once by ending its worker. Where no worker can be started the same code runs on the main
 * thread, as for the plugin's other workers. Neither an abort nor a failure of the work itself falls
 * back: the first means the result is no longer wanted, the second would only fail again, slowly.
 */
import { computeSourceColorPalette, type SourceColorModel, type SourceColorPalette,
  type SourceColorPaletteSettings } from './sourceColorPalette'
import type { SourceColorPaletteWorkerRequest, SourceColorPaletteWorkerResponse } from './sourceColorPaletteWorker'

let nextRequestId = 1

const cancelled = () => new DOMException('The palette is no longer needed.', 'AbortError')

/** The work itself failed, which doing it again on the page would only repeat, slowly. */
class SourceColorPaletteError extends Error {}

/** The worker never got as far as running, so nothing has been tried yet. */
class SourceColorWorkerUnavailableError extends Error {}

/** Work out a palette off the page's thread, settling on a result, an abort, or a failure. */
export async function requestSourceColorPalette(
  model: SourceColorModel,
  settings: SourceColorPaletteSettings,
  signal?: AbortSignal
): Promise<SourceColorPalette> {
  if (signal?.aborted) throw cancelled()
  if (typeof Worker === 'undefined') return computeSourceColorPalette(model, settings)

  try {
    return await runInWorker(model, settings, signal)
  } catch (error) {
    if (!(error instanceof SourceColorWorkerUnavailableError)) throw error
    console.warn('[sourceColorPalette] worker unavailable; using main-thread fallback', error.message)
    return computeSourceColorPalette(model, settings)
  }
}

/** Run one request in a worker of its own, which ends with it however it ends. */
async function runInWorker(
  model: SourceColorModel,
  settings: SourceColorPaletteSettings,
  signal: AbortSignal | undefined
): Promise<SourceColorPalette> {
  let worker: Worker
  try {
    worker = new Worker(new URL('./sourceColorPaletteWorker.ts', import.meta.url), { type: 'module' })
  } catch (error) {
    throw new SourceColorWorkerUnavailableError(error instanceof Error ? error.message : String(error))
  }

  const id = nextRequestId++
  let hasStarted = false
  try {
    return await new Promise<SourceColorPalette>((resolve, reject) => {
      const abort = () => reject(cancelled())
      signal?.addEventListener('abort', abort, { once: true })
      worker.onerror = (event) => {
        reject(hasStarted ? new SourceColorPaletteError(event.message) : new SourceColorWorkerUnavailableError(event.message))
      }
      worker.onmessage = (event: MessageEvent<SourceColorPaletteWorkerResponse>) => {
        const response = event.data
        if (response.kind === 'ready') {
          hasStarted = true
          // Copied, not handed over: the dialog keeps the model for its preview and for the next request.
          worker.postMessage({ id, model, settings } satisfies SourceColorPaletteWorkerRequest)
          return
        }
        if (response.id !== id) return
        if (response.kind === 'error') reject(new SourceColorPaletteError(response.message))
        else resolve(response.palette)
      }
    })
  } finally {
    worker.terminate()
  }
}

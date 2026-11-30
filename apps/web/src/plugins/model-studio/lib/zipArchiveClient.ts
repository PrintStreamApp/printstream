/**
 * Main-thread client for `zipArchiveWorker.ts`, whole-archive zip/unzip that ALWAYS settles.
 *
 * Owns the contract the archive read/write paths rely on: every call ends in resolved bytes or a
 * thrown error, bounded in time. The previous approach (fflate's async API on the main thread)
 * could wedge without erroring under CPU starvation, which left the editor on "Loading plates…"
 * forever with no error state and a pile of leaked per-entry workers. Here each operation gets one
 * dedicated worker, a size-scaled deadline, and `terminate()` in a `finally`, a wedged worker is
 * killed, not leaked.
 *
 * Failure semantics, two distinct classes:
 *  - DATA errors (corrupt zip, bad entry) reject with the codec's message and are NOT retried on
 *    the main thread, the same bytes would just fail again.
 *  - MECHANISM failures (no `Worker` global, the worker module failing to load, the deadline
 *    expiring) fall back to fflate's synchronous codec on the main thread: a brief freeze beats an
 *    open or save that never settles. Node tests take this path by design (no `Worker` there), so
 *    the fallback only warns when a worker was actually attempted.
 */
import { zipSync } from 'fflate'
import { boundedUnzipArchive, type ZipInflationLimits } from './boundedZipArchive'
import type { ZipArchiveRequest, ZipArchiveResponse, ZipCompressionLevel } from './zipArchiveWorker'
import { errorFromWire, errorWire, text, withText } from '../../../localization/textError'

/** Browser-wide defaults for archives held completely in memory. */
export const CLIENT_ZIP_INFLATION_LIMITS: ZipInflationLimits = {
  maxEntries: 4_096,
  maxEntryBytes: 256 * 1024 * 1024,
  maxInflatedBytes: 512 * 1024 * 1024
}

/** Floor of the per-operation deadline, so tiny archives still absorb worker spawn + queue time. */
export const ZIP_ARCHIVE_BASE_DEADLINE_MS = 30_000

/**
 * Deadline for one worker operation, scaled by payload size: the base plus ~1ms per KB (≈1MB/s of
 * assumed codec throughput: generous even for a weak machine, while still bounding a wedged
 * worker to minutes rather than forever).
 */
export function zipArchiveDeadlineMs(byteLength: number): number {
  return ZIP_ARCHIVE_BASE_DEADLINE_MS + Math.ceil(byteLength / 1024)
}

/** A data-level codec failure reported by the worker; never retried on the main thread. */
class ZipArchiveDataError extends Error {}

/** Thrown when this environment has no `Worker` at all (node tests, exotic embedders). */
class WorkerUnavailableError extends Error {
  constructor() {
    super('Worker is unavailable in this environment')
  }
}

/**
 * Run one request on a fresh dedicated worker. The worker is terminated in `finally`, including
 * on deadline expiry, so no code path can leak it. Inputs are posted WITHOUT a transfer list
 * (structured clone): zip entries can be views into a live open archive, and detaching those
 * buffers would corrupt the project they came from.
 */
async function runViaWorker(
  request: ZipArchiveRequest,
  deadlineMs: number,
  signal?: AbortSignal
): Promise<ZipArchiveResponse & { ok: true }> {
  signal?.throwIfAborted()
  if (typeof Worker === 'undefined') throw new WorkerUnavailableError()
  const worker = new Worker(new URL('./zipArchiveWorker.ts', import.meta.url), { type: 'module' })
  try {
    const response = await new Promise<ZipArchiveResponse>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        cleanup()
        reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(withText(new Error(), text('editor.archive.worker-stalled', { deadline: deadlineMs })))
      }, deadlineMs)
      worker.onmessage = (event: MessageEvent<ZipArchiveResponse>) => {
        cleanup()
        resolve(event.data)
      }
      worker.onerror = (event) => {
        cleanup()
        // The browser's own description, when it gives one, is passed through as it is.
        reject(event.message ? new Error(event.message) : withText(new Error(), text('editor.archive.worker-failed')))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) {
        onAbort()
        return
      }
      worker.postMessage(request)
    })
    if (!response.ok) throw errorFromWire({ message: response.error, text: response.text }, (message) => new ZipArchiveDataError(message))
    return response
  } finally {
    worker.terminate()
  }
}

/**
 * The failure as a plain `Error`, so callers never depend on this module's private classes, keeping
 * any catalog text the original carried (its message renders in the shown language).
 */
function plainError(error: unknown): Error {
  return errorFromWire(errorWire(error, String(error)), (message) => new Error(message))
}

function shouldFallBack(error: unknown): boolean {
  if (error instanceof ZipArchiveDataError) return false
  // Expected in worker-less environments; warn only when a real worker was attempted and failed,
  // so the operational signal is not buried under one line per node test.
  if (!(error instanceof WorkerUnavailableError)) {
    console.warn('[zipArchive] worker unavailable or stalled; using main-thread fallback', error)
  }
  return true
}

/** Inflate a whole zip archive to its entries, off the main thread when workers are available. */
export async function unzipArchiveBytes(
  bytes: Uint8Array,
  limits: ZipInflationLimits = CLIENT_ZIP_INFLATION_LIMITS
): Promise<Record<string, Uint8Array>> {
  try {
    const response = await runViaWorker({ op: 'unzip', bytes, limits }, zipArchiveDeadlineMs(bytes.byteLength))
    if ('entries' in response) return response.entries
    throw new Error('zip archive worker returned the wrong response shape')
  } catch (error) {
    // Retrying a stalled or failed inflate on the UI thread turns an isolated worker failure into
    // a tab-wide freeze. Only environments with no Worker at all take the synchronous path.
    if (!(error instanceof WorkerUnavailableError)) throw plainError(error)
    return boundedUnzipArchive(bytes, limits)
  }
}

/** Deflate entries to a zip archive, off the main thread when workers are available. */
export async function zipArchiveEntries(
  entries: Record<string, Uint8Array>,
  level: ZipCompressionLevel,
  signal?: AbortSignal
): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const totalBytes = Object.values(entries).reduce((sum, entry) => sum + entry.byteLength, 0)
  try {
    const response = await runViaWorker({ op: 'zip', entries, level }, zipArchiveDeadlineMs(totalBytes), signal)
    if ('bytes' in response) return response.bytes
    throw new Error('zip archive worker returned the wrong response shape')
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && error.name === 'AbortError') throw error
    if (!shouldFallBack(error)) throw plainError(error)
    return zipSync(entries, { level })
  }
}

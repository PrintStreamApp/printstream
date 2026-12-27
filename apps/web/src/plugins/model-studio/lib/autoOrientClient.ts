/**
 * Main-thread client for the Auto-orient worker.
 *
 * Each run owns one worker and ends it when the answers arrive, like the simplify client: scoring
 * a million triangles takes seconds, and a page that froze for that long would look broken.
 * Worker-less environments (tests, a browser that refuses module workers) run the same code on the
 * main thread. A worker that starts and then fails is NOT retried there: the failure is in the
 * data, and repeating it on the main thread could only freeze the page before failing again.
 */
import { orientPrintedParts, type AutoOrientAnswer } from './autoOrientJob'
import type { AutoOrientJob, AutoOrientWorkerRequest, AutoOrientWorkerResponse } from './autoOrientWorker'

/** How long a worker may take to report that it loaded before the run falls back. */
const WORKER_START_TIMEOUT_MS = 10_000

let nextRequestId = 1

/** The worker loaded and then failed on this input. */
class AutoOrientDataError extends Error {}

/** Every buffer the request carries, so they can be moved to the worker instead of copied. */
function transferableBuffers(jobs: ReadonlyArray<AutoOrientJob>): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const job of jobs) {
    for (const part of job.parts) {
      buffers.add(part.positions.buffer as ArrayBuffer)
      if (part.index) buffers.add(part.index.buffer as ArrayBuffer)
    }
  }
  return [...buffers]
}

/** Run one request on a started worker and settle with its answers. */
function runOnWorker(worker: Worker, jobs: AutoOrientJob[]): Promise<Array<AutoOrientAnswer | null>> {
  const id = nextRequestId++
  return new Promise((resolve, reject) => {
    let ready = false
    const startTimeout = setTimeout(() => {
      if (!ready) reject(new Error('The Auto-orient worker did not start'))
    }, WORKER_START_TIMEOUT_MS)

    worker.onerror = (event) => {
      clearTimeout(startTimeout)
      const failure = event.message || 'The Auto-orient worker failed'
      reject(ready ? new AutoOrientDataError(failure) : new Error(failure))
    }
    worker.onmessage = (event: MessageEvent<AutoOrientWorkerResponse>) => {
      const response = event.data
      if (response.kind === 'ready') {
        ready = true
        clearTimeout(startTimeout)
        const request: AutoOrientWorkerRequest = { id, jobs }
        worker.postMessage(request, transferableBuffers(jobs))
        return
      }
      if (!ready || response.id !== id) return
      if (response.kind === 'error') reject(new AutoOrientDataError(response.message))
      else resolve(response.answers)
    }
  })
}

/**
 * Choose an orientation for each job's object, in order; null for one with no printed faces.
 *
 * The jobs must own their buffers: they are transferred to the worker and are unusable
 * afterwards. Rejects when the computation itself fails.
 */
export async function orientObjects(jobs: AutoOrientJob[]): Promise<Array<AutoOrientAnswer | null>> {
  const onMainThread = () => jobs.map((job) => orientPrintedParts(job.parts, job.options))
  if (typeof Worker === 'undefined') return onMainThread()

  let worker: Worker
  try {
    worker = new Worker(new URL('./autoOrientWorker.ts', import.meta.url), { type: 'module' })
  } catch (error) {
    console.warn('[autoOrient] worker unavailable; using main-thread fallback', error)
    return onMainThread()
  }

  try {
    return await runOnWorker(worker, jobs)
  } catch (error) {
    if (error instanceof AutoOrientDataError) throw error
    // The worker never took the request, so the buffers were not transferred and are still ours.
    console.warn('[autoOrient] worker did not start; using main-thread fallback', error)
    return onMainThread()
  } finally {
    worker.terminate()
  }
}

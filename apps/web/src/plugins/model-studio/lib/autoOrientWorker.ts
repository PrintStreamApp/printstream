/** Dedicated worker entry for Auto-orient: scores each object's orientation off the main thread. */
import type { AutoOrientOptions } from './autoOrient'
import { orientPrintedParts, type AutoOrientAnswer } from './autoOrientJob'
import type { OrientPart } from './autoOrientMesh'

/** One object to orient: its printed parts and the settings that apply to it. */
export interface AutoOrientJob {
  parts: OrientPart[]
  options: AutoOrientOptions
}

export type AutoOrientWorkerRequest = {
  id: number
  jobs: AutoOrientJob[]
}

export type AutoOrientWorkerResponse =
  | { kind: 'ready' }
  /** One answer per job, in order; null for an object with no faces. */
  | { kind: 'result'; id: number; answers: Array<AutoOrientAnswer | null> }
  /** `message` is for logs only: the page shows its own text for a failed Auto-orient. */
  | { kind: 'error'; id: number; message: string }

self.postMessage({ kind: 'ready' } satisfies AutoOrientWorkerResponse)
self.onmessage = (event: MessageEvent<AutoOrientWorkerRequest>) => {
  const { id, jobs } = event.data
  try {
    const answers = jobs.map((job) => orientPrintedParts(job.parts, job.options))
    self.postMessage({ kind: 'result', id, answers } satisfies AutoOrientWorkerResponse)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    self.postMessage({ kind: 'error', id, message } satisfies AutoOrientWorkerResponse)
  }
}

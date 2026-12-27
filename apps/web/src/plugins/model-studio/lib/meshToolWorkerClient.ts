/**
 * Main-thread side of the mesh tool worker: starts it, hands it one run at a time, and deals with
 * it being slow, broken or no longer wanted.
 *
 * What to run is the callers' business (`meshBooleanClient.ts`, `paintReprojectClient.ts`). Each
 * gives the same work twice: as a message for the worker, and as a call for this thread, used when
 * the worker MECHANISM is unavailable, so worker problems degrade to a brief freeze rather than a
 * tool that does nothing.
 *
 * Three things it does NOT copy from `meshParseClient`, each for a reason:
 *
 *  - **One worker, not a pool, and one run at a time.** These are single user actions; a pool would
 *    only hold idle workers with the ~7MB `three` + `three-bvh-csg` module graph resident. A second
 *    run waits its turn instead of sharing the worker, because stopping a run means ending the
 *    worker it is on, and that must never take another run with it.
 *  - **Created on first use and kept.** The graph is heavy enough that building it per run would put
 *    the load cost back into the operation it exists to speed up, and cheap enough to keep for a
 *    session that has used one of these tools.
 *  - **A DATA failure is never retried.** The fallback is the very code the worker ran, so a retry
 *    buys the identical message at the price of the freeze. Only a mechanism failure falls back,
 *    which is also the path every node test takes (no `Worker` there).
 *
 * Counterpart: `meshToolWorker.ts`, which owns the message shapes imported below.
 */
import type { MeshBooleanProgressListener } from './meshBooleanCore'
import { MeshBooleanOpenOperandError } from './meshBooleanCore'
import { MeshToolCancelledError, MeshToolDataError } from './meshToolErrors'
import type { MeshToolJob, MeshToolRequest, MeshToolResponse, PaintSourceWire } from './meshToolWorker'
import type { PaintReprojection, PaintSource } from './paintReproject'
import { errorFromWire } from '../../../localization/textError'

/**
 * How long a freshly built worker has to report ready before workers are abandoned for the session.
 *
 * Sized so a FALSE abandonment is impossible rather than to fail fast: a healthy worker answers in
 * well under a second even in dev (where `three` and `three-bvh-csg` load as unbundled chunks),
 * while a broken environment pays this once for the whole session instead of once per run.
 */
export const MESH_TOOL_WORKER_READY_TIMEOUT_MS = 8_000

/** Floor of a run's deadline, absorbing dispatch jitter on a loaded machine. */
export const MESH_TOOL_BASE_DEADLINE_MS = 60_000

/**
 * Deadline for one run, scaled by total input size: the base plus ~2ms per KB.
 *
 * Deliberately far above measured cost, because the only thing it must catch is a worker that has
 * stopped making progress. CSG is superlinear in triangle count and a boolean over two dense models
 * is legitimately slow, so a tight deadline here would abandon working runs and then repeat them on
 * the main thread, which is the freeze this module exists to avoid.
 */
export function meshToolDeadlineMs(byteLength: number): number {
  return MESH_TOOL_BASE_DEADLINE_MS + Math.ceil(byteLength / 1024) * 2
}

/** What the caller of a run may ask for. */
export interface MeshToolRunOptions {
  onProgress?: MeshBooleanProgressListener
  /** Aborting stops the run; it then rejects with `MeshToolCancelledError`, at once. */
  signal?: AbortSignal
}

/** One run, as work for the worker and as the same work for this thread. */
export interface MeshToolRun extends MeshToolRunOptions {
  /** Builds the message and lists its buffers. Called when the run's turn comes, so a waiting run holds no copies. */
  message: () => { job: MeshToolJob; transfer: ArrayBuffer[] }
  /** Size of the input in bytes, for the deadline. */
  byteLength: number
  onMainThread: () => Promise<PaintReprojection> | PaintReprojection
}

/**
 * A COPY of a soup's buffer, never the caller's own: posting transfers the buffer, which would
 * detach the live scene geometry the soup was collected from.
 */
export function transferableCopy(soup: Float32Array): ArrayBuffer {
  return soup.slice().buffer as ArrayBuffer
}

/** Paint sources as the worker takes them. */
export function paintSourcesForWorker(sources: readonly PaintSource[]): PaintSourceWire[] {
  return sources.map(({ soup, paint, filamentId }) => ({ soup: transferableCopy(soup), paint, filamentId }))
}

/** The run the worker is on. */
interface ActiveRun {
  id: number
  resolve: (result: PaintReprojection) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  onProgress?: MeshBooleanProgressListener
}

let worker: Worker | null = null
let workerReady: Promise<void> | null = null
let signalReady: (() => void) | null = null
/** Rejects the readiness promise from OUTSIDE its executor, so retiring cannot strand an awaiter. */
let failReady: ((error: Error) => void) | null = null
/** Non-null once workers are out of the picture for good; also the reason, logged once. */
let unavailableReason: string | null = null
/** False until a `Worker` is actually constructed, so worker-less environments stay quiet. */
let workerWasAttempted = false
let nextRequestId = 1
let active: ActiveRun | null = null
/** Settles when the last queued run has ended, whichever way. The next one starts after it. */
let queueTail: Promise<void> = Promise.resolve()

/**
 * Give up on the worker for the rest of the session; what was on it moves to the main thread.
 *
 * For MECHANISM failures only -- it could not be constructed, it errored, it never reported ready.
 * A worker that has run is not retired for being SLOW: see {@link abandon}.
 */
function retire(reason: string): void {
  if (!unavailableReason) {
    unavailableReason = reason
    if (workerWasAttempted) {
      console.warn(`[meshTool] ${reason}; working on the main thread for the rest of this session`)
    }
  }
  teardown(new Error(reason))
}

/**
 * Drop the worker and the run on it, but keep using workers.
 *
 * A run overrunning its deadline is not proof the worker is broken: the deadline is a guess (60s
 * plus a size term) and CSG cost is superlinear, so a genuinely heavy model can beat it while the
 * worker is working perfectly. Retiring on that turned one slow boolean into a session where EVERY
 * boolean ran on the main thread -- the frozen tab this module exists to prevent, arrived at by the
 * module's own safety valve. The runaway worker is still terminated (its work is unreachable now,
 * and it would keep a core busy), and the next run constructs a fresh one.
 */
function abandon(reason: string): void {
  console.warn(`[meshTool] ${reason}; doing this one on the main thread and retrying the worker next time`)
  teardown(new Error(reason))
}

/** Terminate the worker, settle anyone waiting on it with `reason`, and clear the handles. */
function teardown(reason: Error): void {
  worker?.terminate()
  worker = null
  // Settle before dropping the handles: a run parked on `ensureWorker()` is not `active` yet, and
  // without this it would wait out the readiness timeout instead of moving on the moment the
  // worker died.
  failReady?.(reason)
  failReady = null
  signalReady = null
  workerReady = null
  const run = active
  active = null
  if (!run) return
  clearTimeout(run.timer)
  run.reject(reason)
}

function handleMessage(event: MessageEvent<MeshToolResponse>): void {
  const message = event.data
  if (message.kind === 'ready') {
    signalReady?.()
    signalReady = null
    failReady = null
    return
  }
  const run = active
  if (!run || run.id !== message.id) return
  if (message.kind === 'progress') {
    run.onProgress?.(message.progress)
    return
  }
  active = null
  clearTimeout(run.timer)
  if (message.kind === 'done') {
    run.resolve({ soup: new Float32Array(message.soup), paint: message.paint, coarsened: message.coarsened })
  }
  // Rebuilt rather than forwarded: a structured clone flattens the subclass, and the caller needs
  // the type to know it may name the operand instead of showing a bare message.
  else if (message.kind === 'openOperand') {
    run.reject(new MeshBooleanOpenOperandError(message.operandIndex, message.isRepairable))
  }
  else run.reject(errorFromWire({ message: message.message, text: message.text }, (reason) => new MeshToolDataError(reason)))
}

/** Build the worker (once) and resolve when it has proved it is running. */
function ensureWorker(): Promise<void> {
  if (unavailableReason) return Promise.reject(new Error(unavailableReason))
  if (workerReady) return workerReady
  if (typeof Worker === 'undefined') {
    retire('Workers are unavailable in this environment')
    return Promise.reject(new Error(unavailableReason!))
  }
  workerReady = new Promise<void>((resolve, reject) => {
    signalReady = resolve
    failReady = reject
    try {
      workerWasAttempted = true
      worker = new Worker(new URL('./meshToolWorker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = handleMessage
      worker.onerror = () => retire('The mesh tool worker failed to start')
    } catch {
      retire('The mesh tool worker could not be created')
      return
    }
    const built = worker
    setTimeout(() => {
      // Only for the worker this timer was set for: a cancel can have replaced it since.
      if (signalReady && worker === built) retire('The mesh tool worker never reported ready')
    }, MESH_TOOL_WORKER_READY_TIMEOUT_MS)
  })
  // Whoever is waiting handles the failure; a cancelled run no longer is.
  workerReady.catch(() => undefined)
  return workerReady
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new MeshToolCancelledError()
}

/** `work`, or a `MeshToolCancelledError` the moment the signal aborts, whichever comes first. */
function unlessCancelled<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new MeshToolCancelledError())
    if (signal.aborted) cancel()
    signal.addEventListener('abort', cancel, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

/**
 * Hand a run to a worker that is ready.
 *
 * The engine works in one uninterruptible call, so the only way to stop it is to end the worker it
 * runs on. That is not a failure of the mechanism: the next run builds a fresh worker, and the
 * cancelled one must NOT fall back to the main thread, which would freeze the page on the very work
 * the user just asked to stop.
 */
function runOnWorker(ready: Worker, run: MeshToolRun): Promise<PaintReprojection> {
  const cancel = () => teardown(new MeshToolCancelledError())
  return new Promise<PaintReprojection>((resolve, reject) => {
    const id = nextRequestId++
    const { job, transfer } = run.message()
    active = {
      id,
      resolve,
      reject,
      onProgress: run.onProgress,
      timer: setTimeout(() => {
        if (active?.id === id) abandon('The mesh tool worker overran its deadline')
      }, meshToolDeadlineMs(run.byteLength))
    }
    run.signal?.addEventListener('abort', cancel, { once: true })
    const request: MeshToolRequest = { ...job, id }
    ready.postMessage(request, transfer)
  }).finally(() => {
    run.signal?.removeEventListener('abort', cancel)
  })
}

/** Do one run, once every earlier run has ended. */
async function runInTurn(run: MeshToolRun): Promise<PaintReprojection> {
  const { signal } = run
  throwIfCancelled(signal)
  const ready = await unlessCancelled(ensureWorker().then(() => worker, () => null), signal)
  if (ready) {
    try {
      return await runOnWorker(ready, run)
    } catch (error) {
      if (error instanceof MeshToolDataError || error instanceof MeshToolCancelledError) throw error
      // Anything else is the mechanism or a deadline, both already reported by `retire`/`abandon`.
    }
  }
  // This thread cannot be interrupted once it starts, so a cancel after this only discards the answer.
  throwIfCancelled(signal)
  const result = await run.onMainThread()
  throwIfCancelled(signal)
  return result
}

/** Queue a run. Rejects with `MeshToolCancelledError` as soon as its signal aborts, even while it waits. */
export function runMeshTool(run: MeshToolRun): Promise<PaintReprojection> {
  const outcome = queueTail.then(() => runInTurn(run))
  queueTail = outcome.then(() => undefined, () => undefined)
  return unlessCancelled(outcome, run.signal)
}

/**
 * The mesh tool worker's queue, cancelling and fallback, with a stand-in worker.
 *
 * The client keeps its worker for the session, so the tests run in order and the one that gives up
 * on workers is last.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { MeshToolCancelledError } from './meshToolErrors'
import { runMeshTool, type MeshToolRun } from './meshToolWorkerClient'
import type { MeshToolRequest, MeshToolResponse } from './meshToolWorker'

/** A worker that reports ready when told to, and answers only when a test asks it to. */
class StandInWorker {
  static built: StandInWorker[] = []
  static reportsReady = true
  onmessage: ((event: { data: MeshToolResponse }) => void) | null = null
  onerror: (() => void) | null = null
  readonly requests: MeshToolRequest[] = []
  isTerminated = false

  constructor() {
    StandInWorker.built.push(this)
    if (StandInWorker.reportsReady) setImmediate(() => this.onmessage?.({ data: { kind: 'ready' } }))
  }

  postMessage(request: MeshToolRequest): void { this.requests.push(request) }
  terminate(): void { this.isTerminated = true }

  /** Answer the run it was last given. */
  answer(): void {
    const { id } = this.requests.at(-1)!
    this.onmessage?.({ data: { kind: 'done', id, soup: new Float32Array([id]).buffer as ArrayBuffer, paint: {}, coarsened: false } })
  }
}
;(globalThis as { Worker?: unknown }).Worker = StandInWorker

/** Let everything already queued happen, the worker's report included. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

let mainThreadRuns = 0
function run(signal?: AbortSignal): MeshToolRun {
  return {
    signal,
    byteLength: 0,
    message: () => ({ job: { kind: 'paint', result: new ArrayBuffer(0), sources: [], resultFilamentId: 1 }, transfer: [] }),
    onMainThread: () => {
      mainThreadRuns += 1
      return { soup: new Float32Array(0), paint: {}, coarsened: false }
    }
  }
}

test('a second run waits for the first, and both use one worker', async () => {
  const first = runMeshTool(run())
  const second = runMeshTool(run())
  await settle()
  const worker = StandInWorker.built[0]!
  assert.equal(worker.requests.length, 1, 'the second run is not sent while the first is on')
  worker.answer()
  await first
  await settle()
  assert.equal(worker.requests.length, 2)
  worker.answer()
  await second
  assert.equal(StandInWorker.built.length, 1)
  assert.equal(mainThreadRuns, 0)
})

test('cancelling the run the worker is on leaves the one waiting behind it untouched', async () => {
  const abort = new AbortController()
  const cancelled = runMeshTool(run(abort.signal))
  const waiting = runMeshTool(run())
  await settle()
  const before = StandInWorker.built.at(-1)!
  abort.abort()
  await assert.rejects(cancelled, MeshToolCancelledError)
  assert.equal(before.isTerminated, true, 'the engine cannot be interrupted, so its worker is ended')

  await settle()
  const fresh = StandInWorker.built.at(-1)!
  assert.notEqual(fresh, before)
  fresh.answer()
  await waiting
  assert.equal(mainThreadRuns, 0, 'nothing moved onto the page')
})

test('cancelling a run that is still waiting answers at once and never sends it', async () => {
  const abort = new AbortController()
  const first = runMeshTool(run())
  const waiting = runMeshTool(run(abort.signal))
  await settle()
  const worker = StandInWorker.built.at(-1)!
  const sent = worker.requests.length
  abort.abort()
  await assert.rejects(waiting, MeshToolCancelledError)
  worker.answer()
  await first
  await settle()
  assert.equal(worker.requests.length, sent)
  assert.equal(worker.isTerminated, false)
})

test('cancel answers at once when the worker never starts, and nothing runs on the page after it', async (context) => {
  // A fresh worker that stays silent, as one whose script never loads does.
  const clear = new AbortController()
  const last = runMeshTool(run(clear.signal))
  await settle()
  clear.abort()
  await assert.rejects(last, MeshToolCancelledError)
  StandInWorker.reportsReady = false
  context.mock.timers.enable({ apis: ['setTimeout'] })
  context.mock.method(console, 'warn', () => {})

  const abort = new AbortController()
  const cancelled = runMeshTool(run(abort.signal))
  await settle()
  abort.abort()
  await assert.rejects(cancelled, MeshToolCancelledError)

  // The client gives up on the silent worker eight seconds in. The cancelled run must stay cancelled.
  context.mock.timers.tick(10_000)
  await settle()
  assert.equal(mainThreadRuns, 0)

  // A run nobody cancelled does move to the page once workers are given up on.
  await runMeshTool(run())
  assert.equal(mainThreadRuns, 1)
})

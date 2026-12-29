import assert from 'node:assert/strict'
import test, { afterEach, mock } from 'node:test'
import { loadGcodePreview } from './gcodePreviewClient'
import { prepareGcodePreview } from './gcodePreviewData'
import type { GcodePreviewRequest, GcodePreviewResponse } from './gcodePreviewWorker'

const GCODE = ['G90', 'M83', 'G1 X0 Y0 Z0.2', 'G1 X10 Y0 E1', 'G1 X10 Y10 E1'].join('\n')
const gcodeBytes = () => new TextEncoder().encode(GCODE)

const realWorker = globalThis.Worker
afterEach(() => {
  mock.timers.reset()
  mock.restoreAll()
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: realWorker })
})

/** Stands in for the browser's Worker; `behave` plays the worker's side. */
function installWorker(behave: (worker: FakeWorker) => void): FakeWorker[] {
  const created: FakeWorker[] = []
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    writable: true,
    value: class extends FakeWorker {
      constructor() {
        super()
        created.push(this)
        queueMicrotask(() => behave(this))
      }
    }
  })
  return created
}

class FakeWorker {
  onmessage: ((event: { data: GcodePreviewResponse }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  onmessageerror: (() => void) | null = null
  terminated = false
  requests: GcodePreviewRequest[] = []
  onRequest: (request: GcodePreviewRequest) => void = () => {}
  say(data: GcodePreviewResponse): void { this.onmessage?.({ data }) }
  postMessage(request: GcodePreviewRequest): void {
    this.requests.push(request)
    this.onRequest(request)
  }
  terminate(): void { this.terminated = true }
}

test('without workers the plate is read on the spot', async () => {
  const { parsed, beads } = await loadGcodePreview(gcodeBytes())
  assert.equal(parsed.layerCount, 1)
  assert.equal(beads.kind, 'mesh')
})

test('the worker gets the bytes only once it says it is running, and is ended afterwards', async () => {
  const workers = installWorker((worker) => {
    assert.equal(worker.requests.length, 0)
    worker.onRequest = ({ gcode }) => worker.say({ kind: 'result', data: prepareGcodePreview(gcode) })
    worker.say({ kind: 'ready' })
  })
  const { parsed } = await loadGcodePreview(gcodeBytes())
  assert.equal(parsed.extrusionRoles.length, 2)
  assert.equal(workers[0]!.terminated, true)
})

test('a worker that never starts gives way to the main thread', async () => {
  mock.method(console, 'warn', () => {})
  mock.timers.enable({ apis: ['setTimeout'] })
  const workers = installWorker(() => mock.timers.tick(10_000))
  const { parsed } = await loadGcodePreview(gcodeBytes())
  assert.equal(parsed.layerCount, 1)
  assert.equal(workers[0]!.terminated, true)
})

test('an answer that cannot be unpacked is reported instead of loading forever', async () => {
  const workers = installWorker((worker) => {
    worker.onRequest = () => worker.onmessageerror?.()
    worker.say({ kind: 'ready' })
  })
  await assert.rejects(loadGcodePreview(gcodeBytes()), /could not be read/)
  assert.equal(workers[0]!.terminated, true)
})

test('a failure after the worker started is reported, not repeated on the main thread', async () => {
  const warn = mock.method(console, 'warn', () => {})
  const workers = installWorker((worker) => {
    worker.onRequest = () => worker.say({ kind: 'error', error: 'Array buffer allocation failed' })
    worker.say({ kind: 'ready' })
  })
  await assert.rejects(loadGcodePreview(gcodeBytes()), /Array buffer allocation failed/)
  assert.equal(warn.mock.callCount(), 0)
  assert.equal(workers[0]!.terminated, true)
})

test('switching away ends the worker at once', async () => {
  const controller = new AbortController()
  const workers = installWorker((worker) => {
    worker.onRequest = () => controller.abort()
    worker.say({ kind: 'ready' })
  })
  await assert.rejects(loadGcodePreview(gcodeBytes(), controller.signal), { name: 'AbortError' })
  assert.equal(workers[0]!.terminated, true)
})

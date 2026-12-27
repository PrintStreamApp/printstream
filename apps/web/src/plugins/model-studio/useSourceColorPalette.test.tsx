import assert from 'node:assert/strict'
import { after, afterEach, mock, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { computeSourceColorPalette, type SourceColorModel, type SourceColorPaletteSettings } from './lib/sourceColorPalette'
import type { SourceColorPaletteState } from './useSourceColorPalette'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useSourceColorPalette } = await import('./useSourceColorPalette')

interface PaletteRequest { id: number; model: SourceColorModel; settings: SourceColorPaletteSettings }

/** A worker that starts at once and answers only when the test tells it to. */
class FakeWorker {
  static instances: FakeWorker[] = []
  /** What the next workers do when built: start, or fail to load. */
  static canLoad = true
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  request: PaletteRequest | null = null
  terminated = false

  constructor() {
    FakeWorker.instances.push(this)
    const loads = FakeWorker.canLoad
    queueMicrotask(() => {
      if (this.terminated) return
      if (loads) this.onmessage?.({ data: { kind: 'ready' } })
      else this.onerror?.({ message: 'blocked' })
    })
  }

  postMessage(request: PaletteRequest): void { this.request = request }
  terminate(): void { this.terminated = true }

  /** Do the requested work and send it back, as the real worker does. */
  answer(): void {
    const { id, model, settings } = this.request!
    this.onmessage?.({ data: { kind: 'result', id, palette: computeSourceColorPalette(model, settings) } })
  }

  fail(): void {
    this.onmessage?.({ data: { kind: 'error', id: this.request!.id, message: 'out of memory' } })
  }
}

const realWorker = (globalThis as { Worker?: unknown }).Worker
afterEach(() => {
  cleanup()
  mock.restoreAll()
  FakeWorker.instances = []
  FakeWorker.canLoad = true
  ;(globalThis as { Worker?: unknown }).Worker = realWorker
})
after(() => dom.window.close())

/** Two triangles, one red and one blue. */
const model: SourceColorModel = {
  positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0),
  indices: Uint32Array.of(0, 1, 2, 1, 3, 2),
  sourceColors: Float32Array.from({ length: 24 }, (_unused, at) => at % 4 === 3 || at % 4 === (at < 12 ? 0 : 2) ? 1 : 0),
  isTexture: false
}

async function renderPalette(count: number | 'auto' = 'auto') {
  ;(globalThis as { Worker?: unknown }).Worker = FakeWorker
  const view = renderHook(
    (props: { count: number | 'auto' }) => useSourceColorPalette(model, { count: props.count, gammaCorrect: false, smoothLevel: 5 }),
    { initialProps: { count } }
  )
  await act(async () => {})
  return view
}

test('the dialog is told a palette is being worked out until the worker answers', async () => {
  const { result } = await renderPalette()
  assert.ok(!result.current.palette && result.current.isWorking && !result.current.hasFailed)
  const [worker] = FakeWorker.instances
  await act(async () => { worker!.answer() })
  const answered: SourceColorPaletteState = result.current
  assert.equal(answered.isWorking, false)
  assert.equal(answered.palette?.quantized.clusters.length, 2)
  assert.equal(worker!.terminated, true, 'a worker is not kept after its one answer')
})

test('closing the dialog ends the work in progress', async () => {
  const { unmount } = await renderPalette()
  const [worker] = FakeWorker.instances
  assert.equal(worker!.terminated, false)
  unmount()
  await act(async () => {})
  assert.equal(worker!.terminated, true)
})

test('another setting abandons the palette in progress and keeps the last one shown', async () => {
  const { result, rerender } = await renderPalette()
  await act(async () => { FakeWorker.instances[0]!.answer() })
  const shown = result.current.palette

  await act(async () => { rerender({ count: 2 }) })
  await act(async () => { rerender({ count: 1 }) })
  assert.equal(result.current.isWorking, true)
  assert.equal(result.current.palette, shown)
  assert.deepEqual(FakeWorker.instances.map((worker) => worker.terminated), [true, true, false])

  await act(async () => { FakeWorker.instances[2]!.answer() })
  assert.equal(result.current.palette?.quantized.clusters.length, 1)
})

test('a worker that cannot be loaded leaves the work to the page', async () => {
  mock.method(console, 'warn', () => undefined)
  FakeWorker.canLoad = false
  const { result } = await renderPalette()
  assert.equal(result.current.hasFailed, false)
  assert.equal(result.current.palette?.quantized.clusters.length, 2)
})

test('work that fails is reported, not repeated on the page', async () => {
  mock.method(console, 'warn', () => undefined)
  const { result } = await renderPalette()
  await act(async () => { FakeWorker.instances[0]!.fail() })
  assert.deepEqual(result.current, { palette: null, isWorking: false, hasFailed: true })
})

import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { CancellableRunContext } from './useCancellableRun'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useCancellableRun } = await import('./useCancellableRun')
const { MeshToolCancelledError } = await import('./lib/meshToolErrors')
const { toast } = await import('../../lib/toast')

let shown: string[] = []
toast.subscribe((entries) => { shown = entries.map((entry) => entry.message) })
afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

/** A tool whose work waits to be told to finish, then changes the project if it still may. */
function openTool() {
  const projectRevisionRef = { current: 4 }
  const applied: number[] = []
  let started = 0
  let finish = () => {}
  let context: CancellableRunContext | null = null
  const view = renderHook(({ isOpen }) => useCancellableRun(isOpen, projectRevisionRef), { initialProps: { isOpen: true } })
  const start = () => view.result.current.start(async (run) => {
    started += 1
    context = run
    await new Promise<void>((resolve, reject) => {
      finish = resolve
      run.signal.addEventListener('abort', () => reject(new MeshToolCancelledError()))
    })
    run.assertCurrent()
    applied.push(started)
  }, (error) => { throw error })
  return { view, projectRevisionRef, applied, start, finish: () => finish(), startedCount: () => started, signal: () => context!.signal }
}

test('a run that is left alone is applied once', async () => {
  const tool = openTool()
  await act(async () => { void tool.start() })
  assert.equal(tool.view.result.current.busy, true)
  await act(async () => { tool.finish() })
  assert.deepEqual(tool.applied, [1])
  assert.equal(tool.view.result.current.busy, false)
  assert.deepEqual(shown, [])
})

test('two starts before a render run once', async () => {
  const tool = openTool()
  await act(async () => { void tool.start(); void tool.start() })
  assert.equal(tool.startedCount(), 1)
  await act(async () => { tool.finish() })
  assert.deepEqual(tool.applied, [1])
})

test('leaving the tool stops its run, changes nothing and says so', async () => {
  const tool = openTool()
  await act(async () => { void tool.start() })
  await act(async () => { tool.view.rerender({ isOpen: false }) })
  assert.equal(tool.signal().aborted, true)
  assert.deepEqual(tool.applied, [])
  assert.deepEqual(shown, ['Cancelled. Nothing was changed.'])
})

test('closing the editor stops the run without a word', async () => {
  const tool = openTool()
  await act(async () => { void tool.start() })
  await act(async () => { tool.view.unmount() })
  assert.equal(tool.signal().aborted, true)
  assert.deepEqual(tool.applied, [])
  assert.deepEqual(shown, [])
})

test('a result is not applied to a project that changed while it was worked out', async () => {
  const tool = openTool()
  await act(async () => { void tool.start() })
  // What an edit, an undo or a paint stroke does, all of which can leave the state object the same.
  tool.projectRevisionRef.current += 1
  await act(async () => { tool.finish() })
  assert.deepEqual(tool.applied, [])
  assert.match(shown[0] ?? '', /project changed while this was running/)
})

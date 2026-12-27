/**
 * A job that comes back after the full editor gave up on its slice must be cancelled, not shown.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { QueryClient } from '@tanstack/react-query'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()
const { abandonCancelledSliceJob } = await import('./sliceJobSubmission')
const { useSuppressedJobToastIds } = await import('./dialogToastSuppression')
const { renderHook, cleanup } = await import('@testing-library/react')

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  cleanup()
})
after(() => dom.window.close())

test('a job the editor still wants is left alone', () => {
  const requests: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input))
    return new Response('{}', { status: 200 })
  }) as typeof fetch
  assert.equal(abandonCancelledSliceJob(new QueryClient(), { id: 'job-1' }, new AbortController().signal), false)
  assert.equal(abandonCancelledSliceJob(new QueryClient(), { id: 'job-1' }, undefined), false)
  assert.deepEqual(requests, [])
})

test('a job created after the editor was cancelled is cancelled quietly', async () => {
  const requests: Array<{ url: string; method: string }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method ?? 'GET' })
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const abort = new AbortController()
  abort.abort()

  assert.equal(abandonCancelledSliceJob(new QueryClient(), { id: 'job-late' }, abort.signal), true)
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(requests.length, 1)
  assert.match(requests[0]!.url, /\/api\/slicing\/jobs\/job-late\/cancel(\?|$)/)
  assert.equal(requests[0]!.method, 'POST')
  const suppressed = renderHook(() => useSuppressedJobToastIds('slicing'))
  assert.equal(suppressed.result.current.has('job-late'), true)
})

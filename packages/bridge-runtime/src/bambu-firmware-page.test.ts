import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { BAMBU_FIRMWARE_PAGE_TEXT_LIMIT, BAMBU_FIRMWARE_USER_AGENT } from '@printstream/shared'
import { fetchBambuFirmwarePage } from './bambu-firmware-page.js'

type FakeResponse = { status: number; headers?: Record<string, string>; chunks?: Buffer[]; hang?: boolean }
type RecordedCall = { url: string; headers: unknown }

/**
 * Stands in for `https.request`: records each call and answers with the next
 * scripted response, or never answers (`hang`) until the request is aborted.
 */
function fakeRequest(responses: FakeResponse[], calls: RecordedCall[]): typeof httpsRequest {
  return ((url: URL, options: { headers: unknown; signal: AbortSignal }, callback: (response: unknown) => void) => {
    calls.push({ url: url.toString(), headers: options.headers })
    const outgoing = new EventEmitter() as EventEmitter & { end(): void }
    outgoing.end = () => {
      const next = responses.shift()
      if (!next) throw new Error('no scripted response left')
      if (next.hang) {
        options.signal.addEventListener('abort', () => outgoing.emit('error', new Error('socket aborted')))
        return
      }
      const response = Object.assign(Readable.from(next.chunks ?? []), {
        statusCode: next.status,
        headers: next.headers ?? {}
      })
      queueMicrotask(() => callback(response))
    }
    return outgoing
  }) as unknown as typeof httpsRequest
}

const downloads = { page: 'downloads', modelKey: 'h2d' } as const

test('a firmware page request sends only the honest User-Agent', async () => {
  const calls: RecordedCall[] = []
  const result = await fetchBambuFirmwarePage(downloads, undefined, {
    request: fakeRequest([{ status: 200, chunks: [Buffer.from('<html>page</html>')] }], calls),
    timeoutMs: 1000
  })

  assert.deepEqual(result, { status: 200, body: '<html>page</html>', truncated: false })
  assert.deepEqual(calls, [{
    url: 'https://bambulab.com/en/support/firmware-download/h2d',
    headers: { 'User-Agent': BAMBU_FIRMWARE_USER_AGENT }
  }])
})

test('a firmware page request follows redirects only on Bambu\'s hosts', async () => {
  const calls: RecordedCall[] = []
  const followed = await fetchBambuFirmwarePage(downloads, undefined, {
    request: fakeRequest([
      { status: 301, headers: { location: 'https://www.bambulab.com/en/support/firmware-download/h2d' } },
      { status: 200, chunks: [Buffer.from('moved')] }
    ], calls),
    timeoutMs: 1000
  })
  assert.equal(followed.body, 'moved')
  assert.equal(calls[1]?.url, 'https://www.bambulab.com/en/support/firmware-download/h2d')

  await assert.rejects(
    fetchBambuFirmwarePage(downloads, undefined, {
      request: fakeRequest([{ status: 302, headers: { location: 'http://192.168.1.10/admin' } }], []),
      timeoutMs: 1000
    }),
    /https|allow-list/
  )
})

test('a firmware page larger than the relay limit is cut and marked truncated', async () => {
  const chunk = Buffer.alloc(1024 * 1024, 'a')
  const chunks = Array.from({ length: Math.ceil((BAMBU_FIRMWARE_PAGE_TEXT_LIMIT * 4) / chunk.length) + 2 }, () => chunk)
  const result = await fetchBambuFirmwarePage(downloads, undefined, {
    request: fakeRequest([{ status: 200, chunks }], []),
    timeoutMs: 5000
  })

  assert.equal(result.truncated, true)
  assert.equal(result.body.length, BAMBU_FIRMWARE_PAGE_TEXT_LIMIT)
})

test('a firmware page request rejects when cancelled or when it times out', async () => {
  const controller = new AbortController()
  const cancelled = fetchBambuFirmwarePage(downloads, controller.signal, {
    request: fakeRequest([{ status: 0, hang: true }], []),
    timeoutMs: 60_000
  })
  controller.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })

  await assert.rejects(
    fetchBambuFirmwarePage(downloads, undefined, {
      request: fakeRequest([{ status: 0, hang: true }], []),
      timeoutMs: 20
    }),
    { name: 'AbortError' }
  )
})

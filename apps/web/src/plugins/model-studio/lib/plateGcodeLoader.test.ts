import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { InMemoryGcodePreviewSource } from './inMemoryGcodePreview'
import { gcodePreviewLimitFor, type GcodePreviewLimit } from './gcodePreviewLimit'
import { fetchPlateGcode, readHeldPlateGcode } from './plateGcodeLoader'

const MEGABYTE = 1024 * 1024
const COMPUTER = gcodePreviewLimitFor(false, null)
const SMALL_COMPUTER = gcodePreviewLimitFor(false, 4)
const PHONE = gcodePreviewLimitFor(true, null)
const ROOMY_PHONE = gcodePreviewLimitFor(true, 8)

/** Answer every request with `body`, stating `declaredBytes` as its size. */
function answerWith(t: TestContext, body: string, declaredBytes: number | null, status = 200): void {
  t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted()
    return new Response(body, {
      status,
      headers: declaredBytes === null ? {} : { 'X-Uncompressed-Content-Length': String(declaredBytes) }
    })
  })
}

const load = (limit: GcodePreviewLimit, signal = new AbortController().signal) =>
  fetchPlateGcode('https://example.test/plate-gcode', signal, limit)

const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/** A held result whose plate reports this many bytes. */
function held(byteLength: number): InMemoryGcodePreviewSource {
  return {
    fileName: 'result.gcode.3mf',
    project: {
      index: { plates: [{ index: 1, gcodeFile: 'Metadata/plate_1.gcode' }] },
      archive: { entryBytes: () => new Uint8Array(byteLength) }
    }
  } as unknown as InMemoryGcodePreviewSource
}

test('a plate within the limit loads on every device', async (t) => {
  answerWith(t, 'G1 X10', 6)
  assert.equal(textOf(await load(COMPUTER)), 'G1 X10')
  assert.equal(textOf(await load(PHONE)), 'G1 X10')
})

test('a plate between the limits loads on a computer and is refused on smaller devices', async (t) => {
  answerWith(t, 'G1 X10', 150 * MEGABYTE)
  assert.equal(textOf(await load(COMPUTER)), 'G1 X10')
  await assert.rejects(load(PHONE), /larger than 40 MB.*on this device\. Try it on a computer\./)
  await assert.rejects(load(ROOMY_PHONE), /larger than 80 MB.*on this device\. Try it on a computer\./)
  await assert.rejects(load(SMALL_COMPUTER), /larger than 100 MB.*on this device\. Try it on a computer with more memory\./)
})

test('a plate that states no size is measured as it arrives', async (t) => {
  answerWith(t, 'G'.repeat(41 * MEGABYTE), null)
  await assert.rejects(load(PHONE), /larger than 40 MB/)
})

test('a plate the API refuses names the limit, and another failure stays as it is', async (t) => {
  answerWith(t, '', null, 413)
  await assert.rejects(load(PHONE), /larger than 200 MB, which is too large to preview\. You can still print it\.$/)
  t.mock.restoreAll()
  answerWith(t, '', null, 404)
  await assert.rejects(load(COMPUTER), /404/)
})

test('closing the preview is not reported as a plate that is too large', async (t) => {
  answerWith(t, 'G1 X10', 6)
  const closed = new AbortController()
  closed.abort()
  await assert.rejects(load(COMPUTER, closed.signal), (error: Error) => !/larger than/.test(error.message))
})

test('a result held in the tab has the same limits', () => {
  assert.equal(readHeldPlateGcode(held(80 * MEGABYTE), 1, COMPUTER).byteLength, 80 * MEGABYTE)
  assert.throws(() => readHeldPlateGcode(held(80 * MEGABYTE), 1, PHONE), /larger than 40 MB.*on this device/)
  assert.throws(() => readHeldPlateGcode(held(210 * MEGABYTE), 1, COMPUTER), /larger than 200 MB/)
  assert.throws(() => readHeldPlateGcode(held(210 * MEGABYTE), 1, PHONE), /larger than 200 MB/)
})

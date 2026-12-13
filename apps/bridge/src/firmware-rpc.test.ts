import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, mock, test } from 'node:test'
import { FIRMWARE_PACKAGE_NOT_CACHED_ERROR_PREFIX } from '@printstream/shared'
import { handleFirmwareRpc } from './firmware-rpc.js'

const PACKAGE_URL = 'https://public-cdn.bblmw.com/upgrade/device/offline/O1D/01.04.20.00/abc/offline-ota-h2d_v01.04.20.00.zip'

const tempDirs: string[] = []

afterEach(async () => {
  mock.restoreAll()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeCacheDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'bridge-firmware-rpc-test-'))
  tempDirs.push(dir)
  return dir
}

function noProgress(): void {}

/** Writes a cached package left from an hour ago, old enough for the prune to remove. */
async function writeStalePackage(cacheDir: string, name: string): Promise<void> {
  const filePath = path.join(cacheDir, name)
  await writeFile(filePath, 'stale package')
  const anHourAgo = new Date(Date.now() - 60 * 60_000)
  await utimes(filePath, anHourAgo, anHourAgo)
}

test('firmware RPC leaves other methods to the runtime and validates page requests', async () => {
  const signal = new AbortController().signal
  const cacheDir = await makeCacheDir()

  assert.deepEqual(await handleFirmwareRpc('storage.list', {}, signal, noProgress, { cacheDir }), { handled: false })
  // A page is named, never an arbitrary URL or path.
  await assert.rejects(handleFirmwareRpc('firmware.page', { page: 'releaseHistory', wikiPath: '/../../etc/passwd' }, signal, noProgress, { cacheDir }))
  await assert.rejects(handleFirmwareRpc('firmware.page', { page: 'url', url: 'http://192.168.1.1/' }, signal, noProgress, { cacheDir }))
})

test('firmware RPC fetches a named page and returns its raw status and text', async () => {
  const requested: unknown[] = []
  const fetchPage = async (request: unknown) => {
    requested.push(request)
    return { status: 403, body: '<html>challenge</html>', truncated: false }
  }

  const result = await handleFirmwareRpc(
    'firmware.page',
    { page: 'downloads', modelKey: 'h2d' },
    new AbortController().signal,
    noProgress,
    { cacheDir: await makeCacheDir(), fetchPage }
  )

  assert.deepEqual(requested, [{ page: 'downloads', modelKey: 'h2d' }])
  assert.deepEqual(result, { handled: true, result: { status: 403, body: '<html>challenge</html>', truncated: false } })
})

test('firmware download refuses URLs off Bambu\'s hosts without fetching', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => new Response('nope'))
  const signal = new AbortController().signal
  const cacheDir = await makeCacheDir()

  for (const url of ['https://example.com/firmware.zip', 'http://public-cdn.bblmw.com/firmware.zip', 'https://192.168.1.10/firmware.zip']) {
    await assert.rejects(handleFirmwareRpc('firmware.download', { url }, signal, noProgress, { cacheDir }), /https|allow-list/)
  }
  assert.equal(fetchMock.mock.callCount(), 0)
})

test('firmware download does not follow a redirect off Bambu\'s hosts', async () => {
  mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 302,
    headers: { location: 'http://192.168.1.10/admin' }
  }))

  await assert.rejects(
    handleFirmwareRpc('firmware.download', { url: PACKAGE_URL }, new AbortController().signal, noProgress, { cacheDir: await makeCacheDir() }),
    /https|allow-list/
  )
})

test('firmware download caches one package, reports progress, and reuses it on retry', async () => {
  const cacheDir = await makeCacheDir()
  await writeStalePackage(cacheDir, 'offline-ota-old.zip')
  const payload = Buffer.from('firmware-bytes'.repeat(100))
  const fetchMock = mock.method(globalThis, 'fetch', async () => new Response(payload, {
    status: 200,
    headers: { 'content-length': String(payload.length) }
  }))

  const progress: Array<[number, number | null]> = []
  const first = await handleFirmwareRpc(
    'firmware.download',
    { url: PACKAGE_URL },
    new AbortController().signal,
    (bytes, total) => progress.push([bytes, total]),
    { cacheDir }
  )

  assert.deepEqual(first, { handled: true, result: { fileName: 'offline-ota-h2d_v01.04.20.00.zip', sizeBytes: payload.length } })
  assert.deepEqual(await readdir(cacheDir), ['offline-ota-h2d_v01.04.20.00.zip'])
  assert.deepEqual(await readFile(path.join(cacheDir, 'offline-ota-h2d_v01.04.20.00.zip')), payload)
  assert.deepEqual(progress[0], [0, payload.length])
  assert.deepEqual(progress.at(-1), [payload.length, payload.length])

  // A retry after a failed printer copy reuses the cached package.
  const second = await handleFirmwareRpc('firmware.download', { url: PACKAGE_URL }, new AbortController().signal, noProgress, { cacheDir })
  assert.deepEqual(second, first)
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('firmware download removes its partial file when the package ends early', async () => {
  const cacheDir = await makeCacheDir()
  // A package left by an earlier failed copy is cleared before the download starts,
  // so it cannot count against the free-space check.
  await writeStalePackage(cacheDir, 'offline-ota-left-over.zip')
  mock.method(globalThis, 'fetch', async () => new Response('short', {
    status: 200,
    headers: { 'content-length': '1000' }
  }))

  await assert.rejects(
    handleFirmwareRpc('firmware.download', { url: PACKAGE_URL }, new AbortController().signal, noProgress, { cacheDir }),
    /ended early/
  )
  assert.deepEqual(await readdir(cacheDir), [])
})

test('firmware download keeps another printer\'s package that is waiting for its copy', async () => {
  const cacheDir = await makeCacheDir()
  // Downloaded moments ago for a printer of another model whose upload RPC has not started.
  await writeFile(path.join(cacheDir, 'offline-ota-x1c_v01.09.00.00.zip'), 'other model package')
  const payload = Buffer.from('firmware-bytes')
  mock.method(globalThis, 'fetch', async () => new Response(payload, {
    status: 200,
    headers: { 'content-length': String(payload.length) }
  }))

  await handleFirmwareRpc('firmware.download', { url: PACKAGE_URL }, new AbortController().signal, noProgress, { cacheDir })

  assert.deepEqual((await readdir(cacheDir)).sort(), ['offline-ota-h2d_v01.04.20.00.zip', 'offline-ota-x1c_v01.09.00.00.zip'])
})

const printer = {
  id: 'printer-1',
  name: 'Test Printer',
  host: 'printer.local',
  serial: 'TEST-001',
  accessCode: 'TEST',
  model: 'H2D',
  currentPlateType: null,
  currentNozzleDiameters: [],
  position: 0,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z'
}

test('firmware upload reports a package missing from the cache with the stable error prefix', async () => {
  await assert.rejects(
    handleFirmwareRpc('firmware.upload', {
      printer,
      fileName: 'offline-ota-h2d.zip',
      remotePath: '/offline-ota-h2d.zip'
    }, new AbortController().signal, noProgress, { cacheDir: await makeCacheDir() }),
    (error: Error) => error.message.startsWith(FIRMWARE_PACKAGE_NOT_CACHED_ERROR_PREFIX)
  )
})

test('firmware upload refuses a file name that is not a plain basename', async () => {
  await assert.rejects(handleFirmwareRpc('firmware.upload', {
    printer,
    fileName: '../bridge-state.json',
    remotePath: '/firmware.zip'
  }, new AbortController().signal, noProgress, { cacheDir: await makeCacheDir() }))
})

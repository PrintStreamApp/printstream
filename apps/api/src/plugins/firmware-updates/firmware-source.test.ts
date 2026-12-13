process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { bridgeSessionManager } from '../../lib/bridge-session-manager.js'
import { FirmwareSource } from './firmware-source.js'
import { bambuFirmwarePageUrl } from '@printstream/shared'
import { setDirectFirmwarePageFetcherForTests } from '../../lib/bambu-firmware-relay.js'

// Bambu's pages are fetched with a plain HTTPS request in production; these tests
// stand in for Bambu by mocking `fetch`, so route the direct page fetch through it.
setDirectFirmwarePageFetcherForTests(async (request, signal) => {
  const response = await fetch(bambuFirmwarePageUrl(request), signal ? { signal } : {})
  return { status: response.status, body: await response.text(), truncated: false }
})

afterEach(() => {
  mock.restoreAll()
})

test('FirmwareSource reads download versions from the HTML __NEXT_DATA__ payload', async () => {
  const nextData = JSON.stringify({
    props: {
      pageProps: {
        printerMap: {
          p1: {
            versions: [
              {
                version: '01.10.00.00',
                url: 'https://public-cdn.bblmw.com/upgrade/device/offline/C11/01.10.00.00/example.zip',
                release_notes_en: '# Version 01.10.00.00\n- Security update',
                release_time: '2026-04-13T03:07:41Z'
              },
              {
                version: '01.09.01.00',
                url: 'https://public-cdn.bblmw.com/upgrade/device/offline/C11/01.09.01.00/example.zip',
                release_notes_en: '# Version 01.09.01.00',
                release_time: '2026-01-14T00:00:00Z'
              }
            ]
          }
        }
      }
    }
  })

  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/support/firmware-download/p1')) {
      return new Response(
        `<!DOCTYPE html><html><body><script id="__NEXT_DATA__" type="application/json">${nextData}</script></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      )
    }
    if (url.includes('wiki.bambulab.com')) {
      return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const warnings: string[] = []
  const source = new FirmwareSource({
    info() {},
    warn(message) {
      warnings.push(message)
    }
  })

  const versions = await source.listVersions('P1S')

  assert.equal(versions.length, 2)
  assert.equal(versions[0]?.version, '01.10.00.00')
  assert.equal(versions[0]?.downloadUrl, 'https://public-cdn.bblmw.com/upgrade/device/offline/C11/01.10.00.00/example.zip')
  assert.equal(versions[0]?.releaseNotes, '# Version 01.10.00.00\n- Security update')
  assert.equal(versions[0]?.releaseTime, '2026-04-13T03:07:41Z')
  // The download page parsed cleanly; only the empty wiki page is reported.
  assert.deepEqual(warnings, ['wiki firmware page p1: page listed no versions via direct'])
})

test('FirmwareSource keeps wiki-only latest versions when the download page lags behind', async () => {
  const nextData = JSON.stringify({
    props: {
      pageProps: {
        printerMap: {
          p1: {
            versions: [
              {
                version: '01.09.01.00',
                url: 'https://public-cdn.bblmw.com/upgrade/device/offline/C11/01.09.01.00/example.zip',
                release_notes_en: '# Version 01.09.01.00',
                release_time: '2026-01-14T00:00:00Z'
              }
            ]
          }
        }
      }
    }
  })

  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/support/firmware-download/p1')) {
      return new Response(
        `<!DOCTYPE html><html><body><script id="__NEXT_DATA__" type="application/json">${nextData}</script></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      )
    }
    if (url.includes('wiki.bambulab.com')) {
      return new Response(
        '<div id="h-01100000-20260330"></div><div id="h-01090100-20260114"></div>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      )
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const source = new FirmwareSource({ info() {}, warn() {} })
  const versions = await source.listVersions('P1S')

  assert.equal(versions[0]?.version, '01.10.00.00')
  assert.equal(versions[0]?.downloadUrl, '')
  assert.equal(versions[0]?.releaseTime, '20260330')
  assert.equal(versions[1]?.version, '01.09.01.00')
  assert.equal(versions[1]?.downloadUrl, 'https://public-cdn.bblmw.com/upgrade/device/offline/C11/01.09.01.00/example.zip')
})
/** A download page for `p1` listing one downloadable version. */
function p1DownloadPage(version: string): string {
  const nextData = JSON.stringify({
    props: {
      pageProps: {
        printerMap: {
          p1: {
            versions: [
              { version, url: `https://public-cdn.bblmw.com/${version}.zip`, release_notes_en: null, release_time: null }
            ]
          }
        }
      }
    }
  })
  return `<script id="__NEXT_DATA__" type="application/json">${nextData}</script>`
}

const CHALLENGE_PAGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>'

function recordingLogger(): { info: string[]; warn: string[]; logger: { info(message: string): void; warn(message: string): void } } {
  const info: string[] = []
  const warn: string[] = []
  return {
    info,
    warn,
    logger: {
      info(message) {
        info.push(message)
      },
      warn(message) {
        warn.push(message)
      }
    }
  }
}

test('FirmwareSource fetches firmware pages through the printer\'s bridge when it is connected', async () => {
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    throw new Error(`Unexpected direct fetch: ${String(input)}`)
  })
  mock.method(bridgeSessionManager, 'isConnected', (bridgeId: string) => bridgeId === 'bridge-1')
  const calls: Array<{ bridgeId: string; method: string; params: unknown }> = []
  mock.method(bridgeSessionManager, 'requestCancellableRpc', async (bridgeId: string, method: string, params: unknown) => {
    calls.push({ bridgeId, method, params })
    const page = (params as { page: string }).page
    const body = page === 'downloads' ? p1DownloadPage('01.10.00.00') : '<div id="h-01100000-20260330"></div>'
    return { status: 200, body, truncated: false }
  })

  const { logger, warn } = recordingLogger()
  const versions = await new FirmwareSource(logger).listVersions('P1S', { bridgeId: 'bridge-1' })

  assert.equal(versions[0]?.version, '01.10.00.00')
  assert.equal(versions[0]?.downloadUrl, 'https://public-cdn.bblmw.com/01.10.00.00.zip')
  assert.deepEqual(calls.map((call) => [call.bridgeId, call.method]).sort(), [
    ['bridge-1', 'firmware.page'],
    ['bridge-1', 'firmware.page']
  ])
  assert.deepEqual(
    calls.map((call) => call.params).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    [
      { page: 'downloads', modelKey: 'p1' },
      { page: 'releaseHistory', wikiPath: '/en/p1/manual/p1p-firmware-release-history' }
    ]
  )
  assert.deepEqual(warn, [])
})

test('FirmwareSource falls back to a direct fetch when the bridge is too old for firmware pages', async () => {
  mock.method(bridgeSessionManager, 'isConnected', () => true)
  mock.method(bridgeSessionManager, 'requestCancellableRpc', async (_bridgeId: string, method: string) => {
    throw new Error(`Unsupported bridge RPC method: ${method}`)
  })
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/support/firmware-download/p1')) return new Response(p1DownloadPage('01.10.00.00'), { status: 200 })
    if (url.includes('wiki.bambulab.com')) return new Response('', { status: 200 })
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const { logger, info } = recordingLogger()
  const versions = await new FirmwareSource(logger).listVersions('P1S', { bridgeId: 'bridge-1' })

  assert.equal(versions[0]?.downloadUrl, 'https://public-cdn.bblmw.com/01.10.00.00.zip')
  assert.equal(info.length, 2)
  assert.match(info[0] ?? '', /fell back to a direct server call \(the bridge is too old to fetch firmware pages\)/)
})

test('FirmwareSource keeps the last good list when a refresh hits a Cloudflare challenge, and waits before retrying', async () => {
  let now = Date.parse('2026-12-13T12:00:00Z')
  mock.method(Date, 'now', () => now)
  let challenged = false
  let downloadFetches = 0
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/support/firmware-download/p1')) {
      downloadFetches += 1
      return challenged
        ? new Response(CHALLENGE_PAGE, { status: 403 })
        : new Response(p1DownloadPage('01.10.00.00'), { status: 200 })
    }
    if (url.includes('wiki.bambulab.com')) return new Response('<div id="h-01100000-20260330"></div>', { status: 200 })
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const { logger, warn } = recordingLogger()
  const source = new FirmwareSource(logger)
  assert.equal((await source.listVersions('P1S'))[0]?.downloadUrl, 'https://public-cdn.bblmw.com/01.10.00.00.zip')

  // The hourly cache expires and the refresh is challenged: the update must not vanish.
  now += 2 * 60 * 60 * 1000
  challenged = true
  const afterChallenge = await source.listVersions('P1S')
  assert.equal(afterChallenge[0]?.downloadUrl, 'https://public-cdn.bblmw.com/01.10.00.00.zip')
  assert.deepEqual(warn, ['firmware-download page p1: HTTP 403 (Cloudflare challenge) via direct; keeping the last good list'])

  // A lookup a minute later serves the kept list without asking Bambu again.
  now += 60 * 1000
  await source.listVersions('P1S')
  assert.equal(downloadFetches, 2)
})

test('FirmwareSource shares one fetch between concurrent lookups for a model', async () => {
  let downloadFetches = 0
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/support/firmware-download/p1')) {
      downloadFetches += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      return new Response(p1DownloadPage('01.10.00.00'), { status: 200 })
    }
    if (url.includes('wiki.bambulab.com')) return new Response('', { status: 200 })
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const source = new FirmwareSource(recordingLogger().logger)
  await Promise.all([source.listVersions('P1S'), source.listVersions('P1P'), source.listVersions('P1S')])
  assert.equal(downloadFetches, 1)
})

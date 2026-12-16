import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { afterEach, mock, test } from 'node:test'
import { env } from './env.js'
import { assertWorkspaceDestination, assertWorkspaceDestinationResolves, fetchWorkspaceDestination } from './workspace-destination.js'

const originalSelfHosted = env.SELF_HOSTED
const originalFetch = globalThis.fetch
const NOT_PUBLIC = /can only reach public addresses/

const LAN_URLS = [
  'http://192.168.1.10/topic',
  'http://10.0.0.5/topic',
  'http://[fd12:3456::10]/topic',
  'http://[::ffff:192.168.1.10]/topic',
  // Tailscale and other overlay networks use the carrier-grade range.
  'http://100.101.102.103/topic'
]

afterEach(() => {
  env.SELF_HOSTED = originalSelfHosted
  globalThis.fetch = originalFetch
  mock.restoreAll()
})

test('a LAN address is a destination for a self-hosted server only', () => {
  for (const url of LAN_URLS) {
    env.SELF_HOSTED = true
    assert.doesNotThrow(() => assertWorkspaceDestination(url), url)
    env.SELF_HOSTED = false
    assert.throws(() => assertWorkspaceDestination(url), NOT_PUBLIC, url)
  }
})

test('local and metadata addresses are refused everywhere, and public ones nowhere', () => {
  for (const selfHosted of [true, false]) {
    env.SELF_HOSTED = selfHosted
    for (const url of ['http://127.0.0.1/', 'http://localhost/', 'http://169.254.169.254/', 'http://[::1]/', 'ftp://ntfy.sh/', 'nonsense']) {
      assert.throws(() => assertWorkspaceDestination(url), url)
    }
    for (const url of ['https://ntfy.sh/topic', 'http://93.184.216.34/topic']) {
      assert.doesNotThrow(() => assertWorkspaceDestination(url), url)
    }
  }
})

test('saving looks a hostname up on the hosted service, and never when self-hosted', async () => {
  const answers: Record<string, string[]> = {
    'lan.example': ['192.168.1.10'],
    'mixed.example': ['93.184.216.34', '10.0.0.5'],
    'public.example': ['93.184.216.34']
  }
  const lookup = mock.method(dns, 'lookup', async (hostname: string) => {
    const addresses = answers[hostname]
    if (!addresses) throw new Error('ENOTFOUND')
    return addresses.map((address) => ({ address, family: 4 }))
  })

  env.SELF_HOSTED = true
  await assertWorkspaceDestinationResolves('http://lan.example/topic')
  assert.equal(lookup.mock.callCount(), 0)

  env.SELF_HOSTED = false
  await assert.rejects(assertWorkspaceDestinationResolves('http://lan.example/topic'), NOT_PUBLIC)
  await assert.rejects(assertWorkspaceDestinationResolves('http://mixed.example/topic'), NOT_PUBLIC)
  await assertWorkspaceDestinationResolves('http://public.example/topic')
  // Not resolving yet is not a reason to refuse: each request is checked again.
  await assertWorkspaceDestinationResolves('http://later.example/topic')
})

test('requests never use the default connection pool', async () => {
  const dispatchers: unknown[] = []
  globalThis.fetch = async (_url, init) => {
    dispatchers.push((init as { dispatcher?: unknown } | undefined)?.dispatcher)
    return new Response('ok')
  }
  for (const selfHosted of [true, false]) {
    env.SELF_HOSTED = selfHosted
    await fetchWorkspaceDestination('https://ntfy.sh/topic')
  }
  assert.ok(dispatchers.every(Boolean))
  assert.notEqual(dispatchers[0], dispatchers[1], 'the hosted pool also checks resolved addresses')
})

import assert from 'node:assert/strict'
import type { lookup as dnsLookup } from 'node:dns'
import { createServer, type IncomingMessage, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { createAddressCheckedAgent, guardedFetch, isBlockedAddressFailure, TooManyRedirectsError } from './guarded-fetch.js'

async function withServer(handler: RequestListener, run: (port: number) => Promise<void>): Promise<void> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  try {
    await run((server.address() as AddressInfo).port)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => { server.close(resolve) })
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  let body = ''
  for await (const chunk of request) body += String(chunk)
  return body
}

/** A resolver that answers from a fixed list, one entry per call, and counts the calls. */
function fakeResolver(answers: string[][]) {
  const state = { calls: 0 }
  const resolve = ((_hostname: string, _options: unknown, callback: (error: null, addresses: Array<{ address: string; family: number }>) => void) => {
    const answer = answers[Math.min(state.calls, answers.length - 1)]!
    state.calls += 1
    callback(null, answer.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))
  }) as unknown as typeof dnsLookup
  return { state, resolve }
}

test('every redirect target passes the URL check before it is requested', async () => {
  const requested: string[] = []
  await withServer((request, response) => {
    requested.push(request.url!)
    if (request.url === '/start') response.writeHead(302, { Location: '/refused' }).end()
    else response.end('reached')
  }, async (port) => {
    const checked: string[] = []
    await assert.rejects(guardedFetch(`http://127.0.0.1:${port}/start`, {}, {
      assertUrlAllowed: (url) => {
        checked.push(new URL(url).pathname)
        if (url.endsWith('/refused')) throw new Error('refused')
      }
    }), /^Error: refused$/)
    assert.deepEqual(checked, ['/start', '/refused'])
    assert.deepEqual(requested, ['/start'])
  })
})

test('a GET follows an allowed redirect', async () => {
  await withServer((request, response) => {
    if (request.url === '/start') response.writeHead(301, { Location: '/end' }).end()
    else response.end('reached')
  }, async (port) => {
    const response = await guardedFetch(`http://127.0.0.1:${port}/start`, {}, { assertUrlAllowed: () => {} })
    assert.equal(await response.text(), 'reached')
  })
})

test('a POST keeps its method and body across a 308, and is not changed into a GET by a 302', async () => {
  const received: string[] = []
  await withServer(async (request, response) => {
    received.push(`${request.method} ${request.url} ${await readBody(request)}`)
    if (request.url === '/permanent') response.writeHead(308, { Location: '/end' }).end()
    else if (request.url === '/found') response.writeHead(302, { Location: '/end' }).end()
    else response.end()
  }, async (port) => {
    const post = (path: string) => guardedFetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body: 'hello' }, { assertUrlAllowed: () => {} })
    assert.equal((await post('/permanent')).status, 200)
    assert.equal((await post('/found')).status, 302)
    assert.deepEqual(received, ['POST /permanent hello', 'POST /end hello', 'POST /found hello'])
  })
})

test('a redirect loop ends at the limit', async () => {
  let requests = 0
  await withServer((_request, response) => {
    requests += 1
    response.writeHead(302, { Location: '/again' }).end()
  }, async (port) => {
    await assert.rejects(
      guardedFetch(`http://127.0.0.1:${port}/`, {}, { assertUrlAllowed: () => {}, maxRedirects: 2 }),
      TooManyRedirectsError
    )
    assert.equal(requests, 3)
  })
})

test('a connection uses the address that was checked', async () => {
  await withServer((_request, response) => { response.end('reached') }, async (port) => {
    // A second lookup would answer differently, so reaching the server proves there was only one.
    const { state, resolve } = fakeResolver([['127.0.0.1'], ['192.0.2.1']])
    const checked: string[] = []
    const agent = createAddressCheckedAgent((address) => { checked.push(address); return false }, resolve)
    try {
      const response = await guardedFetch(`http://files.example:${port}/`, {}, { assertUrlAllowed: () => {}, dispatcher: agent })
      assert.equal(await response.text(), 'reached')
      assert.deepEqual(checked, ['127.0.0.1'])
      assert.equal(state.calls, 1)
    } finally {
      await agent.close()
    }
  })
})

test('a hostname with any refused address is never connected to', async () => {
  let requests = 0
  await withServer((_request, response) => { requests += 1; response.end() }, async (port) => {
    const { resolve } = fakeResolver([['192.0.2.1', '127.0.0.1']])
    const agent = createAddressCheckedAgent((address) => address === '127.0.0.1', resolve)
    try {
      await assert.rejects(
        guardedFetch(`http://files.example:${port}/`, {}, { assertUrlAllowed: () => {}, dispatcher: agent }),
        isBlockedAddressFailure
      )
      assert.equal(requests, 0)
    } finally {
      await agent.close()
    }
  })
})

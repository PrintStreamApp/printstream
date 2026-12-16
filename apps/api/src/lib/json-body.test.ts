import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import express from 'express'
import type { RequestAuthContext } from './auth-context.js'
import { HttpError } from './http-error.js'
import { LARGE_JSON_LIMITS, parseJsonBody, parseLargeJsonBody, STANDARD_JSON_LIMITS, type RequestWithRawBody } from './json-body.js'

const VISITOR: RequestAuthContext = { authEnabled: true, actor: { type: 'anonymous' }, permissions: [], runtimePolicy: { demoMode: false } }
const OPEN_INSTALL: RequestAuthContext = { ...VISITOR, authEnabled: false }
const MEMBER: RequestAuthContext = { ...VISITOR, actor: { type: 'user', userId: 'user-1' } }

/** POST one body and report what the route saw, or how it was refused. */
async function post(input: {
  path?: string
  auth?: RequestAuthContext
  body: string | Uint8Array<ArrayBuffer>
  contentType?: string
}): Promise<{ status: number; parsed?: boolean; rawBytes?: number; code?: string }> {
  const app = express()
  app.use(parseJsonBody)
  app.use((request, _response, next) => { request.auth = input.auth ?? VISITOR; next() })
  app.use(parseLargeJsonBody)
  app.use((request, response) => {
    response.json({ parsed: typeof request.body === 'object', rawBytes: (request as RequestWithRawBody).rawBody?.length })
  })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(error instanceof HttpError ? error.statusCode : 500)
      .json({ code: error instanceof HttpError ? error.text?.key : String(error) })
  })
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => { server.once('listening', resolve) })
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${input.path ?? '/api/library/move'}`, {
      method: 'POST',
      headers: { 'Content-Type': input.contentType ?? 'application/json' },
      body: input.body
    })
    return { status: response.status, ...await response.json() as object }
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => { server.close(resolve) })
  }
}

const list = (length: number): string => JSON.stringify({ ids: Array.from({ length }, (_, index) => index) })
const paint = (length: number): string => JSON.stringify({
  triangles: Object.fromEntries(Array.from({ length }, (_, index) => [index, '4']))
})
const TOO_LARGE = { status: 413, code: 'error.request.too-large' }

test('an ordinary body is parsed, and its exact bytes are kept', async () => {
  const body = '{ "name":  "Überblick" }'
  assert.deepEqual(await post({ body }), { status: 200, parsed: true, rawBytes: Buffer.byteLength(body) })
  // A bulk action over a large library.
  const ids = JSON.stringify({ fileIds: Array.from({ length: 30_000 }, (_, index) => `cm${String(index).padStart(23, 'a')}`) })
  assert.equal((await post({ body: ids })).status, 200)
})

test('a body with too many values is refused', async () => {
  assert.deepEqual(await post({ body: list(STANDARD_JSON_LIMITS.maxArrayItems + 1) }), TOO_LARGE)
  assert.deepEqual(await post({ body: JSON.stringify(Array(STANDARD_JSON_LIMITS.maxContainers).fill({})) }), TOO_LARGE)
  assert.deepEqual(await post({ body: paint(STANDARD_JSON_LIMITS.maxObjectEntries + 1) }), TOO_LARGE)
})

test('a body over the byte limit is refused with the same answer', async () => {
  assert.deepEqual(await post({ body: JSON.stringify({ text: 'a'.repeat(STANDARD_JSON_LIMITS.maxBytes) }) }), TOO_LARGE)
})

test('routes that carry a project accept a large body from someone who may use the workspace', async () => {
  const body = paint(250_000)
  for (const path of ['/api/editor/save', '/api/editor/export-3mf', '/api/slicing/jobs', '/api/slicing/profiles']) {
    assert.equal((await post({ path, body, auth: MEMBER })).status, 200, path)
    assert.equal((await post({ path, body, auth: OPEN_INSTALL })).status, 200, path)
    assert.deepEqual(await post({ path, body, auth: VISITOR }), TOO_LARGE, path)
    assert.equal((await post({ path, body: list(10), auth: VISITOR })).status, 200, path)
  }
  assert.deepEqual(await post({ body, auth: MEMBER }), TOO_LARGE)
  assert.deepEqual(await post({ path: '/api/editor/save', body: list(LARGE_JSON_LIMITS.maxArrayItems + 1), auth: MEMBER }), TOO_LARGE)
})

test('a body that is not JSON, or not UTF-8, is a request error', async () => {
  assert.deepEqual(await post({ body: '{"a":' }), { status: 400, code: 'validation.request-invalid' })
  assert.deepEqual(
    await post({ body: new Uint8Array(Buffer.from('{}', 'utf16le')), contentType: 'application/json; charset=utf-16le' }),
    { status: 415, code: 'validation.request-invalid' }
  )
})

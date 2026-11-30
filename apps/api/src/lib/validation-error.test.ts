import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import express from 'express'
import { z } from 'zod'
import { supportReplyRequestSchema } from '@printstream/shared'
import { HttpError, httpErrorBody } from './http-error.js'
import { invalidRequest } from './validation-error.js'

/** A route that validates its body the way every route does, behind the real error body. */
async function postTo(schema: z.ZodTypeAny, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const app = express()
  app.use(express.json())
  app.post('/check', (request, response) => {
    const parsed = schema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    response.json({ ok: true })
  })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof HttpError) {
      response.status(error.statusCode).json(httpErrorBody(error, null))
      return
    }
    response.status(500).json({ error: 'unexpected' })
  })
  const server = app.listen(0)
  try {
    const { port } = server.address() as AddressInfo
    const response = await fetch(`http://127.0.0.1:${port}/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    return { status: response.status, json: await response.json() as Record<string, unknown> }
  } finally {
    server.close()
  }
}

test("a schema's own message reaches older clients unchanged, with its code for the web", async () => {
  const { status, json } = await postTo(supportReplyRequestSchema, { message: '   ' })
  assert.equal(status, 400)
  assert.deepEqual(json, { error: 'A message is required.', requestId: null, code: 'validation.support.message-required', params: { min: 1, count: 1 } })
})

test("Zod's own message becomes the template naming the labeled field", async () => {
  const { json } = await postTo(z.object({ name: z.string().max(3) }), { name: 'toolong' })
  assert.equal(json.error, 'Name is too long (at most 3 characters).')
  assert.equal(json.code, 'validation.too-long')
  assert.deepEqual(json.params, { count: 3, field: { key: 'validation.field.name' } })
})

test('an unlabeled field gets the generic sentence, still in English for older clients', async () => {
  const { json } = await postTo(z.object({ printerId: z.string() }), {})
  assert.equal(json.error, 'A required value is missing.')
  assert.equal(json.code, 'validation.required-generic')
  assert.doesNotMatch(String(json.error), /printerId/)
})

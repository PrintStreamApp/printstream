import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, readlink, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import express from 'express'
import multer from 'multer'
import { HttpError } from './http-error.js'
import { createMultipartUpload } from './multipart-upload.js'
import { singleUploadWithLimit } from './request-helpers.js'

const MAX_FILE_BYTES = 1024 * 1024

/** A disk-backed upload route like the real ones, with its own upload folder. */
async function withUploadServer(run: (context: { port: number; uploadDir: string }) => Promise<void>): Promise<void> {
  const uploadDir = await mkdtemp(path.join(tmpdir(), 'printstream-multipart-'))
  const app = express()
  app.post('/', singleUploadWithLimit({
    upload: createMultipartUpload({
      storage: multer.diskStorage({
        destination: (_request, _file, callback) => callback(null, uploadDir),
        filename: (_request, file, callback) => callback(null, file.originalname)
      }),
      maxFileBytes: MAX_FILE_BYTES
    }),
    field: 'file',
    maxBytes: MAX_FILE_BYTES,
    onLimitExceeded: () => new HttpError(413, 'too large'),
    onMulterError: (error) => new HttpError(400, error.message)
  }), (request, response) => {
    response.status(201).json({ size: request.file?.size, fields: { ...request.body } })
  })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(error instanceof HttpError ? error.statusCode : 500).end()
  })
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => { server.once('listening', resolve) })
  try {
    await run({ port: (server.address() as AddressInfo).port, uploadDir })
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => { server.close(resolve) })
    await rm(uploadDir, { recursive: true, force: true })
  }
}

async function post(port: number, fill: (form: FormData) => void): Promise<Response> {
  const form = new FormData()
  fill(form)
  return await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: form })
}

test('accepts a file with plain text fields', async () => {
  await withUploadServer(async ({ port, uploadDir }) => {
    const response = await post(port, (form) => {
      form.append('folderId', 'folder-1')
      form.append('file', new Blob(['contents']), 'model.3mf')
    })
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), { size: 8, fields: { folderId: 'folder-1' } })
    assert.deepEqual(await readdir(uploadDir), ['model.3mf'])
  })
})

test('refuses nested and indexed field names', async () => {
  await withUploadServer(async ({ port }) => {
    for (const name of ['items[0]', 'items[]', 'item[name]']) {
      const response = await post(port, (form) => { form.append(name, 'value') })
      assert.equal(response.status, 400, name)
    }
  })
})

test('refuses more text fields, longer names and longer values than any client sends', async () => {
  await withUploadServer(async ({ port }) => {
    const refused: Array<(form: FormData) => void> = [
      (form) => { for (let index = 0; index < 21; index += 1) form.append(`field${index}`, 'value') },
      (form) => { form.append('n'.repeat(200), 'value') },
      (form) => { form.append('sourceUrl', 'v'.repeat(65 * 1024)) }
    ]
    for (const fill of refused) assert.equal((await post(port, fill)).status, 400)
  })
})

test('refuses an oversized file and keeps nothing of it', async () => {
  await withUploadServer(async ({ port, uploadDir }) => {
    const response = await post(port, (form) => { form.append('file', new Blob([Buffer.alloc(MAX_FILE_BYTES + 1)]), 'big.3mf') })
    assert.equal(response.status, 413)
    assert.deepEqual(await readdir(uploadDir), [])
  })
})

test('an abandoned upload leaves no file and no open file handle', { skip: process.platform !== 'linux' }, async () => {
  await withUploadServer(async ({ port, uploadDir }) => {
    for (let attempt = 0; attempt < 5; attempt += 1) await abandonUpload(port, uploadDir)

    // Cleanup finishes shortly after the server notices the closed connection.
    const deadline = Date.now() + 5_000
    let left = await leftovers(uploadDir)
    while (left.length > 0 && Date.now() < deadline) {
      await delay(25)
      left = await leftovers(uploadDir)
    }
    assert.deepEqual(left, [])
  })
})

/** Start an upload, wait until its bytes are being written, then close the connection. */
async function abandonUpload(port: number, uploadDir: string): Promise<void> {
  const boundary = 'upload-boundary'
  const request = httpRequest({
    port,
    host: '127.0.0.1',
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': MAX_FILE_BYTES }
  })
  request.on('error', () => undefined)
  request.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="partial.3mf"\r\n\r\n`)
  request.write(Buffer.alloc(128 * 1024))
  const deadline = Date.now() + 5_000
  while ((await readdir(uploadDir)).length === 0) {
    assert.ok(Date.now() < deadline, 'the upload never started')
    await delay(5)
  }
  request.destroy()
  await delay(50)
}

/** Files in the upload folder, plus handles this process still holds on deleted ones. */
async function leftovers(uploadDir: string): Promise<string[]> {
  const handles = await Promise.all((await readdir('/proc/self/fd')).map((fd) => readlink(`/proc/self/fd/${fd}`).catch(() => '')))
  return [...await readdir(uploadDir), ...handles.filter((target) => target.startsWith(uploadDir))]
}

test('every upload route builds its parser through createMultipartUpload', async () => {
  const sourceDir = fileURLToPath(new URL('..', import.meta.url))
  const files = (await readdir(sourceDir, { recursive: true })).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  const direct: string[] = []
  for (const file of files) {
    if (/\bmulter\(/.test(await readFile(path.join(sourceDir, file), 'utf8'))) direct.push(file)
  }
  // The helper itself is the one caller; its doc comment does not count as a second.
  assert.deepEqual(direct, [path.join('lib', 'multipart-upload.ts')])
})

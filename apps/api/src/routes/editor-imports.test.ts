/** Staging a model again after the server dropped it, through the real routes. */
process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import express from 'express'
import { LIBRARY_DOWNLOAD_PERMISSION, LIBRARY_UPLOAD_PERMISSION, type MissingImportsResponse, type StagedImport } from '@printstream/shared'
import { meshToBinaryStl, parseStlMesh } from '@printstream/shared/three-mf'
import type { RequestAuthContext } from '../lib/auth-context.js'
import { HttpError, httpErrorBody } from '../lib/http-error.js'
import { editorRouter } from './editor.js'

const PERMISSIONS = [LIBRARY_DOWNLOAD_PERMISSION, LIBRARY_UPLOAD_PERMISSION]

/** A closed four-sided solid, `size` mm along each axis. */
const STL = (size: number) => meshToBinaryStl({
  positions: [0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size],
  indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
  bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: size, y: size, z: size } }
})

let server: Server
let base: string

before(async () => {
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.auth = {
      authEnabled: true, actor: { type: 'user', userId: 'user-1' }, permissions: PERMISSIONS, runtimePolicy: { demoMode: false }
    } as RequestAuthContext
    const id = String(request.headers['x-test-workspace'] ?? 'workspace-1')
    request.workspace = { id, slug: id, name: id }
    next()
  })
  app.use('/api/editor', editorRouter)
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(error instanceof HttpError ? error.statusCode : 500).json(error instanceof HttpError ? httpErrorBody(error, null) : {})
  })
  server = await new Promise<Server>((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/editor`
})
after(async () => { await new Promise((resolve) => { server.close(resolve) }) })

async function stage(size: number, importId?: string, workspace = 'workspace-1'): Promise<{ status: number; staged: StagedImport }> {
  const form = new FormData()
  form.append('file', new File([STL(size) as BlobPart], 'Piece.stl'))
  form.append('normalize', 'part')
  if (importId !== undefined) form.append('importId', importId)
  const response = await fetch(`${base}/imports`, { method: 'POST', body: form, headers: { 'x-test-workspace': workspace } })
  return { status: response.status, staged: (await response.json() as { import: StagedImport }).import }
}

const post = (route: string, body: unknown) =>
  fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('a dropped import is named as missing, staged again under its id, and read by that id', async () => {
  const importId = randomUUID()
  assert.equal((await fetch(`${base}/imports/${importId}/mesh`)).status, 404)
  const before = await post('/imports/missing', { importIds: [importId] })
  assert.deepEqual(await before.json() as MissingImportsResponse, { missing: [importId] })

  const { status, staged } = await stage(10, importId)
  assert.deepEqual([status, staged.importId, staged.triangleCount], [201, importId, 4])
  assert.deepEqual(await (await post('/imports/missing', { importIds: [importId] })).json(), { missing: [] })
  const mesh = await fetch(`${base}/imports/${importId}/mesh`)
  assert.equal(parseStlMesh(new Uint8Array(await mesh.arrayBuffer())).indices.length, 12)
})

test('an id must be one the editor could have been given, and not one of another workspace', async () => {
  assert.equal((await stage(10, 'made-up')).status, 400)
  const { staged } = await stage(10)
  assert.equal((await stage(5, staged.importId, 'workspace-2')).status, 400)
})

test('a project whose part was simplified is baked with the simplified mesh', async () => {
  const [host, simplified] = [(await stage(10)).staged, (await stage(5)).staged]
  const response = await post('/export-3mf', {
    baseFileId: null, name: 'simplified.3mf',
    sceneEdit: {
      plates: [{ index: 1 }],
      instances: [{
        importId: host.importId, plateIndex: 1, filamentId: 1,
        position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }
      }],
      filaments: [{ color: '#00FF00', type: 'PLA' }],
      importPartMeshReplacements: [{ importId: host.importId, partIndex: 0, meshImportId: simplified.importId }]
    }
  })
  assert.equal(response.status, 200, response.ok ? '' : await response.text())
})

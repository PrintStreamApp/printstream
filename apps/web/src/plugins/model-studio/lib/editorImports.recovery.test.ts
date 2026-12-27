/** The api-backed import store against a server that drops what it was given. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { randomUUID, sceneEditImportIds, type StagedImport } from '@printstream/shared'
import { meshToBinaryStl, parseStlMesh, prepareStagedImportMesh, type ImportedMesh } from '@printstream/shared/three-mf'
import { bakeClientThreeMf } from './clientThreeMfBake'
import { createApiImportStore } from './editorImports'
import { buildSceneEdit, instanceFromStagedImport, partSlotKey, seedEmptyEditorState, type EditorState } from './editorModel'
import { triangleSoupToBinaryStl } from './meshCut'
import { boxSoup } from './objectScene.testkit'

const realFetch = globalThis.fetch
let server: Map<string, { mesh: ImportedMesh; name: string }>
let requests: string[]
/** The mesh the one library file holds now. A test changes it to save a new version of the file. */
let libraryMesh: ImportedMesh
/** Settles when an upload may be answered, so that a test can act while one is on its way. */
let uploadGate: Promise<void>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Describe a stored mesh. A file called `assembly` holds two solids, as an OBJ with two groups does. */
function describe(importId: string, name: string, mesh: ImportedMesh): StagedImport {
  const part = { name, triangleCount: mesh.indices.length / 3, bounds: mesh.bounds, subtype: null }
  return {
    importId, name, format: 'stl', triangleCount: part.triangleCount, bounds: mesh.bounds,
    parts: name === 'assembly' ? [{ ...part, name: 'Left' }, { ...part, name: 'Right' }] : [part]
  }
}

beforeEach(() => {
  server = new Map()
  requests = []
  libraryMesh = boxMesh(10)
  uploadGate = Promise.resolve()
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost')
    requests.push(`${init?.method ?? 'GET'} ${pathname.split('/').pop()}`)
    if (pathname.endsWith('/imports')) {
      await uploadGate
      init!.signal?.throwIfAborted()
      const form = init!.body as FormData
      const file = form.get('file') as File
      const mesh = parseStlMesh(new Uint8Array(await file.arrayBuffer()))
      prepareStagedImportMesh(mesh, form.get('normalize') as 'object' | 'part')
      const importId = String(form.get('importId') ?? randomUUID())
      const name = file.name.replace(/\.[^.]*$/, '')
      server.set(importId, { mesh, name })
      return json({ import: describe(importId, name, mesh) }, 201)
    }
    if (pathname.endsWith('/from-library')) {
      const { importId = randomUUID() } = JSON.parse(String(init!.body)) as { importId?: string }
      server.set(importId, { mesh: libraryMesh, name: 'library' })
      return json({ import: describe(importId, 'library', libraryMesh) }, 201)
    }
    if (pathname.endsWith('/missing')) {
      const { importIds } = JSON.parse(String(init!.body)) as { importIds: string[] }
      return json({ missing: importIds.filter((id) => !server.has(id)) })
    }
    const stored = server.get(pathname.split('/').at(-2)!)
    return stored
      ? new Response(meshToBinaryStl(stored.mesh) as BlobPart, { status: 200 })
      : new Response('gone', { status: 404 })
  }) as typeof fetch
})
afterEach(() => { globalThis.fetch = realFetch })

/** A 10 by 10 box of the given height. Every height has the same number of triangles. */
function boxMesh(height: number): ImportedMesh {
  return parseStlMesh(new Uint8Array(triangleSoupToBinaryStl(boxSoup([[30, 40, height]]))))
}

const box = (name: string, size = 10) =>
  new File([triangleSoupToBinaryStl(boxSoup([[30, 40, size]])) as BlobPart], name, { type: 'application/octet-stream' })

test('a save needs nothing from the server for the meshes the tab made', async () => {
  const store = createApiImportStore()
  const { importId } = await store.stageFile(box('piece.stl'), 'object')
  server.clear()
  requests = []

  const [baked] = await store.importsForBake(undefined, new Set([importId]))
  assert.deepEqual(requests, [])
  assert.equal(baked!.mesh.indices.length, 36)
  // The mesh stands where the server had put it, not where the file has it.
  assert.deepEqual(baked!.mesh.bounds, { min: { x: -5, y: -5, z: 0 }, max: { x: 5, y: 5, z: 10 } })
})

test('a model the tab cannot read itself is staged again when the server has dropped it', async () => {
  const store = createApiImportStore()
  const { importId } = await store.stageFile(box('assembly.obj'), 'object')
  server.clear()

  const [baked] = await store.importsForBake(undefined, new Set([importId]))
  assert.deepEqual(baked!.parts?.map((part) => part.name), ['Left', 'Right'])
  assert.deepEqual([...server.keys()], [importId], 'it keeps the id the project knows it by')
})

test('several readers that miss one import stage it once, and what cannot be staged again is reported', async () => {
  const store = createApiImportStore()
  const { importId } = await store.stageFile(box('piece.stl'), 'part')
  server.clear()
  requests = []
  const meshes = await Promise.all([store.fetchMesh(importId), store.fetchMesh(importId), store.fetchMesh(importId)])
  assert.deepEqual(meshes.map((mesh) => mesh.byteLength), Array(3).fill(84 + 12 * 50))
  assert.equal(requests.filter((request) => request === 'POST imports').length, 1)
  await assert.rejects(store.fetchMesh('never-staged'))
})

test('a library file that changed is refused every time, until it holds the same model again', async () => {
  const store = createApiImportStore()
  const { importId } = await store.stageFromLibrary('file', 'part', undefined)
  const original = libraryMesh
  libraryMesh = boxMesh(20)
  server.clear()

  // The first attempt leaves the changed model on the server under the import's own id.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(store.ensureStaged(new Set([importId])), `edit ${attempt}`)
    await assert.rejects(store.fetchMesh(importId), `read ${attempt}`)
    await assert.rejects(store.importsForBake(undefined, new Set([importId])), `save ${attempt}`)
  }

  libraryMesh = original
  await store.ensureStaged(new Set([importId]))
  assert.equal((await store.fetchMesh(importId)).byteLength, 84 + 12 * 50)
  requests = []
  await store.fetchMesh(importId)
  assert.deepEqual(requests, ['GET mesh'], 'a model that was checked is not staged again')
})

test('a reader that gives up does not take the shared upload from the others', async () => {
  const store = createApiImportStore()
  const { importId } = await store.stageFile(box('piece.stl'), 'part')
  server.clear()
  requests = []
  let answerUpload = () => {}
  uploadGate = new Promise((resolve) => { answerUpload = resolve })

  const cancelled = new AbortController()
  const slice = store.ensureStaged(new Set([importId]), cancelled.signal)
  const viewport = store.fetchMesh(importId)
  while (!requests.includes('POST imports')) await new Promise((resolve) => setImmediate(resolve))
  cancelled.abort()
  await assert.rejects(slice, { name: 'AbortError' })

  answerUpload()
  assert.equal((await viewport).byteLength, 84 + 12 * 50)
  assert.equal(requests.filter((request) => request === 'POST imports').length, 1)
})

test('an edit leaves for the server only after its meshes are back there', async () => {
  const store = createApiImportStore()
  const kept = await store.stageFile(box('kept.stl'), 'part')
  const dropped = await store.stageFile(box('dropped.stl'), 'part')
  const unused = await store.stageFile(box('unused.stl'), 'part')
  server.delete(dropped.importId)
  server.delete(unused.importId)
  await store.ensureStaged(new Set([kept.importId, dropped.importId]))
  assert.deepEqual([...server.keys()].sort(), [kept.importId, dropped.importId].sort())
})

test('a copy of an import is there at once and is staged when the server is asked for it', async () => {
  const store = createApiImportStore()
  const { importId } = await store.stageFile(box('piece.stl'), 'part')
  const copyId = store.duplicate(importId)
  assert.notEqual(copyId, importId)
  assert.deepEqual((await store.importsForBake(undefined, new Set([copyId]))).map((entry) => entry.importId), [copyId])
  assert.equal(server.has(copyId), false)
  await store.ensureStaged(new Set([copyId]))
  assert.equal(server.has(copyId), true)
})

test('a project with a simplified part saves, before and after the server forgot it', async () => {
  const store = createApiImportStore()
  const host = await store.stageFile(box('assembly.obj'), 'object')
  const simplified = await store.stageFile(box('simplified.stl', 4), 'part')
  const instance = instanceFromStagedImport(host, store.meshUrl)
  const state: EditorState = seedEmptyEditorState()
  state.plates[0]!.instances.push(instance)
  const hostId = instance.source.kind === 'import' ? instance.source.replacedObjectId! : 0
  state.partMeshReplacements = { [partSlotKey(hostId, 1)]: simplified.importId }

  const edit = buildSceneEdit(state)
  assert.equal(edit.importPartMeshReplacements?.length, 1)
  const save = async () => bakeClientThreeMf(null, edit, await store.importsForBake(undefined, sceneEditImportIds(edit)))
  assert.ok((await save()).bytes.byteLength > 0)
  server.clear()
  assert.ok((await save()).bytes.byteLength > 0)
})

test('a mesh the editor made is there at once, for a save and for the server', async () => {
  const store = createApiImportStore()
  const { importId } = store.stageStlBytes('Slanted', new Uint8Array(triangleSoupToBinaryStl(boxSoup([[30, 40, 10]]))))
  const [baked] = await store.importsForBake(undefined, new Set([importId]))
  assert.deepEqual(requests, [])
  assert.deepEqual(baked!.mesh.bounds, { min: { x: 25, y: 35, z: 0 }, max: { x: 35, y: 45, z: 10 } }, 'where its bytes have it')
  await store.ensureStaged(new Set([importId]))
  assert.equal(server.get(importId)?.name, 'Slanted')
})

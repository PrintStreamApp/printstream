import assert from 'node:assert/strict'
import test from 'node:test'
import { meshToBinaryStl, parseStlMesh } from '@printstream/shared/three-mf'
import { LocalImportError, createLocalImportStore } from './localImportStore'

/** A binary STL of one triangle, the smallest thing the parser accepts. */
function triangleStl(): Uint8Array {
  return meshToBinaryStl({
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
    indices: [0, 1, 2],
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } }
  })
}

test('generated geometry stages without leaving the browser', async () => {
  const store = createLocalImportStore()
  try {
    const staged = store.stageStlBytes('Cut half.stl', triangleStl())
    assert.equal(staged.triangleCount, 1)
    assert.deepEqual(staged.bounds.max, { x: 10, y: 10, z: 0 })

    // The bake takes the mesh itself, not an id to resolve server-side, which is what removes
    // the upload/download round-trip the api store required.
    const [imported] = await store.importsForBake()
    assert.equal(imported?.importId, staged.importId)
    assert.equal(imported?.mesh.indices.length, 3)
  } finally {
    store.dispose()
  }
})

test('a staged import round-trips through its own bytes', () => {
  const store = createLocalImportStore()
  try {
    const staged = store.stageStlBytes('Bracket.stl', triangleStl())
    // Rendering reads the bytes as staged rather than re-serializing the parsed mesh.
    assert.deepEqual(store.meshBytes(staged.importId), triangleStl())
    assert.throws(() => store.meshBytes('local-999'), LocalImportError)
    assert.throws(() => store.meshBytes(staged.importId, 7), LocalImportError)
  } finally {
    store.dispose()
  }
})

test('a STEP that cannot be tessellated names the format rather than leaking the failure', async () => {
  // STEP staging is real here (the OCCT WASM loads in the tab), so this covers the FAILURE path:
  // the tessellator is unavailable under the test runner, which is exactly the shape of a user
  // hitting a blocked/failed chunk load. What matters is that it arrives as a LocalImportError
  // naming STEP, not an unhandled Emscripten error the import handler cannot present.
  const store = createLocalImportStore()
  try {
    await assert.rejects(
      () => store.stageFile(new File([new Uint8Array()], 'Assembly.step'), 'object'),
      (error: Error) => error instanceof LocalImportError && /STEP/.test(error.message)
    )
    await assert.rejects(
      () => store.stageFile(new File([new Uint8Array()], 'notes.txt'), 'object'),
      LocalImportError
    )
  } finally {
    store.dispose()
  }
})

test('an STL picked from disk is parsed and welded in the tab', async () => {
  const store = createLocalImportStore()
  try {
    const staged = await store.stageFile(new File([new Uint8Array(triangleStl())], 'Picked.stl'), 'object')
    // The extension is dropped, matching the api's `path.parse(originalname).name`. The name is
    // baked into the saved 3MF, so the two hosts naming the same file differently is a real
    // divergence, not cosmetic, and it reached generated geometry too ("cube.stl" vs "cube").
    assert.equal(staged.name, 'Picked')
    assert.equal(staged.triangleCount, 1)
    // The weld is what makes the mesh indexed rather than triangle soup: three distinct corners,
    // not three unshared vertices per triangle. Skipping it mangles small features at slice time.
    assert.equal((await store.importsForBake())[0]?.mesh.positions.length, 9)
  } finally {
    store.dispose()
  }
})

test('an OBJ with vertex colours reports its retained source appearance', async () => {
  const store = createLocalImportStore()
  try {
    const source = ['v 0 0 0 1 0 0', 'v 1 0 0 0 1 0', 'v 0 1 0 0 0 1', 'f 1 2 3'].join('\n')
    const staged = await store.stageFile(new File([source], 'Coloured.obj'), 'object')
    assert.equal(staged.sourceColorMode, 'vertex')
    assert.deepEqual(Array.from(await store.fetchSourceColors(staged.importId) ?? []), [
      1, 0, 0, 1,
      0, 1, 0, 1,
      0, 0, 1, 1
    ])
  } finally {
    store.dispose()
  }
})

test('a coloured model with a triangle its STL cannot hold stages one triangle list everywhere', async () => {
  const store = createLocalImportStore()
  try {
    // The last two vertices are one point in an STL's 32-bit coordinates, so the second face is nothing.
    const source = ['v 0 0 0 1 0 0', 'v 10 0 0 1 0 0', 'v 0 10 0 1 0 0', 'v 10.0000000001 0 0 0 1 0',
      'f 1 2 3', 'f 2 4 3', 'f 1 3 2'].join('\n')
    const staged = await store.stageFile(new File([source], 'Sliver.obj'), 'object')
    assert.equal(staged.triangleCount, 2)
    assert.equal((await store.fetchSourceColors(staged.importId))?.length, 2 * 12)
    assert.equal(parseStlMesh(store.meshBytes(staged.importId)).indices.length, 2 * 3)
    const [forBake] = await store.importsForBake()
    assert.equal(forBake?.mesh.indices.length, 2 * 3)
  } finally {
    store.dispose()
  }
})

test('an OBJ selected with its MTL reports retained per-face material colours', async () => {
  const store = createLocalImportStore()
  try {
    const obj = ['mtllib model.mtl', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'usemtl shell', 'f 1 2 3'].join('\n')
    const staged = await store.stageFile(
      new File([obj], 'model.obj'),
      'object',
      undefined,
      [new File(['newmtl shell\nKd 1 0.5 0'], 'model.mtl')]
    )

    assert.equal(staged.sourceColorMode, 'material')
    // Stored as bytes, so half reads back as 128/255.
    assert.deepEqual(Array.from(await store.fetchSourceColors(staged.importId) ?? [], (value) => Math.round(value * 255)), [
      255, 128, 0, 255,
      255, 128, 0, 255,
      255, 128, 0, 255
    ])
  } finally {
    store.dispose()
  }
})

test('only the final extension is dropped from an import name', async () => {
  const store = createLocalImportStore()
  try {
    // A version in the name must survive; the api's path.parse does the same.
    const staged = await store.stageFile(new File([new Uint8Array(triangleStl())], 'Bracket v1.2.stl'), 'object')
    assert.equal(staged.name, 'Bracket v1.2')
  } finally {
    store.dispose()
  }
})

test('ids are unique per staged model so one cannot overwrite another', async () => {
  const store = createLocalImportStore()
  try {
    const first = store.stageStlBytes('a.stl', triangleStl())
    const second = store.stageStlBytes('b.stl', triangleStl())
    assert.notEqual(first.importId, second.importId)
    assert.equal((await store.importsForBake()).length, 2)
  } finally {
    store.dispose()
  }
})

test('meshUrl survives being detached from the store', () => {
  // EditorView passes `importStore.meshUrl` as a bare function reference into
  // `instanceFromStagedImport`, so a `this`-dependent implementation breaks on the first import.
  const store = createLocalImportStore()
  try {
    const staged = store.stageStlBytes('Detached.stl', triangleStl())
    const { meshUrl } = store
    assert.doesNotThrow(() => meshUrl(staged.importId))
  } finally {
    store.dispose()
  }
})

/**
 * The store's half of the worker contract: WHICH failures get a second attempt.
 *
 * A file the worker refused must surface that refusal as-is. Re-parsing it on the main thread would
 * freeze the tab for seconds on the way to the identical message: the exact cost the worker exists
 * to avoid, paid for nothing.
 */
test('a file the staging worker refused is not parsed again on the main thread', async () => {
  let staged = 0
  class RefusingWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null
    onerror: ((event: { message: string }) => void) | null = null
    postMessage(request: { id: number }) {
      staged += 1
      queueMicrotask(() => this.onmessage?.({
        data: { id: request.id, ok: false, dataError: true, error: 'This 3MF contains no importable model geometry.' }
      }))
    }
    terminate() {}
  }
  ;(globalThis as { Worker?: unknown }).Worker = RefusingWorker
  const store = createLocalImportStore()
  try {
    await assert.rejects(
      () => store.stageFile(new File([new Uint8Array([1, 2, 3])], 'Empty.3mf'), 'object'),
      (error: Error) => error instanceof LocalImportError && /no importable model geometry/.test(error.message)
    )
    assert.equal(staged, 1, 'exactly one attempt: the refusal is final')
  } finally {
    store.dispose()
    delete (globalThis as { Worker?: unknown }).Worker
  }
})

test('a duplicated import is a second one over the same mesh', async () => {
  const store = createLocalImportStore()
  const { importId } = store.stageStlBytes('Piece', triangleStl())
  const copyId = store.duplicate(importId)
  assert.notEqual(copyId, importId)
  const [first, copy] = await store.importsForBake()
  assert.deepEqual([first!.importId, copy!.importId, copy!.mesh], [importId, copyId, first!.mesh])
  assert.throws(() => store.duplicate('never-staged'))
  store.dispose()
})

import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { StagedImport } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { triangleSoupToBinaryStl } from './lib/meshCut'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import type { EditorImportStore } from './lib/editorImportStore'
import type { EditorInstance, EditorState } from './lib/editorModel'
import { encodePaintTree } from './lib/trianglePaintTree'
import type { SourceColorPaintCommit } from './lib/editorGeometryReplacement'
import { APPEND_SOURCE_COLOR } from './lib/sourceColorImport'
import { toast } from '../../lib/toast'

const dom = installJsdomGlobals()
const { useState } = await import('react')
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorSourceColorImport } = await import('./useEditorSourceColorImport')

afterEach(cleanup)
after(() => dom.window.close())

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } }
const staged: StagedImport = {
  importId: 'colour-mesh', name: 'Colour mesh', format: 'obj', triangleCount: 1,
  bounds, sourceColorMode: 'vertex',
  parts: [{ name: 'Colour mesh', triangleCount: 1, bounds, subtype: null }]
}
const triangle = triangleSoupToBinaryStl(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))

function fixture() {
  let history = 0
  const appended: Array<{ optionId: string; color: string; label: string }> = []
  const additions: Array<{ paint: SourceColorPaintCommit | undefined; recordHistory: boolean | undefined }> = []
  const replacements: string[] = []
  const importStore = {
    fetchSourceColors: async () => new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]),
    fetchMesh: async () => triangle
  } as unknown as EditorImportStore
  const replaceWithStagedRef = {
    current: (key: string) => { replacements.push(key); return true }
  }
  const view = renderHook(() => useEditorSourceColorImport({
    importStore,
    filaments: [{ id: 1, number: 1, label: 'PLA', color: '#ff0000', colorName: 'Red' }],
    materialOptionIds: { 1: 'pla-preset' },
    onAddFilament: (added) => { appended.push(...(Array.isArray(added) ? added : [added])) },
    recordCombinedHistory: () => { history += 1 },
    setState: () => undefined,
    addStagedImport: (_import, paint, options) => {
      additions.push({ paint, recordHistory: options?.recordHistory })
      return true
    },
    replaceWithStagedRef
  }))
  return {
    ...view, appended, additions, replacements, importStore,
    get history() { return history }
  }
}

test('source-colour apply commits geometry and paint with one combined history frame', async () => {
  const setup = fixture()
  await act(async () => {
    assert.equal(await setup.result.current.queueSourceColorMapping(staged, { kind: 'add' }), true)
  })
  assert.equal(setup.result.current.pending?.staged.importId, staged.importId)
  assert.equal(setup.result.current.canAppend, true)

  act(() => setup.result.current.applySourceColors({
    quantized: { clusters: [{ color: [1, 0, 0], count: 3 }], labels: [0, 0, 0] },
    mappings: [APPEND_SOURCE_COLOR]
  }))

  assert.equal(setup.history, 1)
  assert.deepEqual(setup.additions, [{ paint: { filamentId: 2, colorPaint: {} }, recordHistory: false }])
  assert.deepEqual(setup.appended, [{ optionId: 'pla-preset', color: '#ff0000', label: 'PLA' }])
  assert.equal(setup.result.current.pending, null)
})

test('source-colour skip replaces staged geometry without changing filaments', async () => {
  const setup = fixture()
  await act(async () => {
    assert.equal(await setup.result.current.queueSourceColorMapping(staged, { kind: 'replace', key: 'old' }), true)
  })
  act(() => setup.result.current.skipSourceColors())

  assert.deepEqual(setup.replacements, ['old'])
  assert.deepEqual(setup.appended, [])
  assert.equal(setup.history, 0)
  assert.equal(setup.result.current.pending, null)
})

test('batch colour dialogs preserve earlier models and advance one at a time on skip or cancel', async () => {
  const setup = fixture()
  await act(async () => {
    for (const importId of ['first', 'second', 'third']) {
      await setup.result.current.queueSourceColorMapping({ ...staged, importId }, { kind: 'add' })
    }
  })
  assert.equal(setup.result.current.pending?.staged.importId, 'first')
  act(() => setup.result.current.skipSourceColors())
  assert.equal(setup.additions.length, 1)
  assert.equal(setup.result.current.pending?.staged.importId, 'second')
  act(() => setup.result.current.cancelSourceColors())
  assert.equal(setup.additions.length, 1, 'cancel must discard only the current model')
  assert.equal(setup.result.current.pending?.staged.importId, 'third')
  act(() => setup.result.current.skipSourceColors())
  assert.equal(setup.additions.length, 2)
  assert.equal(setup.result.current.pending, null)
})

test('a model of several solids gets its colour paint part by part', async () => {
  const setup = fixture()
  // Two one-triangle solids, staged as one merged mesh of two triangles.
  const twoTriangles = triangleSoupToBinaryStl(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0]))
  const store = setup.importStore as unknown as { fetchMesh: () => Promise<unknown>; fetchSourceColors: () => Promise<Float32Array> }
  store.fetchMesh = async () => twoTriangles
  store.fetchSourceColors = async () => new Float32Array(24).fill(1)
  const part = { name: 'Part', triangleCount: 1, bounds, subtype: null }
  await act(async () => {
    await setup.result.current.queueSourceColorMapping({ ...staged, triangleCount: 2, parts: [part, part] }, { kind: 'add' })
  })

  act(() => setup.result.current.applySourceColors({
    quantized: { clusters: [{ color: [1, 0, 0], count: 3 }, { color: [0, 0, 1], count: 3 }], labels: [0, 0, 0, 1, 1, 1] },
    mappings: [1, APPEND_SOURCE_COLOR]
  }))

  const paint = setup.additions[0]?.paint
  // The first solid is all in the base material, so it carries no paint; the second is painted
  // with the new material, under its own part and its own triangle numbering.
  assert.deepEqual(paint?.colorPaint, {})
  assert.deepEqual(Object.keys(paint?.otherPartColorPaint ?? {}), ['1'])
  assert.deepEqual(Object.keys(paint?.otherPartColorPaint?.[1] ?? {}), ['0'])
})

/** The import beside a project of two materials and a mix of them, which one height range prints with. */
function renderBesideMix(accepts: boolean) {
  const scene = {
    plates: [{ index: 1, instances: [{ key: 'old', source: { kind: 'object' }, objectId: 10, filamentId: 1, parts: [{ partIndex: 0, filamentId: 1 }],
      heightRanges: [{ minZ: 0, maxZ: 5, settings: { layer_height: '0.2', extruder: '3' } }] }] }],
    partProcessOverrides: { '10:0': { wall_filament: '3', sparse_infill_filament: '1' } }
  } as unknown as EditorState
  const frames: Array<EditorState | null> = []
  const slot = (projectFilamentId: number, mixedFilament: object | null) =>
    ({ projectFilamentId, label: 'PLA', color: '#ff0000', nozzleId: null, usedOnSelectedPlate: true, mixedFilament })
  const mixSource = {
    projectFilaments: [slot(1, null), slot(2, null), slot(3, { componentIds: [1, 2], ratios: [0.5, 0.5] })],
    materialOptions: [], filamentMaterialOptionIds: {}, filamentMaterialTypeFilters: {}, filamentColors: {},
    nextMaterialId: 4, onUpsertMixedFilament: () => undefined
  } as unknown as SliceSettingsController
  const importStore = {
    fetchSourceColors: async () => new Float32Array(24).fill(1),
    fetchMesh: async () => triangleSoupToBinaryStl(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0]))
  } as unknown as EditorImportStore
  return { scene, frames, ...renderHook(() => {
    const [state, setState] = useState<EditorState | null>(scene)
    const hook = useEditorSourceColorImport({
      importStore, mixSource, setState,
      filaments: [1, 2, 3].map((id) => ({ id, number: id, label: 'PLA', color: '#ff0000', colorName: 'Red' })),
      materialOptionIds: { 1: 'pla-preset' },
      onAddFilament: () => undefined,
      recordCombinedHistory: () => { frames.push(state) },
      addStagedImport: (_import, paint) => {
        if (!accepts) return false
        setState((current) => current && {
          ...current,
          plates: current.plates.map((plate) => ({ ...plate, instances: [...plate.instances,
            { key: 'new', source: { kind: 'import', importId: 'colour-mesh' }, objectId: 0, filamentId: paint!.filamentId, parts: [] } as unknown as EditorInstance] })),
          colorPaint: { new: paint!.colorPaint }
        })
        return true
      },
      replaceWithStagedRef: { current: () => false }
    })
    return { state, hook }
  }) }
}

/** Import a model that needs one new material, and is painted with the project's mix besides. */
async function importBesideMix(accepts: boolean) {
  const view = renderBesideMix(accepts)
  await act(async () => { await view.result.current.hook.queueSourceColorMapping(
    { ...staged, triangleCount: 2, parts: [{ ...staged.parts[0]!, triangleCount: 2 }] }, { kind: 'add' }
  ) })
  act(() => view.result.current.hook.applySourceColors({
    quantized: { clusters: [{ color: [0, 1, 0], count: 3 }, { color: [1, 0, 0], count: 3 }], labels: [0, 0, 0, 1, 1, 1] },
    mappings: [APPEND_SOURCE_COLOR, 3]
  }))
  return view
}

test('settings that name a mix by its place follow it when an import adds a material in front of it', async () => {
  const { result, scene, frames } = await importBesideMix(true)
  const state = result.current.state!
  // The mix was third and is now fourth.
  assert.equal(state.heightRanges?.[10]?.[0]?.settings.extruder, '4')
  assert.deepEqual(state.partProcessOverrides?.['10:0'], { wall_filament: '4', sparse_infill_filament: '1' })
  // The imported model goes by id, so it keeps the new material (4) and the mix (3) it was given.
  assert.equal(state.plates[0]?.instances[1]?.filamentId, 4)
  assert.deepEqual(state.colorPaint?.new, { 1: encodePaintTree({ kind: 'leaf', state: 3 }) })
  // One undo step, holding the scene as it was.
  assert.deepEqual(frames, [scene])
})

test('an import that is refused moves nothing', async () => {
  const { result, scene } = await importBesideMix(false)
  assert.equal(result.current.state, scene)
})

test('colours that do not line up with the mesh import the model without them', async () => {
  // Staging settles a coloured model so this cannot happen; if it ever does, the dialog must not
  // be opened on a mesh its colours do not fit, which used to take the editor down while rendering.
  const setup = fixture()
  const store = setup.importStore as unknown as { fetchSourceColors: () => Promise<Float32Array> }
  store.fetchSourceColors = async () => new Float32Array(24).fill(1)
  let said: string[] = []
  const unsubscribe = toast.subscribe((shown) => { said = shown.map((entry) => entry.message) })
  let queued = true
  await act(async () => { queued = await setup.result.current.queueSourceColorMapping(staged, { kind: 'add' }) })
  unsubscribe()
  assert.equal(queued, false, 'the caller goes on to import the geometry alone')
  assert.equal(setup.result.current.pending, null)
  assert.ok(said.includes('Colour mesh was imported without its colors, because they do not line up with its triangles.'))
})

test('a mesh with a corner nowhere is not opened in the dialog either', async () => {
  // A coordinate too large for an STL comes back as infinity, which the preview cannot draw.
  const setup = fixture()
  const store = setup.importStore as unknown as { fetchMesh: () => Promise<unknown> }
  store.fetchMesh = async () => triangleSoupToBinaryStl(new Float32Array([0, 0, 0, 1e39, 0, 0, 0, 1, 0]))
  let queued = true
  await act(async () => { queued = await setup.result.current.queueSourceColorMapping(staged, { kind: 'add' }) })
  assert.equal(queued, false)
  assert.equal(setup.result.current.pending, null)
})

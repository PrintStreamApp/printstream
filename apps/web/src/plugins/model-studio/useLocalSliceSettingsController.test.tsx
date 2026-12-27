import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, mock, test } from 'node:test'
import { bridgeLibraryThreeMfIndexSchema, buildBuiltinSlicingPresetId, type SlicerFamily, type SlicingPresetSummary } from '@printstream/shared'
import { findSliceBlockingMix } from '../../components/library/mixedMaterialOptions'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { ClientThreeMfProject } from './lib/clientThreeMfProject'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { act, cleanup, render } = await import('@testing-library/react')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { publicSlicerTargetsQueryOptions, publicSlicingPresetsQueryOptions } = await import('./lib/publicSlicingCatalog')
const { useLocalSliceSettingsController } = await import('./useLocalSliceSettingsController')

beforeEach(() => {
  mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    config: { wall_loops: '2', support_filament: '0' },
    baseConfig: { wall_loops: '2', support_filament: '0' }, overriddenKeys: []
  }), { headers: { 'Content-Type': 'application/json' } }))
})
afterEach(() => { cleanup(); mock.restoreAll() })
after(() => { dom.window.close() })

function fakeProject(): ClientThreeMfProject {
  const index = bridgeLibraryThreeMfIndexSchema.parse({
    plates: [{ index: 1, name: 'Plate 1', gcodeFile: null, pickFile: null, thumbnailFile: null, plateType: 'Textured PEI Plate', nozzleSizes: ['0.4'], filaments: [], objects: [{ id: 5, name: 'Cube' }, { id: 6, name: 'Sphere' }] }],
    projectFilaments: [
      { id: 1, filamentType: 'PLA', filamentName: 'Bambu PLA Basic', color: '#10AABB', nozzleId: 0, chamberTemperature: null },
      { id: 2, filamentType: 'PLA', filamentName: 'Bambu PLA Basic', color: '#EE3333', nozzleId: 0, chamberTemperature: null }
    ],
    compatiblePrinterModels: ['X1C'],
    processProfileName: '0.20mm Standard @BBL X1C'
  })
  return { fileName: 'Widget.3mf', sizeBytes: 4096, index,
    archive: { indexEntries: () => ({ projectSettingsJson: JSON.stringify({ print_settings_id: index.processProfileName, support_filament: '0' }) }) }
  } as unknown as ClientThreeMfProject
}

/**
 * Ids come from the real builder, not a `builtin:kind:name` template: a builtin id base64url-encodes
 * its name, so a hand-written one fails `slicingPresetProvenance` and every "is this a builtin?"
 * branch silently becomes unreachable, which is how the baseline-note test below passed vacuously.
 */
const profile = (kind: SlicingPresetSummary['kind'], name: string, extra: Partial<SlicingPresetSummary> = {}): SlicingPresetSummary => ({
  id: buildBuiltinSlicingPresetId(kind, name), source: 'builtin', kind, name, printerModels: ['X1C'], ...extra
} as SlicingPresetSummary)

const TARGET_ID = 't1'

/**
 * Seed the anonymous catalogue the controller reads, keyed through the query-options builders
 * rather than by literal.
 *
 * What that buys is NOT detection of a key rename, both sides move together, by design. It is that
 * a seed can never point at a key nobody reads: with literals, a consumer drifting off the builder
 * left these tests green while the public editor's sidebar rendered empty. The literal keys
 * themselves are pinned once, in `lib/publicSlicingCatalog.test.ts`.
 */
function seedCatalogue(client: InstanceType<typeof QueryClient>, profiles: SlicingPresetSummary[]) {
  client.setQueryData(publicSlicerTargetsQueryOptions().queryKey, {
    configured: true,
    defaultTargetId: TARGET_ID,
    targets: [{ id: TARGET_ID, label: 'Bambu Studio 2.1', family: 'bambustudio' as SlicerFamily, version: '02.01.00.00', slicerName: 'Bambu Studio 2.1', supportsEstimateModeMachineSwitch: false, isDefault: true, prerelease: false }]
  })
  client.setQueryData(publicSlicingPresetsQueryOptions(TARGET_ID).queryKey, profiles)
}

/** A query client pre-seeded with the anonymous catalogue, so the hook never hits the network. */
function seededClient() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  seedCatalogue(client, [
    profile('machine', 'Bambu Lab X1 Carbon 0.4 nozzle', { defaultProcessProfile: '0.20mm Standard @BBL X1C' }),
    profile('process', '0.20mm Standard @BBL X1C', { layerHeight: 0.2 }),
    profile('filament', 'Bambu PLA Basic @BBL X1C', { filamentType: 'PLA' })
  ])
  return client
}

async function renderController() {
  const client = seededClient()
  let result: ReturnType<typeof useLocalSliceSettingsController> | null = null
  // Stable across renders, like the real host's project prop, an inline fakeProject() would
  // change identity every render, which no real caller does.
  const project = fakeProject()
  function Probe() {
    result = useLocalSliceSettingsController({ project, isMobileViewport: false, onClose: () => undefined })
    return null
  }
  await act(async () => {
    render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe)))
  })
  // Flush the target-default + machine-profile effects.
  await act(async () => {})
  return () => result!.controller
}

test('it composes a controller from the anonymous catalogue and the project', async () => {
  const get = await renderController()
  assert.equal(get().slicerTargets.length, 1)
  assert.equal(get().selectedSlicerTargetId, 't1', 'defaults to the catalogue default target')
  assert.equal(get().file.name, 'Widget.3mf')
  assert.equal(get().projectFilaments.length, 2, 'materials come from the project index')
  assert.ok(get().printerModelOptions.includes('X1C'))
  // No printers on a browser host.
  assert.deepEqual(get().printers, [])
  assert.equal(get().targetMode, 'manualProfile')
  // The anonymous resolver is exposed on the controller so the panel's "changed vs preset" badge and
  // the process tune dialog resolve baselines without a workspace.
  assert.equal(typeof get().resolveConfig, 'function')
  // Objects must reach `plateObjects` (deduped across plates) or the editor hides the per-object
  // process gear (it gates on membership in the derived sliceObjectIds set).
  assert.deepEqual(get().plateObjects.map((object) => object.id).sort(), [5, 6])
})

test('the badge resolver is withheld until the built-in catalogue is loaded', async () => {
  // Before the built-ins arrive, the resolver cannot find a project preset's standard parent, so it
  // must NOT be exposed on the controller: firing the sidebar badge's resolve query against an empty
  // catalogue caches a wrong (low) count for its staleTime and never re-runs. The raw resolver used
  // by the tune dialogs (opened later, catalogue always ready) stays available regardless.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  seedCatalogue(client, []) // catalogue not yet loaded
  let result: ReturnType<typeof useLocalSliceSettingsController> | null = null
  // Stable across renders, like the real host's project prop, an inline fakeProject() would
  // change identity every render, which no real caller does.
  const project = fakeProject()
  function Probe() {
    result = useLocalSliceSettingsController({ project, isMobileViewport: false, onClose: () => undefined })
    return null
  }
  await act(async () => { render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))) })
  await act(async () => {})
  assert.equal(result!.controller.resolveConfig, undefined, 'no badge resolver until the catalogue loads')
  assert.equal(typeof result!.resolveProcessConfig, 'function', 'the raw resolver is always available to the dialogs')
})

test('the project process preset resolves from the catalogue', async () => {
  const get = await renderController()
  assert.ok(get().compatibleProcessProfiles.length > 0, 'a compatible process preset is offered')
  assert.ok(get().selectedProcessProfile, 'a process preset is selected')
})

test('material options derive from the compatible filament presets', async () => {
  const get = await renderController()
  assert.ok(get().materialOptions.length > 0, 'the filament preset becomes a material option')
  // Name the CATALOGUE preset explicitly: the project's own filament already satisfies the count
  // above, so a controller that stopped reading the seeded catalogue would still pass that check.
  assert.ok(
    get().materialOptions.some((option) => option.id.includes(buildBuiltinSlicingPresetId('filament', 'Bambu PLA Basic @BBL X1C'))),
    'the seeded builtin filament preset reaches the options'
  )
})

test('it exposes the target printer model for the bed (separate from the controller)', async () => {
  const client = seededClient()
  let result: ReturnType<typeof useLocalSliceSettingsController> | null = null
  // Stable across renders, like the real host's project prop, an inline fakeProject() would
  // change identity every render, which no real caller does.
  const project = fakeProject()
  function Probe() {
    result = useLocalSliceSettingsController({ project, isMobileViewport: false, onClose: () => undefined })
    return null
  }
  await act(async () => { render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))) })
  await act(async () => {})
  // The project targets X1C, so the bed the editor renders is the X1C bed, and it is NOT a field of
  // the controller, so a model switch feeds EditorView's separate prop.
  assert.equal(result!.targetPrinterModel, 'X1C')
})

test('it builds filament choices for the global process dialog (issue #86)', async () => {
  // Without these the public editor's ProcessSettingsDialog renders filament-index settings as
  // bare number inputs and the support-interface suggestion prompt can never fire.
  const client = seededClient()
  let result: ReturnType<typeof useLocalSliceSettingsController> | null = null
  // Stable across renders, like the real host's project prop, an inline fakeProject() would
  // change identity every render, which no real caller does.
  const project = fakeProject()
  function Probe() {
    result = useLocalSliceSettingsController({ project, isMobileViewport: false, onClose: () => undefined })
    return null
  }
  await act(async () => { render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))) })
  await act(async () => {})
  const choices = result!.processFilamentChoices
  assert.deepEqual(choices.map((choice) => choice.id), [1, 2], 'one choice per project material, position-indexed')
  assert.deepEqual(choices.map((choice) => choice.filamentType), ['PLA', 'PLA'], 'classification rides along for the recommendation')
  // The editor targets no single plate, so every non-support material is a model candidate.
  assert.deepEqual(choices.map((choice) => choice.usedByPlateModels), [true, true])
})

test('an unavailable process blocks public slicing with an explanation', async () => {
  const client = seededClient()
  const project = fakeProject()
  let result: ReturnType<typeof useLocalSliceSettingsController> | null = null
  function Probe() {
    result = useLocalSliceSettingsController({ project, isMobileViewport: false, onClose: () => undefined })
    return null
  }
  await act(async () => {
    render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe)))
  })
  await act(async () => { result!.controller.setProcessProfileId('unavailable-process') })
  assert.equal(result!.slicingReady, false)
  assert.ok(result!.sliceDisabledReason)
  cleanup()
  client.clear()
})

test('a failed catalogue refresh blocks slicing even when cached presets remain', async () => {
  const client = seededClient()
  const project = fakeProject()
  let result: ReturnType<typeof useLocalSliceSettingsController> | null = null
  function Probe() {
    result = useLocalSliceSettingsController({ project, isMobileViewport: false, onClose: () => undefined })
    return null
  }
  await act(async () => {
    render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe)))
  })
  assert.equal(result!.slicingReady, true)
  await act(async () => {
    const query = client.getQueryCache().find({ queryKey: publicSlicingPresetsQueryOptions(TARGET_ID).queryKey })!
    query.setState({ status: 'error', error: new Error('Catalogue refresh failed') })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  assert.equal(result!.slicingReady, false)
  assert.equal(result!.sliceDisabledReason, 'Could not load slicing presets.')
  cleanup()
  client.clear()
})

test('a mix of two material types does not stop the slice settings, which cannot know if it is used', async () => {
  // The editor adds that stop itself, for the plates that print with the mix (`useEditorMixStop`).
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  seedCatalogue(client, [
    profile('machine', 'Bambu Lab X1 Carbon 0.4 nozzle', { defaultProcessProfile: '0.20mm Standard @BBL X1C' }),
    profile('process', '0.20mm Standard @BBL X1C', { layerHeight: 0.2 }),
    profile('filament', 'Bambu PLA Basic @BBL X1C', { filamentType: 'PLA' }),
    profile('filament', 'Bambu PETG HF @BBL X1C', { filamentType: 'PETG' })
  ])
  const project = fakeProject()
  const index = project.index as unknown as { projectFilaments: Array<Record<string, unknown>> }
  Object.assign(index.projectFilaments[1]!, { filamentType: 'PETG', filamentName: 'Bambu PETG HF' })
  index.projectFilaments.push({ ...index.projectFilaments[0], id: 3, mixedFilament: {
    componentIds: [1, 2], ratios: [0.5, 0.5], gradient: false, gradientRange: [0.1, 0.9], gradientCurve: null, gradientPerPart: false, issues: []
  } })
  let result: ReturnType<typeof useLocalSliceSettingsController> | null = null
  function Probe() {
    result = useLocalSliceSettingsController({ project, isMobileViewport: false, onClose: () => undefined })
    return null
  }
  await act(async () => { render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))) })
  assert.deepEqual(result!.controller.fileMaterialTypes, { 1: 'PLA', 2: 'PETG', 3: 'PLA' })
  // The mix is wrong all right: anything that prints with it is stopped.
  const { projectFilaments, materialOptions, filamentMaterialOptionIds } = result!.controller
  const inputs = { projectFilaments, materialOptions, materialOptionIds: filamentMaterialOptionIds, materialTypeFilters: {}, colors: {}, nozzleSizes: null }
  assert.equal(findSliceBlockingMix(inputs, () => true)?.number, 3)
  assert.equal(result!.sliceDisabledReason, null)
  client.clear()
})

test('add then remove a material moves the project filament count', async () => {
  const get = await renderController()
  assert.equal(get().projectFilaments.length, 2)
  await act(async () => { get().onAddFilament({ optionId: 'profile:pla-basic', color: '#123456', label: 'PLA' }) })
  assert.equal(get().projectFilaments.length, 3, 'a slot was appended')
  const addedId = get().projectFilaments[2]!.projectFilamentId
  await act(async () => { get().onRemoveFilament(addedId) })
  assert.equal(get().projectFilaments.length, 2, 'the added slot was removed')
})

for (const operation of ['reorder', 'remove', 'sync'] as const) {
  test(`the host waits for process resolution before material ${operation}`, async () => {
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { finish = resolve })
    mock.method(globalThis, 'fetch', async () => pending)
    const get = await renderController()
    await act(async () => { get().setProcessProfileId(buildBuiltinSlicingPresetId('process', '0.20mm Standard @BBL X1C')) })
    let checkpoints = 0
    await act(async () => {
      if (operation === 'reorder') get().onReorderFilament(0, 2, () => { ++checkpoints })
      if (operation === 'remove') get().onRemoveFilament(1, 2, () => { ++checkpoints })
      if (operation === 'sync') get().onSyncFilaments([{ projectFilamentId: 1, choice: { optionId: 'profile:pla-basic', color: '#123456', label: 'PLA' } }], () => { ++checkpoints })
    })
    assert.deepEqual(get().projectFilaments.map((slot) => slot.projectFilamentId), [1, 2])
    assert.equal(checkpoints, 0, 'no premature undo checkpoint')
    await act(async () => { finish(new Response(JSON.stringify({
      config: { support_filament: '2' }, baseConfig: { support_filament: '2' }, overriddenKeys: []
    }), { headers: { 'Content-Type': 'application/json' } })) })
    assert.equal(checkpoints, 1)
    assert.equal(get().processSettingOverrides.support_filament, operation === 'sync' ? '0' : '1')
    assert.deepEqual(get().projectFilaments.map((slot) => slot.projectFilamentId), operation === 'reorder' ? [2, 1] : operation === 'remove' ? [2] : [1])
  })
}

test('a delayed material gesture cannot replay over a later process edit', async () => {
  let finish!: (response: Response) => void
  mock.method(globalThis, 'fetch', () => new Promise<Response>((resolve) => { finish = resolve }))
  const get = await renderController()
  await act(async () => { get().setProcessProfileId(buildBuiltinSlicingPresetId('process', '0.20mm Standard @BBL X1C')) })
  let checkpoints = 0
  await act(async () => { get().onReorderFilament(0, 2, () => { ++checkpoints }) })
  await act(async () => { get().setProcessSettingOverrides({ support_filament: '1' }) })
  await act(async () => { finish(new Response(JSON.stringify({ config: { support_filament: '2' }, baseConfig: {}, overriddenKeys: [] }))) })
  assert.deepEqual(get().projectFilaments.map((slot) => slot.projectFilamentId), [1, 2])
  assert.equal(checkpoints, 0)
})

test('using a mix instead of a material waits for the process, then happens whole', async () => {
  let finish!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => { finish = resolve })
  mock.method(globalThis, 'fetch', async () => pending)
  const get = await renderController()
  await act(async () => { get().onAddFilament({ optionId: 'profile:pla-basic', color: '#123456', label: 'PLA' }) })
  await act(async () => { get().setProcessProfileId(buildBuiltinSlicingPresetId('process', '0.20mm Standard @BBL X1C')) })

  const mixIds: number[] = []
  const recipe = { componentIds: [1, 2], ratios: [0.5, 0.5], gradient: false, gradientRange: [0.1, 0.9] as [number, number], gradientCurve: null, gradientPerPart: false, issues: [] }
  await act(async () => {
    get().onReplaceWithMixedFilament({ projectFilamentId: null, color: '#808080', type: 'PLA', mixedFilament: recipe }, 3, (mixId) => { mixIds.push(mixId) })
  })
  // Nothing has changed while the process settings load: no half-done edit to lose the rest of.
  assert.deepEqual(get().projectFilaments.map((slot) => slot.projectFilamentId), [1, 2, 3])
  assert.deepEqual(mixIds, [])

  await act(async () => { finish(new Response(JSON.stringify({
    config: { support_filament: '3' }, baseConfig: { support_filament: '3' }, overriddenKeys: []
  }), { headers: { 'Content-Type': 'application/json' } })) })
  // The mix is in, the material is out, and the setting that named the material names the mix.
  assert.deepEqual(get().projectFilaments.map((slot) => slot.projectFilamentId), [1, 2, 4])
  assert.deepEqual(mixIds, [4])
  assert.equal(get().processSettingOverrides.support_filament, '3')
})

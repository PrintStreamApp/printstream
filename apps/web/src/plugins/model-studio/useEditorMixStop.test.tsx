import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { EditorState } from './lib/editorModel'

const dom = installJsdomGlobals()
const { cleanup, renderHook } = await import('@testing-library/react')
const { useEditorMixStop } = await import('./useEditorMixStop')

afterEach(cleanup)
after(() => dom.window.close())

/** Material 3 mixes a PLA and a PETG, which the engine slices and BambuStudio stops where it is used. */
const sliceConfig = {
  projectFilaments: [
    { projectFilamentId: 1, label: 'PLA', color: '#ff0000', nozzleId: null, usedOnSelectedPlate: true, mixedFilament: null },
    { projectFilamentId: 2, label: 'PETG', color: '#0000ff', nozzleId: null, usedOnSelectedPlate: true, mixedFilament: null },
    { projectFilamentId: 3, label: 'PLA', color: '#800080', nozzleId: null, usedOnSelectedPlate: true, mixedFilament: { componentIds: [1, 2], ratios: [0.5, 0.5] } }
  ],
  materialOptions: [], filamentMaterialOptionIds: {}, filamentMaterialTypeFilters: {}, filamentColors: {},
  fileMaterialTypes: { 1: 'PLA', 2: 'PETG' }
} as unknown as SliceSettingsController

/** Two plates with one object each, printed in the given materials. */
function scene(first: number, second: number): EditorState {
  const plate = (index: number, filamentId: number) => ({
    index,
    instances: [{ source: { kind: 'object' }, objectId: index * 10, filamentId,
      parts: [{ partIndex: 0, filamentId, entryPath: '3D/a.model', componentObjectId: index }] }]
  })
  return { plates: [plate(1, first), plate(2, second)] } as unknown as EditorState
}

function renderStop(state: EditorState, sourcePaintByMesh = new Map<string, Set<number>>()) {
  return renderHook(() => useEditorMixStop({
    state, plate: state.plates[0]!, sliceConfig, sourcePaintByMesh, paintRevision: 0,
    bakedSupportIds: undefined, bakedFeatureIds: undefined
  })).result.current
}
const REASON = 'Material 3 is a mix that cannot be printed. Material 1 (PLA) and material 2 (PETG) cannot be mixed. Choose materials of one type. Edit the mix or remove it.'

test('a wrong-type mix nothing prints with does not stop a slice', () => {
  // An unsliced project used to count as using every material, which refused the whole project over
  // a mix nobody had put on anything.
  const stop = renderStop(scene(1, 2))
  assert.deepEqual([stop.plateReason, stop.allPlatesReason, stop.mixInUse(3)], [null, null, false])
})

test('a wrong-type mix stops the plate that prints with it, and slicing every plate', () => {
  const onCurrent = renderStop(scene(3, 1))
  assert.equal(onCurrent.plateReason, REASON)
  assert.equal(onCurrent.allPlatesReason, REASON)

  const onAnother = renderStop(scene(1, 3))
  assert.equal(onAnother.plateReason, null)
  assert.equal(onAnother.allPlatesReason, REASON)
  assert.equal(onAnother.mixInUse(3), true)
})

test('an area painted in the source file counts as printing with the mix', () => {
  const stop = renderStop(scene(1, 1), new Map([['3D/a.model:1', new Set([3])]]))
  assert.equal(stop.plateReason, REASON)
})

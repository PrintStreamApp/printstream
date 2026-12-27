import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { LibraryFile, MixedFilamentConfig, ThreeMfIndex } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { SliceProjectFilament } from './useMaterialSlots'

const dom = installJsdomGlobals()
const { renderHook, act, cleanup } = await import('@testing-library/react')
const { useMaterialSlots } = await import('./useMaterialSlots')

afterEach(() => { cleanup() })
after(() => { dom.window.close() })

const FILE = { id: 'f1', name: 'Widget.3mf', kind: '3mf', projectFilamentChips: [] } as unknown as LibraryFile
const slot = (projectFilamentId: number, color: string): SliceProjectFilament =>
  ({ projectFilamentId, label: 'PLA', color, nozzleId: null, usedOnSelectedPlate: true })
const recipe = (componentIds: number[]): MixedFilamentConfig => ({
  componentIds,
  ratios: componentIds.map(() => 1 / componentIds.length),
  gradient: false, gradientRange: [0.1, 0.9], gradientCurve: null, gradientPerPart: false, issues: []
})

function renderSlots() {
  const removed: Array<[number, number | undefined]> = []
  const moved: Array<ReadonlyMap<number, number>> = []
  const props = {
    file: FILE,
    bakedIndex: null as ThreeMfIndex | null,
    baseProjectFilaments: [slot(1, '#111111'), slot(2, '#222222'), slot(3, '#333333')],
    filamentProfiles: [],
    compatibleFilamentProfiles: [],
    materialOptions: [],
    selectedMachineProfile: null,
    onFilamentRemoved: (position: number, replacement?: number) => { removed.push([position, replacement]) },
    onFilamentReordered: (remap: ReadonlyMap<number, number>) => { moved.push(remap) }
  }
  const view = renderHook((p: typeof props) => useMaterialSlots(p), { initialProps: props })
  return { ...view, removed, moved }
}
const ids = (result: { current: ReturnType<typeof useMaterialSlots> }) =>
  result.current.projectFilaments.map((entry) => entry.projectFilamentId)

test('several materials added at once keep their order, their picks, and stay ahead of the mixes', () => {
  const { result, moved } = renderSlots()
  act(() => { result.current.handleUpsertMixedFilament({ projectFilamentId: null, color: '#555555', type: 'PLA', mixedFilament: recipe([1, 2]) }) })
  assert.deepEqual(ids(result), [1, 2, 3, 4])

  act(() => {
    result.current.handleAddFilament([
      { optionId: 'profile:kit', color: '#aa0000', label: 'PLA' },
      { optionId: 'profile:kit', color: '#00aa00', label: 'PLA' }
    ])
  })
  // Ids are handed out in the order given, and the mix (4) is still last.
  assert.deepEqual(ids(result), [1, 2, 3, 5, 6, 4])
  assert.deepEqual([5, 6].map((id) => result.current.filamentColors[id]), ['#aa0000', '#00aa00'])
  assert.deepEqual([5, 6].map((id) => result.current.filamentMaterialOptionIds[id]), ['profile:kit', 'profile:kit'])
  // Settings that name a place in the list hear about the mix moving once per added material.
  assert.equal(moved.length, 2)
  assert.equal(moved[0]?.get(4), 5)
})

test('a mix takes the place of a material in one edit', () => {
  const { result, removed } = renderSlots()
  const mixIds: number[] = []
  act(() => {
    result.current.handleReplaceWithMixedFilament(
      { projectFilamentId: null, color: '#555555', type: 'PLA', mixedFilament: recipe([1, 2]) },
      3,
      (mixId) => { mixIds.push(mixId) }
    )
  })

  // One render later the material is gone and the mix is there: no second step to lose.
  assert.deepEqual(ids(result), [1, 2, 4])
  assert.deepEqual(mixIds, [4])
  assert.deepEqual(result.current.projectFilaments[2]?.mixedFilament?.componentIds, [1, 2])
  // Position 3 goes, and what named it now names the mix, which was added one past the end.
  assert.deepEqual(removed, [[3, 4]])
})

test('a mix cannot replace a material it is made of, or one that is not there', () => {
  const { result, removed } = renderSlots()
  act(() => {
    result.current.handleReplaceWithMixedFilament({ projectFilamentId: null, color: '#555555', type: 'PLA', mixedFilament: recipe([1, 2]) }, 2)
    result.current.handleReplaceWithMixedFilament({ projectFilamentId: null, color: '#555555', type: 'PLA', mixedFilament: recipe([1, 2]) }, 9)
  })
  assert.deepEqual(ids(result), [1, 2, 3])
  assert.deepEqual(removed, [])
})

test('a new material never takes the number of a file material removed in this session', () => {
  // The file's own paint, and undo, still name material 3 after it is removed. The next id is
  // shared with whoever predicts it (an import that paints with materials it is about to add).
  const { result } = renderSlots()
  assert.equal(result.current.nextMaterialId, 4)
  act(() => { result.current.handleRemoveFilament(3) })
  assert.deepEqual(ids(result), [1, 2])
  assert.equal(result.current.nextMaterialId, 4)

  act(() => { result.current.handleAddFilament({ optionId: 'profile:a', color: '#aa0000', label: 'PLA' }) })
  assert.deepEqual(ids(result), [1, 2, 4])
  assert.equal(result.current.nextMaterialId, 5)
})

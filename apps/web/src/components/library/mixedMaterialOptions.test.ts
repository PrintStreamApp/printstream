import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ThreeMfIndex } from '@printstream/shared'
import type { SliceMaterialOption } from '../../lib/slicingPresetMatching'
import { buildMixedFilamentComponentOptions, fileFilamentTypes, findBrokenMixes, findSliceBlockingMix, mixesUsedByFile, NO_MIX_IN_USE,
  type MixedComponentOptionInputs } from './mixedMaterialOptions'
import type { SliceProjectFilament } from './useMaterialSlots'

const physical = (projectFilamentId: number, color: string): SliceProjectFilament =>
  ({ projectFilamentId, label: 'PLA', color, nozzleId: null, usedOnSelectedPlate: true })
const mix = (projectFilamentId: number, componentIds: number[]): SliceProjectFilament => ({
  ...physical(projectFilamentId, '#808080'),
  mixedFilament: {
    componentIds,
    ratios: componentIds.map(() => 1 / componentIds.length),
    gradient: false, gradientRange: [0.1, 0.9], gradientCurve: null, gradientPerPart: false, issues: []
  }
})
const option = (id: string, materialType: string, material = `Generic ${materialType}`) =>
  ({ id, materialType, material }) as SliceMaterialOption

/** Four physical materials and a mix of the first two, all PLA on one nozzle size. */
function project(overrides: Partial<MixedComponentOptionInputs> = {}): MixedComponentOptionInputs {
  return {
    projectFilaments: [physical(1, '#ff0000'), physical(2, '#00ff00'), physical(3, '#0000ff'), physical(4, '#ffff00'), mix(5, [1, 2])],
    materialOptions: [option('pla', 'PLA'), option('petg', 'PETG'), option('palette', 'PLA', 'Bambu PLA Palette @BBL H3C')],
    materialOptionIds: { 1: 'pla', 2: 'pla', 3: 'pla', 4: 'pla' },
    materialTypeFilters: {},
    colors: {},
    nozzleSizes: null,
    ...overrides
  }
}
const IN_USE = () => true
const broken = (inputs: MixedComponentOptionInputs) =>
  findBrokenMixes(inputs.projectFilaments, buildMixedFilamentComponentOptions(inputs)).map((entry) => [entry.number, entry.problem.kind])

test('a mix of materials that still go together is left alone', () => {
  assert.deepEqual(broken(project()), [])
  assert.equal(findSliceBlockingMix(project(), IN_USE), null)
})

test('a mix breaks when one of its materials gets another type', () => {
  // The same-type rule used to be checked only while making the mix; changing a material's preset
  // afterwards, or syncing the list from the printer, left a PLA and PETG mix unmarked.
  const retyped = project({ materialOptionIds: { 1: 'pla', 2: 'petg', 3: 'pla', 4: 'pla' } })
  assert.deepEqual(broken(retyped), [[5, 'type']])
  assert.deepEqual(findSliceBlockingMix(retyped, IN_USE), {
    number: 5,
    problem: 'Material 1 (PLA) and material 2 (PETG) cannot be mixed. Choose materials of one type.'
  })
})

test('a mix breaks when its materials print with different nozzle sizes, or one is gone', () => {
  assert.deepEqual(broken(project({ nozzleSizes: { 1: '0.4', 2: '0.2', 3: '0.4', 4: '0.4' } })), [[5, 'size']])
  // A removed material leaves BambuStudio's zero in the recipe.
  const withGap = project()
  assert.deepEqual(broken({ ...withGap, projectFilaments: [...withGap.projectFilaments.slice(0, 4), mix(5, [1, 0])] }), [[5, 'missing']])
})

test('more than three materials is shown but never stops a slice', () => {
  // Three is the limit of the mixing dialogs. BambuStudio's engine slices a mix of four.
  const inputs = project()
  const fourParts = { ...inputs, projectFilaments: [...inputs.projectFilaments.slice(0, 4), mix(5, [1, 2, 3, 4])] }
  assert.deepEqual(broken(fourParts), [[5, 'count']])
  assert.equal(findSliceBlockingMix(fourParts, IN_USE), null)
})

test('a wrong-type mix stops a slice only when what is sliced uses it', () => {
  // The engine slices a PLA and PETG mix, and BambuStudio refuses only a plate that prints with it.
  const retyped = project({ materialOptionIds: { 1: 'pla', 2: 'petg', 3: 'pla', 4: 'pla' } })
  assert.deepEqual(broken(retyped), [[5, 'type']], 'marked in the list either way')
  assert.equal(findSliceBlockingMix(retyped, NO_MIX_IN_USE), null)
  assert.equal(findSliceBlockingMix(retyped, (id) => id === 5)?.number, 5)
})

test('the file says which mixes the chosen plate prints with', () => {
  const plate = (index: number, ids: number[], isSliced = false) =>
    ({ index, weight: isSliced ? 10 : null, prediction: null, filaments: ids.map((id) => ({ id })) })
  const usedOn = (selectedPlate: number, plates: unknown[], settings: Partial<ThreeMfIndex> = {}) => mixesUsedByFile({
    plates, projectFilaments: [{ id: 1 }, { id: 2 }, { id: 5, mixedFilament: { componentIds: [1, 2] } }], ...settings
  } as unknown as ThreeMfIndex, selectedPlate)(5)

  // Unsliced, the plate lists what its objects are assigned. An unsliced project used to count as
  // using every material, which refused it over a mix nobody had put on anything.
  assert.equal(usedOn(1, [plate(1, [1, 2])]), false)
  assert.equal(usedOn(1, [plate(1, [1, 5])]), true)
  // A sliced plate lists what went into the mix, not the mix.
  assert.equal(usedOn(1, [plate(1, [1, 2], true)]), true)
  assert.equal(usedOn(1, [plate(1, [1], true)]), false)
  // Only the plate to slice counts, or every one when all are sliced.
  const second = [plate(1, [1]), plate(2, [5])]
  assert.deepEqual([usedOn(1, second), usedOn(2, second), usedOn(0, second)], [false, true, true])
  assert.equal(usedOn(1, [plate(1, [1])], { supportFilamentIds: [5] }), true)
})

test('a missing part and a nozzle-size mismatch stop a slice even for a mix nothing uses', () => {
  // The engine checks every mix in the project for both, whether or not it prints.
  assert.equal(findSliceBlockingMix(project({ nozzleSizes: { 1: '0.4', 2: '0.2', 3: '0.4', 4: '0.4' } }), NO_MIX_IN_USE)?.number, 5)
  const withGap = project()
  assert.equal(findSliceBlockingMix({ ...withGap, projectFilaments: [...withGap.projectFilaments.slice(0, 4), mix(5, [1, 0])] }, NO_MIX_IN_USE)?.number, 5)
})

test('the problem that matters most for slicing is the one named', () => {
  // Four parts (never a stop) on two nozzle sizes (always one): the sizes are what to fix.
  const inputs = project({ nozzleSizes: { 1: '0.4', 2: '0.2', 3: '0.4', 4: '0.4' } })
  assert.deepEqual(broken({ ...inputs, projectFilaments: [...inputs.projectFilaments.slice(0, 4), mix(5, [1, 2, 3, 4])] }), [[5, 'size']])
})

test('a material without a resolved preset is never judged by its name', () => {
  // Material 2 has no preset chosen, and its label is the file's preset NAME. Comparing that with
  // "PLA" told the user two PLA materials cannot be mixed.
  const named = project({ materialOptionIds: { 1: 'pla', 3: 'pla', 4: 'pla' } })
  named.projectFilaments = named.projectFilaments.map((filament) => filament.projectFilamentId === 2 ? { ...filament, label: 'My PLA @BBL X1C' } : filament)
  assert.deepEqual(broken(named), [])
  assert.equal(findSliceBlockingMix(named, IN_USE), null)

  // What the file records about it is used instead, when it records anything.
  assert.deepEqual(broken({ ...named, fileTypes: fileFilamentTypes([{ id: 2, filamentType: 'PLA' }]) }), [])
  assert.deepEqual(broken({ ...named, fileTypes: fileFilamentTypes([{ id: 2, filamentType: 'PETG' }]) }), [[5, 'type']])
})

test('shares the dialog would not offer do not stop a project made elsewhere', () => {
  const inputs = project()
  const uneven = mix(5, [1, 2])
  uneven.mixedFilament!.ratios = [0.05, 0.95]
  assert.deepEqual(broken({ ...inputs, projectFilaments: [...inputs.projectFilaments.slice(0, 4), uneven] }), [])
})

test('a material using the mixing kit preset is marked as such', () => {
  const options = buildMixedFilamentComponentOptions(project({ materialOptionIds: { 1: 'palette', 2: 'pla', 3: 'pla', 4: 'pla' } }))
  assert.deepEqual(options.map((entry) => entry.isPalette), [true, false, false, false])
})

test('support, see-through and multi-coloured materials are marked as unfit for colour matching', () => {
  const options = buildMixedFilamentComponentOptions({
    projectFilaments: [
      { projectFilamentId: 1, label: 'PLA', color: '#FFFFFF', nozzleId: null, sourceIndex: null },
      { projectFilamentId: 2, label: 'PLA-S', color: '#FFFFFF', nozzleId: null, sourceIndex: null },
      { projectFilamentId: 3, label: 'PLA', color: '#FF0000', nozzleId: null, sourceIndex: null },
      { projectFilamentId: 4, label: 'PLA', color: '#00FF00', nozzleId: null, sourceIndex: null },
      { projectFilamentId: 6, label: 'PETG', color: '#E8F4FF', nozzleId: null, sourceIndex: null },
      { projectFilamentId: 5, label: 'PVA', color: '#0000FF', nozzleId: null, sourceIndex: null }
    ] as never,
    materialOptions: [
      { id: 'silk', materialType: 'PLA', colors: ['#FF0000', '#0000FF'] },
      { id: 'clear', materialType: 'PETG', colors: ['#E8F4FF'], opacity: 0.4 }
    ] as never,
    materialOptionIds: { 3: 'silk', 6: 'clear' },
    materialTypeFilters: {},
    colors: { 4: '#123456', 6: '#E8F4FF' },
    // Material 4 was recoloured since, so what the file says about its colour no longer holds.
    fileOpacities: { 1: 0.5, 4: 0.5 },
    nozzleSizes: null,
    fileTypes: { 1: 'PLA', 2: 'PLA-S', 3: 'PLA', 4: 'PLA', 5: 'PVA' }
  })
  assert.deepEqual(options.map((option) => option.matchBlock), ['transparent', 'support', 'multicolor', undefined, 'transparent', undefined])
})

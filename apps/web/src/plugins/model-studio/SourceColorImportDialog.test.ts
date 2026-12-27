import assert from 'node:assert/strict'
import test from 'node:test'
import type { MixedFilamentComponentOption } from '../../lib/mixedFilamentDraft'
import {
  APPEND_SOURCE_COLOR,
  UNMATCHED_SOURCE_COLOR,
  closestSourceColorMaterials,
  matchSourceColorsToFilaments,
  planSourceColorImport,
  resolveUnmatchedSourceColors,
  sanitizeObjImportGammaPreference,
  shouldMapSourceColors,
  splitSourceColorPaintByPart,
  suggestSourceColorMixes,
  supportsSourceColorGamma,
  type SourceColorImportChoice,
  type SourceColorMaterial
} from './lib/sourceColorImport'

const red: SourceColorMaterial = { id: 2, number: 1, label: 'PLA', color: '#FF0000', colorName: 'Red' }
const blue: SourceColorMaterial = { id: 7, number: 2, label: 'PETG', color: '#0000FF', colorName: 'Blue' }
const yellow: SourceColorMaterial = { id: 8, number: 3, label: 'PLA', color: '#FCD300', colorName: 'Yellow' }
const component = (material: SourceColorMaterial, type = 'PLA'): MixedFilamentComponentOption =>
  ({ id: material.id, number: material.number, label: type, name: type, type, color: material.color ?? '#808080' })

const palette = (...colors: Array<[number, number, number]>) =>
  ({ clusters: colors.map((color, index) => ({ color, count: colors.length - index })), labels: [] })

test('source palettes take the material that looks closest, and none when nothing is close', () => {
  const quantized = palette([0.95, 0.05, 0], [0, 0.1, 0.9], [0, 0.8, 0.2])
  assert.deepEqual(matchSourceColorsToFilaments(quantized, [red, blue]), [2, 7, UNMATCHED_SOURCE_COLOR])
  // The closest material is still known, for the user who wants it anyway.
  assert.equal(closestSourceColorMaterials(quantized, [red, blue]).length, 3)
})

test('a physical material nearly as close as a mix is preferred to it', () => {
  const orangeMix: SourceColorMaterial = { id: 9, number: 3, label: 'PLA', color: '#FF7F00', colorName: null, mix: { componentIds: [2, 8], ratios: [0.5, 0.5] } }
  const orange: SourceColorMaterial = { id: 10, number: 4, label: 'PLA', color: '#FF8A08', colorName: 'Orange' }
  assert.deepEqual(matchSourceColorsToFilaments(palette([1, 0.5, 0]), [red, orangeMix, orange]), [10])
  assert.deepEqual(matchSourceColorsToFilaments(palette([1, 0.5, 0]), [red, orangeMix]), [9])
})

test('unmatched colours are settled in one go, within what the project can hold', () => {
  const quantized = palette([0, 0.8, 0.2], [1, 0.5, 0])
  const materials = [red, yellow]
  const closest = closestSourceColorMaterials(quantized, materials)
  const mixes = suggestSourceColorMixes(quantized, materials, [component(red), component(yellow)], null)
  // Red and yellow make an orange closer than either; nothing they make is closer to green.
  assert.equal(mixes[0], null)
  assert.deepEqual(mixes[1]?.componentIds, [2, 8])

  const settle = (resolution: 'closest' | 'append' | 'mix') => resolveUnmatchedSourceColors({
    resolution, mappings: [UNMATCHED_SOURCE_COLOR, UNMATCHED_SOURCE_COLOR], closest, mixes, materials
  })
  assert.deepEqual(settle('closest'), closest)
  assert.deepEqual(settle('append'), [APPEND_SOURCE_COLOR, APPEND_SOURCE_COLOR])
  // The colour no mix improves stays open, so the user still decides about it.
  assert.deepEqual(settle('mix'), [UNMATCHED_SOURCE_COLOR, mixes[1]])
})

test('adding materials stops at the 32 a project can hold and falls back to the closest', () => {
  const materials = Array.from({ length: 31 }, (_unused, index): SourceColorMaterial =>
    ({ id: index + 1, number: index + 1, label: 'PLA', color: '#FF0000', colorName: null }))
  const quantized = palette([0, 1, 0], [0, 0, 1])
  assert.deepEqual(resolveUnmatchedSourceColors({
    resolution: 'append',
    mappings: [UNMATCHED_SOURCE_COLOR, UNMATCHED_SOURCE_COLOR],
    closest: [1, 1],
    mixes: [null, null],
    materials
  }), [APPEND_SOURCE_COLOR, 1])
  assert.deepEqual(planSourceColorImport(
    { quantized, mappings: [APPEND_SOURCE_COLOR, APPEND_SOURCE_COLOR] }, materials, { 1: 'pla-preset' }
  ), { ok: false, error: 'This color mapping needs more filaments than a project can hold.' })
})

test('source-colour commit plans appended slots in the controller allocation order', () => {
  const plan = planSourceColorImport({
    quantized: palette([1, 0, 0], [0, 0, 1], [1, 0, 0]),
    mappings: [APPEND_SOURCE_COLOR, APPEND_SOURCE_COLOR, 2]
  }, [red, blue], { 2: 'pla-preset', 7: 'petg-preset' })

  assert.deepEqual(plan, {
    ok: true,
    filamentIds: [8, 9, 2],
    baseFilamentId: 8,
    appended: [
      { optionId: 'pla-preset', color: '#ff0000', label: 'PLA' },
      { optionId: 'petg-preset', color: '#0000ff', label: 'PETG' }
    ],
    mixes: []
  })
})

test('new mixes come after new materials, and a project mix keeps its id', () => {
  // Paint names materials by id, so adding a physical material in front of an existing mix must not
  // move what the mix is called.
  const existingMix: SourceColorMaterial = { id: 9, number: 3, label: 'PLA', color: '#7F7F00', colorName: null, mix: { componentIds: [2, 8], ratios: [0.3, 0.7] } }
  const materials = [red, yellow, existingMix]
  const orange = { kind: 'mix' as const, componentIds: [2, 8], shares: [60, 40], color: '#FF7F00' }
  const sameAsExisting = { kind: 'mix' as const, componentIds: [2, 8], shares: [30, 70], color: '#7F7F00' }

  const plan = planSourceColorImport({
    quantized: palette([1, 0.5, 0], [0, 1, 0], [1, 0.5, 0.1], [0.5, 0.5, 0], [0.5, 0.5, 0]),
    mappings: [orange, APPEND_SOURCE_COLOR, orange, sameAsExisting, 9]
  }, materials, { 2: 'pla-preset', 8: 'pla-preset' }, [component(red), component(yellow)])

  assert.equal(plan.ok, true)
  if (!plan.ok) return
  // 10 is the new physical material, 11 the one new mix both orange colours share.
  assert.deepEqual(plan.filamentIds, [11, 10, 11, 9, 9])
  assert.equal(plan.appended.length, 1)
  assert.deepEqual(plan.mixes.map((mix) => [mix.type, mix.mixedFilament.componentIds, mix.mixedFilament.ratios]), [['PLA', [2, 8], [0.6, 0.4]]])
})

test('new ids start where the material list says, not at the highest id still in it', () => {
  // The project had materials up to 9 and the highest was removed in this session: the list goes
  // on from 10. Counting from the materials still there painted with 9, the removed material's
  // number, and left the new material unused.
  const choice: SourceColorImportChoice = { quantized: palette([0, 1, 0], [1, 0.5, 0]), mappings: [APPEND_SOURCE_COLOR, { kind: 'mix', componentIds: [2, 8], shares: [60, 40], color: '#FF7F00' }] }
  const plan = planSourceColorImport(choice, [red, yellow], { 2: 'pla-preset', 8: 'pla-preset' }, [component(red), component(yellow)], 10)
  assert.equal(plan.ok && plan.filamentIds.join(','), '10,11')
  // Without a list to ask, one past the highest id is the same rule applied to what is known.
  const guessed = planSourceColorImport(choice, [red, yellow], { 2: 'pla-preset', 8: 'pla-preset' }, [component(red), component(yellow)])
  assert.equal(guessed.ok && guessed.filamentIds.join(','), '9,10')
})

test('a mapping with a colour left unmatched is refused', () => {
  const choice: SourceColorImportChoice = { quantized: palette([1, 0, 0]), mappings: [UNMATCHED_SOURCE_COLOR] }
  assert.deepEqual(planSourceColorImport(choice, [red], { 2: 'pla-preset' }), {
    ok: false,
    error: 'Choose a filament for every color first.'
  })
})

test('source-colour commit refuses append without a preset', () => {
  const choice: SourceColorImportChoice = { quantized: palette([1, 0, 0]), mappings: [APPEND_SOURCE_COLOR] }
  assert.deepEqual(planSourceColorImport(choice, [red], null), {
    ok: false,
    error: 'A matching material preset is needed before a new filament can be appended.'
  })
})

test('paint on a model of several solids is split by part, skipping helper volumes', () => {
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
  const parts = [
    { name: 'Body', triangleCount: 2, bounds, subtype: null },
    { name: 'Blocker', triangleCount: 5, bounds, subtype: 'support_blocker' },
    { name: 'Cap', triangleCount: 3, bounds, subtype: null }
  ]
  assert.deepEqual(splitSourceColorPaintByPart({ 0: 'a', 1: 'b', 2: 'c', 4: 'd' }, parts), {
    0: { 0: 'a', 1: 'b' },
    2: { 0: 'c', 2: 'd' }
  })
})

test('OBJ gamma correction restores only a persisted boolean', () => {
  assert.equal(sanitizeObjImportGammaPreference(true), true)
  assert.equal(sanitizeObjImportGammaPreference(false), false)
  assert.equal(sanitizeObjImportGammaPreference('true'), false)
  assert.equal(sanitizeObjImportGammaPreference(null), false)
})

test('vertex, material, and texture source colours open the mapping flow', () => {
  assert.equal(shouldMapSourceColors('vertex'), true)
  assert.equal(shouldMapSourceColors('material'), true)
  assert.equal(shouldMapSourceColors('texture'), true)
  assert.equal(shouldMapSourceColors(undefined), false)
})

test('gamma correction is limited to non-textured OBJ source colours', () => {
  assert.equal(supportsSourceColorGamma('obj', 'vertex'), true)
  assert.equal(supportsSourceColorGamma('obj', 'material'), true)
  assert.equal(supportsSourceColorGamma('obj', 'texture'), false)
  assert.equal(supportsSourceColorGamma('fbx', 'material'), false)
  assert.equal(supportsSourceColorGamma('gltf', 'texture'), false)
})

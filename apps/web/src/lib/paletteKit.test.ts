import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMeasuredMixTable } from '@printstream/shared'
import { matchColor, type MixedFilamentComponentOption } from './mixedFilamentDraft'
import { findPaletteKit, findPalettePreset, paletteKitRecipe, planPaletteKitAddition } from './paletteKit'
import type { SliceMaterialOption } from './slicingPresetMatching'

// An invented kit: five base colours and a few "measured" mixes. Bambu's own figures are read from
// the installed slicer and never stored in this repository.
const BASES = { teal: '#10A0A0', pink: '#D04080', gold: '#E0C020', ink: '#101010', snow: '#F0F0F0' }
const entry = (colors: string[], ratios: number[], measured: string) => ({
  mode: 'CMYKW', material: 'PLA Palette', source: 'measured', measured_rgb: measured,
  components: colors.map((rgb) => ({ rgb })), ratios
})
const table = parseMeasuredMixTable(JSON.stringify({ entries: [
  entry([BASES.teal, BASES.gold], [50, 50], '#60A848'),
  entry([BASES.pink, BASES.gold], [40, 60], '#D87038'),
  entry([BASES.ink, BASES.snow], [30, 70], '#909090'),
  entry([BASES.teal, BASES.pink, BASES.snow], [20, 30, 50], '#A080B0')
] }))

const material = (id: number, color: string, overrides: Partial<MixedFilamentComponentOption> = {}): MixedFilamentComponentOption =>
  ({ id, number: id, label: 'PLA', name: 'PLA', type: 'PLA', color, isPalette: true, ...overrides })
const fullKit = Object.values(BASES).map((color, index) => material(index + 1, color))

const preset = { id: 'profile:palette', source: 'manual', profileId: 'palette', material: 'Bambu PLA Palette @BBL H3C', materialType: 'PLA' } as SliceMaterialOption

test('the kit is known only from the slicer\'s measurements', () => {
  assert.equal(findPaletteKit(fullKit, null), null)
  assert.deepEqual(findPaletteKit(fullKit, table)?.colors.sort(), Object.values(BASES).sort())
})

test('a project holds the kit when all five colours use its preset on one nozzle size', () => {
  assert.equal(findPaletteKit(fullKit, table)?.slots?.size, 5)

  // A gold PETG is not the kit's gold.
  const withOtherGold = fullKit.map((entry) => entry.color === BASES.gold ? { ...entry, isPalette: false } : entry)
  const partial = findPaletteKit(withOtherGold, table)
  assert.equal(partial?.slots, null)
  assert.deepEqual(partial?.missingColors, [BASES.gold])

  // All five are there, but one is on another nozzle size: nothing to add, and no kit yet.
  const split = findPaletteKit(fullKit.map((entry, index) => ({ ...entry, nozzleSize: index === 0 ? '0.2' : '0.4' })), table)
  assert.equal(split?.slots, null)
  assert.deepEqual(split?.missingColors, [])
})

test('a complete kit answers with the closest measured recipe, in the project\'s own slots', () => {
  const kit = findPaletteKit(fullKit, table)
  assert.deepEqual(paletteKitRecipe('#D97139', kit, table), { componentIds: [2, 3], shares: [40, 60], color: '#D87038' })
  assert.deepEqual(matchColor('#D97139', fullKit, table), { componentIds: [2, 3], shares: [40, 60], color: '#D87038', isKitRecipe: true })
  // Without the measurements the same materials are still mixed, by prediction.
  assert.equal(matchColor('#D97139', fullKit, null)?.isKitRecipe, undefined)
  // Without the whole kit the ordinary search answers instead.
  assert.equal(paletteKitRecipe('#D97139', findPaletteKit(fullKit.slice(1), table), table), null)
})

test('only the missing colours are offered, when the printer has the preset and there is room', () => {
  const kit = findPaletteKit([material(1, BASES.teal), material(2, '#123456', { isPalette: false })], table)
  const plan = planPaletteKitAddition({ kit, preset, physicalCount: 2, mixCount: 0 })
  assert.equal(plan?.kind, 'add')
  assert.deepEqual(plan?.kind === 'add' && plan.choices.map((choice) => choice.color).sort(),
    [BASES.pink, BASES.gold, BASES.ink, BASES.snow].map((color) => color.toLowerCase()).sort())
  // In the order the measurements first name them.
  assert.deepEqual(plan?.kind === 'add' && plan.choices[0], { optionId: 'profile:palette', color: BASES.gold.toLowerCase(), label: 'PLA' })

  assert.equal(planPaletteKitAddition({ kit, preset: null, physicalCount: 2, mixCount: 0 }), null)
  assert.equal(planPaletteKitAddition({ kit: findPaletteKit(fullKit, table), preset, physicalCount: 5, mixCount: 0 }), null)
  // 32 physical materials, 64 mixes and 96 in all are the project's limits.
  assert.deepEqual(planPaletteKitAddition({ kit, preset, physicalCount: 29, mixCount: 0 }), { kind: 'no-room', needed: 4 })
  assert.deepEqual(planPaletteKitAddition({ kit, preset, physicalCount: 2, mixCount: 64 }), { kind: 'no-room', needed: 4 })
  assert.equal(planPaletteKitAddition({ kit, preset, physicalCount: 28, mixCount: 63 })?.kind, 'add')
})

test('the kit preset is found among the selected printer\'s presets by its name', () => {
  const other = { ...preset, id: 'profile:basic', material: 'Bambu PLA Basic @BBL H3C' }
  const loaded = { ...preset, id: 'ams:1', source: 'ams' } as SliceMaterialOption
  assert.equal(findPalettePreset([other, loaded, preset])?.id, 'profile:palette')
  assert.equal(findPalettePreset([other]), null)
})

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FILAMENT_MIXER_INTERCEPT, FILAMENT_MIXER_TERMS } from './generated/filament-mixer-model.generated.js'
import { canMixMaterialTypes, closestKitMix, mixFilamentColors, parseMeasuredMixTable, suggestFilamentMix } from './mixed-filament-color.js'

/** Two made-up measurements of one pair, and one simulated entry that must not count as measured. */
const table = parseMeasuredMixTable(JSON.stringify({
  entries: [
    { mode: 'CMYKW', material: 'PLA Palette', source: 'measured', components: [{ rgb: '#0000FF' }, { rgb: '#FFFF00' }], ratios: [20, 80], measured_rgb: '#80A040' },
    { mode: 'CMYKW', material: 'PLA Palette', source: 'measured', components: [{ rgb: '#FFFF00' }, { rgb: '#0000FF' }], ratios: [60, 40], measured_rgb: '#408060' },
    { mode: 'CMYW', material: 'PLA Basic', source: 'filament_mixer', components: [{ rgb: '#FF0000' }, { rgb: '#FFFFFF' }], ratios: [50, 50], measured_rgb: '#123456' },
    { mode: 'CMYW', components: [{ rgb: 'nonsense' }], ratios: [100] }
  ]
}))

test('colours mix as pigments do, not as light', () => {
  // The example in the model's own documentation: blue and yellow make green.
  assert.equal(mixFilamentColors(['#002185', '#FCD300'], [50, 50]), '#2F8D38')
  assert.equal(mixFilamentColors(['#FF0000', '#0000FF'], [100, 0]), '#FF0000', 'a colour with no share is left out')
  assert.equal(mixFilamentColors(['#ABCDEF80'], [100]), '#ABCDEF')
})

test('a measured mix wins over the prediction, in whichever order its colours are given', () => {
  assert.equal(mixFilamentColors(['#0000FF', '#FFFF00'], [20, 80], table), '#80A040')
  assert.equal(mixFilamentColors(['#FFFF00', '#0000FF'], [4, 1], table), '#80A040')
  assert.notEqual(mixFilamentColors(['#0000FF', '#FFFF00'], [30, 70], table), mixFilamentColors(['#0000FF', '#FFFF00'], [30, 70]))
  assert.equal(mixFilamentColors(['#FF0000', '#FFFFFF'], [50, 50], table), mixFilamentColors(['#FF0000', '#FFFFFF'], [50, 50]))
})

test('a file that is not a recipe table leaves every colour to the prediction', () => {
  for (const text of [null, '', 'not json', '[]', '{"entries":{}}']) assert.equal(parseMeasuredMixTable(text).mixes.length, 0)
})

test('the search finds green from blue and yellow, and returns a colour that is already loaded', () => {
  const materials = ['#FF0000', '#002185', '#FCD300', '#FCD300'].map((color, index) => ({ id: index + 1, color, type: 'PLA' }))
  const green = suggestFilamentMix('#2F8D38', materials)
  assert.deepEqual(green?.components.map(({ id, ratio }) => [id, ratio]), [[2, 50], [3, 50]])
  assert.deepEqual(suggestFilamentMix('#fcd300', materials)?.components, [{ id: 3, color: '#FCD300', ratio: 100 }])
  assert.equal(suggestFilamentMix('#2F8D38', materials.slice(2)), null, 'two spools of one colour cannot be mixed')
})

test('only one material family mixes, and a kit answers with its closest measured colour', () => {
  assert.equal(canMixMaterialTypes('PLA Basic', 'PLA Palette'), true)
  assert.equal(canMixMaterialTypes('PLA', 'PETG'), false)
  assert.equal(canMixMaterialTypes('', ''), false)
  assert.equal(closestKitMix('#7FA041', 'CMYKW', table)?.color, '#80A040')
  assert.equal(closestKitMix('#7FA041', 'RYBW', table), null)
})

test('the generated model matches the vendored BambuStudio source', async (t) => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const src = path.join(root, 'tmp/bambustudio-src')
  if (!existsSync(path.join(src, 'src/libslic3r/FilamentMixerModel.hpp'))) {
    t.skip('vendored BambuStudio source not present')
    return
  }
  const { extractFilamentMixerModel } = await import(path.join(root, 'scripts/dev/generate-filament-mixer-model.mjs')) as {
    extractFilamentMixerModel: (src: string) => unknown
  }
  assert.deepEqual({ intercept: FILAMENT_MIXER_INTERCEPT, terms: FILAMENT_MIXER_TERMS }, extractFilamentMixerModel(src),
    'Re-run scripts/dev/generate-filament-mixer-model.mjs')
})

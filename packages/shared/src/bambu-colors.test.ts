import assert from 'node:assert/strict'
import test from 'node:test'
import { BAMBU_COLOR_SWATCHES, bambuColorName, bambuColorsForMaterial, bambuMaterialFromPresetName } from './bambu-colors.js'

test('materials added since Bambu Studio 2.8 offer their own colours', () => {
  const offered = (preset: string) => bambuColorsForMaterial(bambuMaterialFromPresetName(preset)).length
  assert.equal(offered('Bambu PETG Matte @BBL X1C'), 17)
  assert.equal(offered('Bambu PLA Palette @BBL H3C'), 5)
  assert.ok(offered('Bambu PLA Pure @BBL X1C') >= 5)
  assert.equal(offered('Bambu TPU 75A (2.85mm) @BBL H2D'), 10)
  assert.equal(bambuColorName('#0090DA', 'PLA Palette'), 'Cyan')
})

test('a material lists each colour once', () => {
  const seen = BAMBU_COLOR_SWATCHES.map((swatch) => `${swatch.material} ${swatch.name} ${swatch.hex.toUpperCase()}`)
  assert.deepEqual(seen.filter((entry, index) => seen.indexOf(entry) !== index), [])
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { applyColorRegionMerges, mergeSmallColorRegions, quantizeTriangleCornerColors, smoothQuantizedTextureColors } from '@printstream/shared/three-mf'
import { computeSourceColorPalette, sourceColorPaletteTransfers, type SourceColorModel } from './sourceColorPalette'
import { requestSourceColorPalette } from './sourceColorPaletteClient'

/** A strip of `count` unit squares, two triangles each, coloured per square. */
function strip(squareColors: Array<[number, number, number]>, isTexture: boolean): SourceColorModel {
  const count = squareColors.length
  const positions: number[] = []
  for (let column = 0; column <= count; column += 1) positions.push(column, 0, 0, column, 1, 0)
  const indices: number[] = []
  const sourceColors: number[] = []
  for (let square = 0; square < count; square += 1) {
    const base = square * 2
    indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
    for (let corner = 0; corner < 6; corner += 1) sourceColors.push(...squareColors[square]!, 1)
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), sourceColors: Float32Array.from(sourceColors), isTexture }
}

const RED: [number, number, number] = [1, 0, 0]
const BLUE: [number, number, number] = [0, 0, 1]
const GREEN: [number, number, number] = [0, 1, 0]
const speckled = Array.from({ length: 60 }, (_unused, square): [number, number, number] => square === 30 ? GREEN : square < 30 ? RED : BLUE)

test('the palette worked out for the dialog is the quantizer\'s, with a merge plan for face colours', () => {
  const model = strip(speckled, false)
  const palette = computeSourceColorPalette(model, { count: 'auto', gammaCorrect: false, smoothLevel: 5 })
  assert.deepEqual(palette.quantized, quantizeTriangleCornerColors(model.sourceColors, 'auto'))
  assert.equal(palette.automaticCount, 3)
  // The same count is reported when another one is asked for, so the dialog can still name it.
  assert.equal(computeSourceColorPalette(model, { count: 2, gammaCorrect: false, smoothLevel: 5 }).automaticCount, 3)

  // Applying the plan is the whole merge, for every share the slider can ask for.
  const mesh = { positions: Array.from(model.positions), indices: Array.from(model.indices) }
  for (const percent of [0, 0.25, 1, 2, 5]) {
    assert.deepEqual(
      applyColorRegionMerges(palette.mergePlan, palette.quantized, percent),
      mergeSmallColorRegions(mesh, palette.quantized, percent)
    )
  }
  assert.equal(applyColorRegionMerges(palette.mergePlan, palette.quantized, 2).clusters.length, 2, 'the green square is merged away')
  assert.equal(sourceColorPaletteTransfers(palette).length, 5)
})

test('a texture is smoothed before its plan is made, at the level asked for', () => {
  const model = strip(speckled, true)
  const palette = computeSourceColorPalette(model, { count: 'auto', gammaCorrect: false, smoothLevel: 5 })
  const mesh = { indices: Array.from(model.indices) }
  assert.deepEqual(palette.quantized, smoothQuantizedTextureColors(mesh, quantizeTriangleCornerColors(model.sourceColors, 'auto'), 5))
})

test('colours per corner get a palette and no plan', () => {
  const model = strip([RED, BLUE], false)
  model.sourceColors.set([0, 1, 0, 1], 0)
  assert.equal(computeSourceColorPalette(model, { count: 'auto', gammaCorrect: false, smoothLevel: 0 }).mergePlan, null)
})

test('a request that is no longer wanted is abandoned, not answered', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    requestSourceColorPalette(strip(speckled, false), { count: 'auto', gammaCorrect: false, smoothLevel: 0 }, controller.signal),
    { name: 'AbortError' }
  )
  // Where there is no worker (this test runner) the same work is done in place.
  const palette = await requestSourceColorPalette(strip(speckled, false), { count: 'auto', gammaCorrect: false, smoothLevel: 0 })
  assert.equal(palette.quantized.clusters.length, 3)
})

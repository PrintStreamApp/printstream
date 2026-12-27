import assert from 'node:assert/strict'
import { test } from 'node:test'
import { brushRadiusFor, DEFAULT_BRUSH_RADIUS_MM, DEFAULT_HEIGHT_BAND_MM, MAX_BRUSH_RADIUS_MM, minBrushRadius } from './paintBrushLimits'

test('the brushes have the sizes BambuStudio gives them', () => {
  assert.equal(DEFAULT_BRUSH_RADIUS_MM, 1)
  assert.equal(DEFAULT_HEIGHT_BAND_MM, 0.2)
  assert.equal(minBrushRadius('color'), 0.1)
  assert.equal(minBrushRadius('supports'), 0.4)
  assert.equal(MAX_BRUSH_RADIUS_MM, 8)
})

test('a fine colour brush becomes the smallest one a coarser layer allows', () => {
  assert.equal(brushRadiusFor('color', 0.1), 0.1)
  assert.equal(brushRadiusFor('seam', 0.1), 0.4)
  assert.equal(brushRadiusFor('seam', 20), 8)
})

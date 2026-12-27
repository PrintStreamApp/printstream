import assert from 'node:assert/strict'
import test from 'node:test'
import { decodePaintTree } from './triangle-paint-codec.js'
import {
  buildImportedColorPaint,
  countSourceColors,
  quantizeTriangleCornerColors,
  smoothQuantizedTextureColors
} from './source-color-paint.js'

test('source colours cluster deterministically and leave transparent corners undefined', () => {
  const rgba = [
    1, 0, 0, 1, 0.95, 0, 0, 1, 0, 0, 1, 1,
    0, 0, 0, 0
  ]
  const first = quantizeTriangleCornerColors(rgba, 2)
  const second = quantizeTriangleCornerColors(rgba, 2)
  assert.deepEqual(first, second)
  assert.equal(first.clusters.length, 2)
  assert.deepEqual(first.clusters.map((cluster) => cluster.count), [2, 1])
  assert.equal(first.labels[0], first.labels[1])
  assert.equal(first.labels[3], -1)
})

test('source colour quantization validates its bounded wire inputs', () => {
  assert.throws(() => quantizeTriangleCornerColors([1, 0, 0], 2), /RGBA/)
  assert.throws(() => quantizeTriangleCornerColors([1, 0, 0, 1], 97), /between 1 and 96/)
})

/** `count` opaque corners running from black to a bright colour, each a distinct colour. */
function rampColors(count: number): number[] {
  return Array.from({ length: count }, (_unused, index) => [index / count, (index * 7 % count) / count, 0.5, 1]).flat()
}

test('automatic colour reduction keeps a small palette whole and shrinks a large one', () => {
  const few = quantizeTriangleCornerColors(rampColors(20), 'auto')
  assert.equal(few.clusters.length, 20)

  const many = quantizeTriangleCornerColors(rampColors(200), 'auto')
  assert.ok(many.clusters.length < 200 && many.clusters.length <= 96, `kept ${many.clusters.length}`)
  assert.deepEqual(many, quantizeTriangleCornerColors(rampColors(200), 'auto'))
  assert.equal(many.clusters.reduce((sum, cluster) => sum + cluster.count, 0), 200)
})

test('a requested colour count above 32 is honoured, for projects that mix materials', () => {
  const quantized = quantizeTriangleCornerColors(rampColors(200), 64)
  assert.ok(quantized.clusters.length > 32 && quantized.clusters.length <= 64, `kept ${quantized.clusters.length}`)
  assert.equal(countSourceColors(rampColors(200)), 96)
  assert.equal(countSourceColors(rampColors(20)), 20)
})

test('colours are grouped by how they look, not by their RGB numbers', () => {
  // Two dark blues that RGB distance puts far apart look alike; the yellow and the white, close in
  // RGB terms compared with them, do not.
  const quantized = quantizeTriangleCornerColors([
    0, 0, 0.35, 1,
    0, 0, 0.6, 1,
    1, 1, 0.55, 1
  ], 2)
  assert.equal(quantized.labels[0], quantized.labels[1])
  assert.notEqual(quantized.labels[0], quantized.labels[2])
})

test('texture smoothing removes a face island while level zero preserves it', () => {
  const mesh = { indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] }
  const quantized = {
    clusters: [
      { color: [1, 0, 0] as [number, number, number], count: 3 },
      { color: [0, 0, 1] as [number, number, number], count: 9 }
    ],
    labels: [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]
  }

  assert.equal(smoothQuantizedTextureColors(mesh, quantized, 0), quantized)
  assert.deepEqual(smoothQuantizedTextureColors(mesh, quantized, 1), {
    clusters: [{ color: [0, 0, 1], count: 12 }],
    labels: new Array(12).fill(0)
  })
})

test('paint authoring emits whole, two-colour, and three-colour Bambu trees', () => {
  const mesh = {
    positions: [0, 0, 0, 3, 0, 0, 0, 1, 0, 0, 0, 0, 3, 0, 0, 0, 1, 0, 0, 0, 0, 3, 0, 0, 0, 1, 0],
    indices: [0, 1, 2, 3, 4, 5, 6, 7, 8]
  }
  const paint = buildImportedColorPaint(mesh, [0, 0, 0, 0, 1, 1, 0, 1, 2], [2, 3, 4], 1)
  assert.deepEqual(decodePaintTree(paint[0]!), { kind: 'leaf', state: 2 })
  assert.deepEqual(decodePaintTree(paint[1]!), {
    kind: 'split', splits: 2, special: 0, children: [
      { kind: 'leaf', state: 2 }, { kind: 'leaf', state: 3 }, { kind: 'leaf', state: 3 }
    ]
  })
  assert.equal((decodePaintTree(paint[2]!) as { kind: string; splits: number }).splits, 3)
})

test('paint authoring omits triangles that resolve entirely to the base filament', () => {
  const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }
  assert.deepEqual(buildImportedColorPaint(mesh, [-1, -1, -1], [], 1), {})
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  indexTriangleSoup,
  simplifyTriangleSoup,
  simplifyTargetTriangleCount
} from './meshSimplify'

test('decimate ratio matches BambuStudio reduction semantics', () => {
  assert.equal(simplifyTargetTriangleCount(1_000, 0), 1_000)
  assert.equal(simplifyTargetTriangleCount(1_000, 50), 500)
  assert.equal(simplifyTargetTriangleCount(1_000, 100), 4)
})

test('triangles that touch share their corners', () => {
  const soup = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    1, 0, 0, 1, 1, 0, 0, 1, 0
  ])
  const indexed = indexTriangleSoup(soup)
  assert.equal(indexed.positions.length / 3, 4)
})

test('decimation executes the meshoptimizer path and reaches the requested count', async () => {
  const vertices = [
    -1, -1, -1,
    1, -1, -1,
    1, 1, -1,
    -1, 1, -1,
    -1, -1, 1,
    1, -1, 1,
    1, 1, 1,
    -1, 1, 1
  ]
  const faces = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7
  ]
  const soup = new Float32Array(faces.flatMap((vertex) => vertices.slice(vertex * 3, vertex * 3 + 3)))
  const result = await simplifyTriangleSoup(soup, {
    mode: 'ratio',
    detail: 'medium',
    ratio: 50
  })

  assert.equal(result.triangleCount, 6)
  assert.equal(result.soup.length, 54)
})

test('extreme decimation keeps a printable result', async () => {
  const vertices = [
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
    -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1
  ]
  const faces = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7
  ]
  const soup = new Float32Array(faces.flatMap((vertex) => vertices.slice(vertex * 3, vertex * 3 + 3)))
  const result = await simplifyTriangleSoup(soup, { mode: 'ratio', detail: 'medium', ratio: 100 })

  assert.ok(result.triangleCount >= 4)
  assert.ok(result.triangleCount < 12, 'it still simplifies')
})

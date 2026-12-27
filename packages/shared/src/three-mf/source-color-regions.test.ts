import assert from 'node:assert/strict'
import test from 'node:test'
import { deltaE2000, rgbToLab } from '../color-distance.js'
import type { QuantizedSourceColors } from './source-color-paint.js'
import { applyColorRegionMerges, mergeSmallColorRegions, planColorRegionMerges } from './source-color-regions.js'

/**
 * A flat strip of `count` unit squares along X, two triangles each, sharing vertices so that
 * neighbouring squares are connected. Returns the mesh and a helper to label squares.
 */
function strip(count: number) {
  const positions: number[] = []
  for (let column = 0; column <= count; column += 1) positions.push(column, 0, 0, column, 1, 0)
  const indices: number[] = []
  for (let square = 0; square < count; square += 1) {
    const base = square * 2
    indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
  }
  const labels = (squares: readonly number[]) => squares.flatMap((label) => new Array<number>(6).fill(label))
  return { mesh: { positions, indices }, labels }
}

const RED: [number, number, number] = [1, 0, 0]
const DARK_RED: [number, number, number] = [0.8, 0, 0]
const BLUE: [number, number, number] = [0, 0, 1]

test('a small colour island is merged into the neighbour it looks most like', () => {
  const { mesh, labels } = strip(40)
  // Blue squares, one dark red square, then red squares: the speck borders both equally.
  const squares = Array.from({ length: 40 }, (_unused, square) => square < 19 ? 2 : square === 19 ? 1 : 0)
  const quantized = {
    clusters: [{ color: RED, count: 120 }, { color: DARK_RED, count: 6 }, { color: BLUE, count: 114 }],
    labels: labels(squares)
  }

  assert.equal(mergeSmallColorRegions(mesh, quantized, 0), quantized)
  const merged = mergeSmallColorRegions(mesh, quantized, 5)
  assert.deepEqual(merged.clusters, [{ color: RED, count: 126 }, { color: BLUE, count: 114 }])
  assert.deepEqual(merged.labels, labels(squares.map((label) => label === 2 ? 1 : 0)))
})

test('an island at or above the chosen share keeps its colour', () => {
  const { mesh, labels } = strip(10)
  const squares = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0]
  const quantized = { clusters: [{ color: RED, count: 54 }, { color: BLUE, count: 6 }], labels: labels(squares) }
  // One square of ten is 10% of the surface, above the 5% the control allows.
  assert.deepEqual(mergeSmallColorRegions(mesh, quantized, 5), quantized)
})

test('a separate shell keeps its colour however small it is', () => {
  const positions = [0, 0, 0, 100, 0, 0, 0, 100, 0, 500, 0, 0, 501, 0, 0, 500, 1, 0]
  const quantized = {
    clusters: [{ color: RED, count: 3 }, { color: BLUE, count: 3 }],
    labels: [0, 0, 0, 1, 1, 1]
  }
  assert.deepEqual(mergeSmallColorRegions({ positions, indices: [0, 1, 2, 3, 4, 5] }, quantized, 5), quantized)
})

test('colours stored per corner are left alone', () => {
  const quantized = { clusters: [{ color: RED, count: 2 }, { color: BLUE, count: 1 }], labels: [0, 0, 1] }
  assert.equal(mergeSmallColorRegions({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }, quantized, 5), quantized)
})

/**
 * The merge written the obvious way, for one share at a time: find the islands, then again and
 * again fold the smallest one that has a neighbour into the neighbour it shares the longest border
 * with, similar colours counting for more, until the smallest is as large as the share.
 *
 * Slow and plain on purpose. The planned merge has to give the same answer for every share.
 */
function mergeDirectly(mesh: { positions: number[]; indices: number[] }, quantized: QuantizedSourceColors, percent: number): number[] {
  const faceCount = mesh.indices.length / 3
  const point = (vertex: number) => [mesh.positions[vertex * 3]!, mesh.positions[vertex * 3 + 1]!, mesh.positions[vertex * 3 + 2]!]
  const distance = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
  const area = (face: number) => {
    const [a, b, c] = [0, 1, 2].map((corner) => point(mesh.indices[face * 3 + corner]!)) as [number[], number[], number[]]
    const [ab, bc, ca] = [distance(a, b), distance(b, c), distance(c, a)]
    const half = (ab + bc + ca) / 2
    return Math.sqrt(Math.max(0, half * (half - ab) * (half - bc) * (half - ca)))
  }
  const sharedEdge = (first: number, second: number) => {
    const a = [0, 1, 2].map((corner) => mesh.indices[first * 3 + corner]!)
    const shared = [0, 1, 2].map((corner) => mesh.indices[second * 3 + corner]!).filter((vertex) => a.includes(vertex))
    return shared.length === 2 ? distance(point(shared[0]!), point(shared[1]!)) : 0
  }

  // Islands: faces of one colour joined by shared edges.
  const island = quantized.labels.filter((_label, corner) => corner % 3 === 0).map((_label, face) => face)
  const find = (face: number): number => island[face] === face ? face : (island[face] = find(island[face]!))
  const label = (face: number) => quantized.labels[face * 3]!
  for (let a = 0; a < faceCount; a += 1) {
    for (let b = a + 1; b < faceCount; b += 1) if (label(a) === label(b) && sharedEdge(a, b) > 0) island[find(b)] = find(a)
  }
  const colour = new Map<number, number>()
  for (let face = 0; face < faceCount; face += 1) colour.set(find(face), label(face))

  const labs = quantized.clusters.map((cluster) => rgbToLab(cluster.color[0] * 255, cluster.color[1] * 255, cluster.color[2] * 255))
  const total = Array.from({ length: faceCount }, (_unused, face) => area(face)).reduce((sum, value) => sum + value, 0)
  for (;;) {
    const roots = [...new Set(island.map((_root, face) => find(face)))]
    const areaOf = (root: number) => island.reduce((sum, _root, face) => find(face) === root ? sum + area(face) : sum, 0)
    const border = (a: number, b: number) => {
      let length = 0
      for (let f = 0; f < faceCount; f += 1) for (let g = 0; g < faceCount; g += 1) if (find(f) === a && find(g) === b) length += sharedEdge(f, g)
      return length
    }
    const candidates = roots
      .map((root) => ({ root, area: areaOf(root), neighbours: roots.filter((other) => other !== root && border(root, other) > 0) }))
      .filter((entry) => entry.neighbours.length > 0)
      .sort((a, b) => a.area - b.area || a.root - b.root)
    const smallest = candidates[0]
    if (!smallest || smallest.area >= percent / 100 * total) break

    const score = (other: number) => border(smallest.root, other) / (1 + (deltaE2000(labs[colour.get(smallest.root)!]!, labs[colour.get(other)!]!) / 10) ** 2)
    const target = smallest.neighbours.sort((a, b) => score(b) - score(a) || areaOf(b) - areaOf(a) || a - b)[0]!
    // The island takes its neighbour's colour, and so joins every island of that colour it touches.
    const joined = [target, ...smallest.neighbours.filter((other) => other !== target && colour.get(other) === colour.get(target))]
    const lowest = Math.min(smallest.root, ...joined)
    colour.set(lowest, colour.get(target)!)
    for (const root of [smallest.root, ...joined]) island[root] = lowest
  }
  return Array.from({ length: faceCount }, (_unused, face) => colour.get(find(face))!)
}

test('choosing a share from the plan gives what merging at that share does', () => {
  // An uneven sheet, so that no two islands are the same size by accident, speckled with colours.
  let seed = 4321
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
  const width = 6
  const positions: number[] = []
  for (let y = 0; y <= width; y += 1) for (let x = 0; x <= width; x += 1) positions.push(x + random() * 0.4, y + random() * 0.4, random())
  const indices: number[] = []
  for (let y = 0; y < width; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = y * (width + 1) + x
      indices.push(a, a + 1, a + width + 2, a, a + width + 2, a + width + 1)
    }
  }
  const faceLabels = Array.from({ length: indices.length / 3 }, (_unused, face) => random() < 0.25 ? 1 + Math.floor(random() * 3) : face % 12 < 6 ? 0 : 4)
  const quantized: QuantizedSourceColors = {
    clusters: [[1, 0, 0], [0.9, 0.1, 0], [0, 0, 1], [0, 1, 0], [1, 1, 1]].map((color) => ({ color: color as [number, number, number], count: 0 })),
    labels: faceLabels.flatMap((label) => [label, label, label])
  }
  const mesh = { positions, indices }

  // Planned once, from typed arrays as a worker has them, then read for every share.
  const plan = planColorRegionMerges({ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) }, quantized)
  assert.ok(plan && plan.mergedRegion.length > 5, 'the sheet has plenty to merge')
  for (const percent of [0.1, 0.25, 0.5, 1, 1.5, 2.5, 4, 5]) {
    const planned = applyColorRegionMerges(plan, quantized, percent)
    const expected = mergeDirectly(mesh, quantized, percent)
    const plannedFaceColors = planned.labels.filter((_label, corner) => corner % 3 === 0).map((label) => planned.clusters[label]!.color)
    assert.deepEqual(plannedFaceColors, expected.map((label) => quantized.clusters[label]!.color), `at ${percent}%`)
    assert.deepEqual(planned, mergeSmallColorRegions(mesh, quantized, percent))
  }
})

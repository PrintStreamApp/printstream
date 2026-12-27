/**
 * Finds where an object needs brim ears: the sharp corners of its outline on the bed.
 *
 * A port of BambuStudio's "Auto-generate points" (`GLGizmoBrimEars.cpp`, `first_layer_slicer`,
 * `generate_points` and `get_detection_radius_max`). Three differences: the outline is not grown by
 * Studio's 0.05 mm, which no ear would show; each loop is simplified from a real corner, so an ear is
 * never a little beside one; and a triangular outline gets an ear on all three
 * corners, where Studio loses the one its point list starts with.
 */
import * as THREE from 'three'
import { cutTriangleSoupAtZ } from './meshCut'
import { disjointPieces, planarClipBudget, subtractPieces, trianglePiece, type ConvexPiece } from './planarTriangleClip'

/** The height the outline is taken at, in mm above the bed. */
const OUTLINE_HEIGHT_MM = 0.1
/** Points this close are one point of the outline. */
const SAME_POINT_MM = 1e-3
/** The longest the detection radius may be. */
const MAX_DETECTION_RADIUS_MM = 100

export interface OutlinePoint { x: number; y: number }

/** One closed line of an outline, without its first point repeated. Outer lines run counter-clockwise, holes clockwise. */
export type OutlineLoop = OutlinePoint[]

/** The triangles that reach the outline height. Only those shape the outline, and a dense model has few of them. */
function trianglesAtOutline(soup: Float32Array): Float32Array {
  const kept: number[] = []
  for (let start = 0; start + 8 < soup.length; start += 9) {
    const heights = [soup[start + 2]!, soup[start + 5]!, soup[start + 8]!]
    if (Math.min(...heights) <= OUTLINE_HEIGHT_MM + SAME_POINT_MM && Math.max(...heights) >= OUTLINE_HEIGHT_MM - SAME_POINT_MM) kept.push(start)
  }
  const result = new Float32Array(kept.length * 9)
  kept.forEach((start, index) => result.set(soup.subarray(start, start + 9), index * 9))
  return result
}

/** A solid's cross-section at the outline height. */
function crossSection(soup: Float32Array): ConvexPiece[] {
  const { lower, lowerCapCount } = cutTriangleSoupAtZ(trianglesAtOutline(soup), OUTLINE_HEIGHT_MM)
  const pieces: ConvexPiece[] = []
  for (let start = lower.length - (lowerCapCount ?? 0) * 9; start < lower.length; start += 9) {
    const piece = trianglePiece(lower[start]!, lower[start + 1]!, lower[start + 3]!, lower[start + 4]!, lower[start + 6]!, lower[start + 7]!)
    if (piece) pieces.push(piece)
  }
  return pieces
}

/**
 * The outline an object prints on the bed: its printed parts as one shape, less its negative parts.
 *
 * @param printed Triangles of each printed part in plate space.
 */
export function firstLayerOutline(printed: readonly Float32Array[], negative: readonly Float32Array[] = []): OutlineLoop[] {
  const budget = planarClipBudget()
  const solid = disjointPieces(printed.map(crossSection), budget)
  return outlineOfPieces(subtractPieces(solid, negative.flatMap(crossSection), budget))
}

/** The lines around a set of pieces that lie side by side: every edge that has a piece on one side only. */
function outlineOfPieces(pieces: readonly ConvexPiece[]): OutlineLoop[] {
  const points = new Map<string, OutlinePoint>()
  const keyOf = (x: number, y: number) => `${Math.round(x / SAME_POINT_MM)},${Math.round(y / SAME_POINT_MM)}`
  const corners = pieces.map((piece) => {
    const keys: string[] = []
    for (let index = 0; index < piece.length; index += 2) {
      const key = keyOf(piece[index]!, piece[index + 1]!)
      if (!points.has(key)) points.set(key, { x: piece[index]!, y: piece[index + 1]! })
      if (keys[keys.length - 1] !== key) keys.push(key)
    }
    return keys
  })

  // Two pieces share an edge only where it is split at the same points, so split each at every point on it.
  const sorted = [...points].sort(([, a], [, b]) => a.x - b.x)
  const openEdges = new Map<string, Set<string>>()
  const addEdge = (from: string, to: string) => {
    if (openEdges.get(to)?.delete(from)) return
    const targets = openEdges.get(from) ?? new Set()
    targets.add(to)
    openEdges.set(from, targets)
  }
  for (const keys of corners) {
    keys.forEach((from, index) => {
      const to = keys[(index + 1) % keys.length]!
      if (from === to) return
      const stops = [from, ...pointsOnEdge(points.get(from)!, points.get(to)!, sorted), to]
      for (let stop = 1; stop < stops.length; stop += 1) addEdge(stops[stop - 1]!, stops[stop]!)
    })
  }
  return chainEdges(openEdges, points)
}

/** The keys of the points strictly between two others on a straight line, in order. */
function pointsOnEdge(from: OutlinePoint, to: OutlinePoint, sortedByX: ReadonlyArray<[string, OutlinePoint]>): string[] {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.hypot(dx, dy)
  const lastX = Math.max(from.x, to.x) + SAME_POINT_MM
  const found: Array<{ key: string; along: number }> = []
  for (let index = firstIndexFrom(sortedByX, Math.min(from.x, to.x) - SAME_POINT_MM); index < sortedByX.length; index += 1) {
    const [key, point] = sortedByX[index]!
    if (point.x > lastX) break
    const along = ((point.x - from.x) * dx + (point.y - from.y) * dy) / length
    const beside = Math.abs((point.x - from.x) * dy - (point.y - from.y) * dx) / length
    if (beside <= SAME_POINT_MM && along > SAME_POINT_MM && along < length - SAME_POINT_MM) found.push({ key, along })
  }
  return found.sort((a, b) => a.along - b.along).map((entry) => entry.key)
}

/** The first point whose x is at least `x`. */
function firstIndexFrom(sortedByX: ReadonlyArray<[string, OutlinePoint]>, x: number): number {
  let low = 0
  let high = sortedByX.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sortedByX[middle]![1].x < x) low = middle + 1
    else high = middle
  }
  return low
}

/** Follow directed edges into closed loops. A line that does not close is dropped. */
function chainEdges(edges: Map<string, Set<string>>, points: ReadonlyMap<string, OutlinePoint>): OutlineLoop[] {
  const takeNext = (from: string): string | undefined => {
    const next = edges.get(from)?.values().next().value
    if (next !== undefined) edges.get(from)!.delete(next)
    return next
  }
  const loops: OutlineLoop[] = []
  for (const start of edges.keys()) {
    for (let current = takeNext(start); current !== undefined; current = takeNext(start)) {
      const loop = [points.get(start)!]
      while (current !== undefined && current !== start) {
        loop.push(points.get(current)!)
        current = takeNext(current)
      }
      if (current === start && loop.length > 2) loops.push(loop)
    }
  }
  return loops
}

function signedArea(loop: OutlineLoop): number {
  return loop.reduce((sum, point, index) => {
    const next = loop[(index + 1) % loop.length]!
    return sum + point.x * next.y - next.x * point.y
  }, 0) / 2
}

/** Squared distance from a point to the line between two others. */
function distanceToLineSquared(point: OutlinePoint, from: OutlinePoint, to: OutlinePoint): number {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const lengthSquared = dx * dx + dy * dy
  const along = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared))
  return (point.x - from.x - along * dx) ** 2 + (point.y - from.y - along * dy) ** 2
}

/**
 * The loop, started at a real corner: its leftmost point, the lowest of those. The first point of a
 * loop always survives simplifying, so starting on a point along an edge could keep that one and
 * drop the corner beside it.
 */
function startedAtCorner(loop: OutlineLoop): OutlineLoop {
  let start = 0
  loop.forEach((point, index) => {
    const best = loop[start]!
    const isLevel = Math.abs(point.x - best.x) <= SAME_POINT_MM
    if (isLevel ? point.y < best.y : point.x < best.x) start = index
  })
  return [...loop.slice(start), ...loop.slice(0, start)]
}

/** The loop with the points left out that lie within `tolerance` of the simpler line (Douglas-Peucker). */
function simplifyLoop(loop: OutlineLoop, tolerance: number): OutlineLoop {
  const line = startedAtCorner(loop)
  const closed = [...line, line[0]!]
  const kept = new Set([0, closed.length - 1])
  const spans: Array<[number, number]> = [[0, closed.length - 1]]
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [from, to] = span
    let furthest = from
    let distance = 0
    for (let index = from + 1; index < to; index += 1) {
      const current = distanceToLineSquared(closed[index]!, closed[from]!, closed[to]!)
      if (current > distance) {
        distance = current
        furthest = index
      }
    }
    if (distance <= tolerance * tolerance) continue
    kept.add(furthest)
    spans.push([from, furthest], [furthest, to])
  }
  return closed.slice(0, -1).filter((_point, index) => kept.has(index))
}

/**
 * The corners that get an ear: those pointing out of the shape and sharper than `maxAngle` degrees.
 *
 * @param detectionRadius How far a point must stand out from the line beside it to count, in mm.
 */
export function brimEarCorners(outline: readonly OutlineLoop[], maxAngle: number, detectionRadius: number): OutlinePoint[] {
  const leastTurn = ((180 - maxAngle) * Math.PI) / 180
  const corners: OutlinePoint[] = []
  for (const loop of outline) {
    const line = detectionRadius > 0 ? simplifyLoop(loop, detectionRadius) : loop
    line.forEach((point, index) => {
      const before = line[(index + line.length - 1) % line.length]!
      const after = line[(index + 1) % line.length]!
      const a = new THREE.Vector2(point.x - before.x, point.y - before.y)
      const b = new THREE.Vector2(after.x - point.x, after.y - point.y)
      // Outer lines and holes run opposite ways round, so a left turn points outwards on both.
      const turn = Math.atan2(a.cross(b), a.dot(b))
      if (turn > 0 && turn > leastTurn) corners.push(point)
    })
  }
  return corners
}

/** The largest detection radius that still changes anything, which is where the slider ends. */
export function largestDetectionRadius(outline: readonly OutlineLoop[]): number {
  let largest = 0
  for (const loop of outline) {
    if (signedArea(loop) <= 0) continue
    const fewest = simplifyLoop(loop, MAX_DETECTION_RADIUS_MM).length
    let radius = 1
    while (radius < MAX_DETECTION_RADIUS_MM && simplifyLoop(loop, radius).length > fewest) radius += 1
    largest = Math.max(largest, radius)
  }
  return largest > 0 ? largest : MAX_DETECTION_RADIUS_MM
}

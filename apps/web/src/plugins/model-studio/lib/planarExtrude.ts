/**
 * Flat triangles becoming a closed, extruded solid.
 *
 * Shared by everything that reaches the editor already tessellated in the plane: SVG strokes, SVG
 * fills trimmed by a clip path, and SVG colour regions. Outlines that are still outlines go through
 * `THREE.ExtrudeGeometry` instead.
 *
 * **The result is closed by construction, not by tolerance.** Every corner is given ONE identity
 * first, and walls are then built from the edges the triangles leave over when each is walked in its
 * own direction. Whatever corners were merged to get there, the edges left over always form whole
 * loops, so every wall meets another. Deciding "the same edge" by rounding coordinates instead left
 * cracks: trimmed curves put corners a ten-thousandth of a millimetre apart, two different edges
 * between them rounded to one, and the wall that belonged there was never built.
 */

/**
 * Corners closer than this share of the artwork's extent are one corner: a few steps of the single
 * precision the result is written in, so two corners never come out of that rounding as one.
 */
const WELD_RATIO = 5e-7

type FlatTriangle = readonly [number, number, number]

/** Corners with one identity each, and what is near what. */
class CornerTable {
  readonly x: number[] = []
  readonly y: number[] = []
  private readonly cells = new Map<string, number[]>()

  /** @param distance Corners within this of each other, in either axis, are one. */
  constructor(private readonly distance: number, private readonly cellSize: number) {}

  private cellOf(value: number): number {
    return Math.floor(value / this.cellSize)
  }

  /** Corners whose cell lies within one of the box around two points. */
  *near(ax: number, ay: number, bx: number, by: number): Generator<number> {
    for (let cx = this.cellOf(Math.min(ax, bx)) - 1; cx <= this.cellOf(Math.max(ax, bx)) + 1; cx += 1) {
      for (let cy = this.cellOf(Math.min(ay, by)) - 1; cy <= this.cellOf(Math.max(ay, by)) + 1; cy += 1) {
        yield* this.cells.get(`${cx},${cy}`) ?? []
      }
    }
  }

  /** The identity of the corner at a point: the one already within reach, or a new one. */
  idOf(x: number, y: number): number {
    for (const known of this.near(x, y, x, y)) {
      if (Math.abs(this.x[known]! - x) <= this.distance && Math.abs(this.y[known]! - y) <= this.distance) return known
    }
    const id = this.x.length
    this.x.push(x)
    this.y.push(y)
    const key = `${this.cellOf(x)},${this.cellOf(y)}`
    const cell = this.cells.get(key)
    if (cell) cell.push(id)
    else this.cells.set(key, [id])
    return id
  }

  /**
   * The corner lying ON the edge between two others, nearest to the lower-numbered one, or null.
   *
   * Looked for from the same end whichever way a triangle walks the edge, so the two triangles that
   * share it always split it alike.
   */
  onEdge(from: number, to: number): number | null {
    const [a, b] = from < to ? [from, to] : [to, from]
    const [ax, ay] = [this.x[a]!, this.y[a]!]
    const dx = this.x[b]! - ax
    const dy = this.y[b]! - ay
    const length2 = dx * dx + dy * dy
    // Merging can have moved a corner this far off the edge it was on.
    const reach = this.distance * 2
    let best: number | null = null
    let bestT = Infinity
    for (const corner of this.near(ax, ay, this.x[b]!, this.y[b]!)) {
      if (corner === a || corner === b) continue
      const t = ((this.x[corner]! - ax) * dx + (this.y[corner]! - ay) * dy) / length2
      if (!(t > 0 && t < 1) || t >= bestT) continue
      const offX = ax + t * dx - this.x[corner]!
      const offY = ay + t * dy - this.y[corner]!
      if (offX * offX + offY * offY > reach * reach) continue
      bestT = t
      best = corner
    }
    return best
  }
}

/** The triangles by corner identity, all counter-clockwise, without those that merged to nothing. */
function weldedTriangles(source: ArrayLike<number>, corners: CornerTable): FlatTriangle[] {
  const triangles: FlatTriangle[] = []
  for (let i = 0; i < source.length; i += 9) {
    const [ax, ay, bx, by, cx, cy] = [source[i]!, source[i + 1]!, source[i + 3]!, source[i + 4]!, source[i + 6]!, source[i + 7]!]
    const isClockwise = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) < 0
    const a = corners.idOf(ax, ay)
    const b = corners.idOf(bx, by)
    const c = corners.idOf(cx, cy)
    if (a === b || b === c || c === a) continue
    triangles.push(isClockwise ? [a, c, b] : [a, b, c])
  }
  return triangles
}

/**
 * Split triangles until no corner sits in the middle of another triangle's edge.
 *
 * T-JUNCTIONS are what this removes, and they are not an edge-counting quirk: they are a hole in the
 * SURFACE. `pointsToStroke` draws a round cap or join as a fan whose centre vertex lands ON the
 * ribbon's end edge, so the ribbon triangle spans an edge that the fan covers with two shorter ones
 * and shares with neither. Left in, all three edges would be nobody's neighbour, and the long one
 * would grow a wall THROUGH the ribbon with material on both sides, which the slicer prints.
 *
 * One split at a time, re-examining the pieces, because a triangle can carry several T-junctions and
 * each split can expose the next. Every split point is an EXISTING corner, so the pass terminates.
 */
function conformTriangles(triangles: readonly FlatTriangle[], corners: CornerTable): FlatTriangle[] {
  const out: FlatTriangle[] = []
  const pending = [...triangles]
  // A backstop against a pathological input rather than an expected limit.
  const limit = pending.length * 64 + 1024
  for (let processed = 0; pending.length > 0 && processed < limit; processed += 1) {
    const triangle = pending.pop()!
    let isSplit = false
    for (let edge = 0; edge < 3 && !isSplit; edge += 1) {
      const from = triangle[edge]!
      const to = triangle[(edge + 1) % 3]!
      const opposite = triangle[(edge + 2) % 3]!
      const middle = corners.onEdge(from, to)
      if (middle === null) continue
      isSplit = true
      // Fanned from the corner OPPOSITE the split edge, which keeps both halves wound as the
      // original was. When that corner is itself what lies on the edge, the triangle is a sliver
      // with nothing in it and both halves vanish; its neighbours split the same way.
      if (opposite !== middle) pending.push([from, middle, opposite], [middle, to, opposite])
    }
    if (!isSplit) out.push(triangle)
  }
  // Anything still pending on the backstop is kept unsplit: a partition wall too many, but closed.
  return [...out, ...pending]
}

/** Each edge walked more often one way than the other, in that direction, with how much more often. */
function boundaryEdges(triangles: readonly FlatTriangle[]): Array<{ from: number; to: number; times: number }> {
  const net = new Map<string, { from: number; to: number; times: number }>()
  for (const triangle of triangles) {
    for (let edge = 0; edge < 3; edge += 1) {
      const from = triangle[edge]!
      const to = triangle[(edge + 1) % 3]!
      const key = from < to ? `${from},${to}` : `${to},${from}`
      const seen = net.get(key)
      if (!seen) net.set(key, { from, to, times: 1 })
      else seen.times += seen.from === from ? 1 : -1
    }
  }
  return [...net.values()]
    .filter((edge) => edge.times !== 0)
    .map((edge) => (edge.times > 0 ? edge : { from: edge.to, to: edge.from, times: -edge.times }))
}

/**
 * Give flat triangles (x,y,z triples at z = 0) a thickness, centred on z = 0, with every face
 * pointing outward.
 *
 * The triangles may touch but should not overlap. Takes any numeric array because trimmed artwork
 * arrives in double precision, which is kept until the result is written.
 */
export function extrudePlanarTriangles(source: ArrayLike<number>, thickness: number): Float32Array {
  let extent = 0
  for (let i = 0; i < source.length; i += 3) extent = Math.max(extent, Math.abs(source[i]!), Math.abs(source[i + 1]!))
  if (extent === 0) return new Float32Array(0)

  // A grid, so that an edge is only tested against the corners near it: on real artwork every
  // corner against every edge is millions of tests.
  const corners = new CornerTable(extent * WELD_RATIO, extent / 128)
  const triangles = conformTriangles(weldedTriangles(source, corners), corners)

  const half = thickness / 2
  const out: number[] = []
  const push = (corner: number, z: number) => { out.push(corners.x[corner]!, corners.y[corner]!, z) }
  for (const [a, b, c] of triangles) {
    // The top cap keeps the winding; the bottom is reversed so it faces the other way.
    push(a, half); push(b, half); push(c, half)
    push(a, -half); push(c, -half); push(b, -half)
  }
  for (const { from, to, times } of boundaryEdges(triangles)) {
    for (let wall = 0; wall < times; wall += 1) {
      // Wound to match the caps: walking the boundary in the top cap's direction, the wall's outward
      // face follows from taking the edge bottom-first.
      push(from, -half); push(to, -half); push(to, half)
      push(from, -half); push(to, half); push(from, half)
    }
  }
  return new Float32Array(out)
}

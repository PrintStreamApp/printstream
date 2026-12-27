/**
 * Trimming flat artwork: one set of convex pieces cut by, or kept inside, another.
 *
 * Exists because SVG needs two things three's loader does not do: a clip path keeps only what is
 * inside it, and colour regions keep only what nothing painted later covers. There is no polygon
 * clipping library in the project, and a general one is a large thing to get right.
 *
 * So this never clips a general polygon. Artwork is triangulated first, and every operation here is
 * a CONVEX piece against a convex piece, done with half-plane cuts. A convex piece cut by a straight
 * line is two convex pieces, so there is no topology to get wrong: no holes, no self-intersection,
 * no winding rule. The price is fragmentation, which a work budget bounds, and vertices that land on
 * a neighbour's edge, which `planarExtrude.ts` already heals before it builds walls.
 *
 * Units are whatever the caller works in. The tolerances are absolute and sized for millimetres or
 * typical SVG user units.
 */

/** One convex piece, counter-clockwise, as x,y pairs. A triangle is the common case. */
export type ConvexPiece = number[]

/** Thrown when trimming fragments the artwork past what is worth building. */
export class PlanarClipBudgetError extends Error {
  constructor() {
    super('The artwork is too intricate to trim.')
  }
}

/** Shared across the calls of one import, so the whole job is bounded rather than each step. */
export interface PlanarClipBudget {
  /** Pieces that may still be produced. */
  remaining: number
}

/** Enough for real illustrations; a file past it would also be unusable in the editor. */
export function planarClipBudget(pieces = 400_000): PlanarClipBudget {
  return { remaining: pieces }
}

/** A point this close to a cutting line counts as on it, so shared edges do not make slivers. */
const ON_LINE = 1e-7

/** Two pieces overlapping by less than this are treated as only touching. */
const MIN_OVERLAP_AREA = 1e-9

/** Vertices closer than this are one vertex. Far below the extruder's 1e-5 on-edge tolerance. */
const WELD_DISTANCE = 5e-7

/** Twice the signed area; positive for counter-clockwise. */
function doubleArea(piece: ConvexPiece): number {
  let sum = 0
  for (let i = 0; i < piece.length; i += 2) {
    const j = (i + 2) % piece.length
    sum += piece[i]! * piece[j + 1]! - piece[j]! * piece[i + 1]!
  }
  return sum
}

/** Total area of a set of pieces that do not overlap each other. */
export function piecesArea(pieces: readonly ConvexPiece[]): number {
  let sum = 0
  for (const piece of pieces) sum += doubleArea(piece)
  return sum / 2
}

/** A triangle as a counter-clockwise piece, or null when it has no area. */
export function trianglePiece(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): ConvexPiece | null {
  const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  if (cross === 0) return null
  return cross > 0 ? [ax, ay, bx, by, cx, cy] : [ax, ay, cx, cy, bx, by]
}

/**
 * Where segment p-q crosses the line, given each end's signed distance from it.
 *
 * The ends are ordered before computing, so two pieces sharing this edge get the identical point
 * whichever way each walks it. That is what keeps the cut watertight along the shared edge.
 */
function crossing(px: number, py: number, dp: number, qx: number, qy: number, dq: number): [number, number] {
  if (px > qx || (px === qx && py > qy)) return crossing(qx, qy, dq, px, py, dp)
  const t = dp / (dp - dq)
  return [px + (qx - px) * t, py + (qy - py) * t]
}

/**
 * The part of a convex piece on one side of the line a->b.
 *
 * Points within {@link ON_LINE} of the line belong to both sides and are never moved, so a piece
 * that merely touches the line comes back unchanged instead of losing a sliver.
 */
function keepSide(piece: ConvexPiece, ax: number, ay: number, bx: number, by: number, left: boolean): ConvexPiece {
  const dx = bx - ax
  const dy = by - ay
  const length = Math.hypot(dx, dy)
  if (length === 0) return piece
  const sign = left ? 1 : -1
  const count = piece.length / 2
  const distance = new Array<number>(count)
  for (let i = 0; i < count; i++) {
    distance[i] = sign * (dx * (piece[i * 2 + 1]! - ay) - dy * (piece[i * 2]! - ax)) / length
  }

  const out: ConvexPiece = []
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count
    const di = distance[i]!
    const dj = distance[j]!
    if (di >= -ON_LINE) out.push(piece[i * 2]!, piece[i * 2 + 1]!)
    const crosses = (di > ON_LINE && dj < -ON_LINE) || (di < -ON_LINE && dj > ON_LINE)
    if (crosses) out.push(...crossing(piece[i * 2]!, piece[i * 2 + 1]!, di, piece[j * 2]!, piece[j * 2 + 1]!, dj))
  }
  return out
}

/** The overlap of two convex pieces, possibly with no area. */
function overlapOf(piece: ConvexPiece, cutter: ConvexPiece): ConvexPiece {
  let inside = piece
  for (let i = 0; i < cutter.length && inside.length >= 6; i += 2) {
    const j = (i + 2) % cutter.length
    inside = keepSide(inside, cutter[i]!, cutter[i + 1]!, cutter[j]!, cutter[j + 1]!, true)
  }
  return inside
}

function hasArea(piece: ConvexPiece): boolean {
  return piece.length >= 6 && doubleArea(piece) > 2 * MIN_OVERLAP_AREA
}

/** What is left of a convex piece outside a convex cutter: up to one piece per cutter edge. */
function outsideOf(piece: ConvexPiece, cutter: ConvexPiece): ConvexPiece[] {
  // Pieces that only touch are returned whole. Cutting them anyway would fragment every piece
  // along a shared edge for nothing, and shared edges are the normal case in region artwork.
  if (!hasArea(overlapOf(piece, cutter))) return [piece]
  const out: ConvexPiece[] = []
  let rest = piece
  for (let i = 0; i < cutter.length && rest.length >= 6; i += 2) {
    const j = (i + 2) % cutter.length
    const beyond = keepSide(rest, cutter[i]!, cutter[i + 1]!, cutter[j]!, cutter[j + 1]!, false)
    if (beyond.length >= 6 && doubleArea(beyond) > 0) out.push(beyond)
    rest = keepSide(rest, cutter[i]!, cutter[i + 1]!, cutter[j]!, cutter[j + 1]!, true)
  }
  return out
}

/** Bounds of every piece as minX, minY, maxX, maxY runs, for cheap rejection. */
function boundsOf(pieces: readonly ConvexPiece[]): Float64Array {
  const bounds = new Float64Array(pieces.length * 4)
  pieces.forEach((piece, index) => {
    let minX = Infinity; let minY = Infinity
    let maxX = -Infinity; let maxY = -Infinity
    for (let i = 0; i < piece.length; i += 2) {
      minX = Math.min(minX, piece[i]!); maxX = Math.max(maxX, piece[i]!)
      minY = Math.min(minY, piece[i + 1]!); maxY = Math.max(maxY, piece[i + 1]!)
    }
    bounds.set([minX, minY, maxX, maxY], index * 4)
  })
  return bounds
}

/** The box around a whole set, or null when it is empty. */
export function piecesBounds(pieces: readonly ConvexPiece[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (pieces.length === 0) return null
  const each = boundsOf(pieces)
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (let i = 0; i < each.length; i += 4) {
    box.minX = Math.min(box.minX, each[i]!); box.minY = Math.min(box.minY, each[i + 1]!)
    box.maxX = Math.max(box.maxX, each[i + 2]!); box.maxY = Math.max(box.maxY, each[i + 3]!)
  }
  return box
}

function boxesMiss(a: Float64Array, ai: number, b: Float64Array, bi: number): boolean {
  return a[ai + 2]! <= b[bi]! || b[bi + 2]! <= a[ai]! || a[ai + 3]! <= b[bi + 1]! || b[bi + 3]! <= a[ai + 1]!
}

function spend(budget: PlanarClipBudget, pieces: number): void {
  budget.remaining -= pieces
  if (budget.remaining < 0) throw new PlanarClipBudgetError()
}

/** A subject piece meeting more cutters than this is halved first, so the work stays local. */
const SPLIT_ABOVE = 48

/** Halving stops here whatever the count: 2^16 leaves of one piece is already far past useful. */
const MAX_SPLIT_DEPTH = 16

/** One piece's box in the same minX, minY, maxX, maxY layout {@link boundsOf} uses. */
function boxOf(piece: ConvexPiece): Float64Array {
  return boundsOf([piece])
}

/** A convex piece cut in two across the longer side of its box. */
function halves(piece: ConvexPiece, box: Float64Array): ConvexPiece[] {
  const wide = box[2]! - box[0]! >= box[3]! - box[1]!
  const middle = wide ? (box[0]! + box[2]!) / 2 : (box[1]! + box[3]!) / 2
  const [ax, ay, bx, by] = wide ? [middle, box[1]!, middle, box[3]!] : [box[0]!, middle, box[2]!, middle]
  return [keepSide(piece, ax, ay, bx, by, true), keepSide(piece, ax, ay, bx, by, false)]
    .filter((half) => half.length >= 6 && doubleArea(half) > 0)
}

/**
 * One subject piece with the cutters in `candidates` removed, appended to `out`.
 *
 * A large piece under a great many cutters (a backdrop under a whole drawing) is the expensive
 * case: every fragment it breaks into would be tested against every cutter. Halving it until each
 * part meets only a few keeps each part's work to its own neighbourhood.
 */
function subtractFromPiece(
  piece: ConvexPiece,
  candidates: readonly number[],
  cutter: readonly ConvexPiece[],
  cutterBounds: Float64Array,
  budget: PlanarClipBudget,
  out: ConvexPiece[],
  depth: number
): void {
  const box = boxOf(piece)
  const near = candidates.filter((c) => !boxesMiss(box, 0, cutterBounds, c * 4))
  if (near.length === 0) {
    out.push(piece)
    return
  }
  if (near.length > SPLIT_ABOVE && depth < MAX_SPLIT_DEPTH) {
    const parts = halves(piece, box)
    if (parts.length === 2) {
      spend(budget, 1)
      for (const part of parts) subtractFromPiece(part, near, cutter, cutterBounds, budget, out, depth + 1)
      return
    }
  }

  let current: Array<{ piece: ConvexPiece; box: Float64Array }> = [{ piece, box }]
  for (const c of near) {
    if (current.length === 0) return
    const next: typeof current = []
    for (const fragment of current) {
      if (boxesMiss(fragment.box, 0, cutterBounds, c * 4)) {
        next.push(fragment)
        continue
      }
      const left = outsideOf(fragment.piece, cutter[c]!)
      if (left.length === 1 && left[0] === fragment.piece) next.push(fragment)
      else for (const rest of left) next.push({ piece: rest, box: boxOf(rest) })
    }
    spend(budget, Math.max(0, next.length - current.length))
    current = next
  }
  for (const fragment of current) out.push(fragment.piece)
}

/**
 * The subject with everything under the cutter removed.
 *
 * The cutter's pieces may overlap each other; the subject's must not, and the result does not.
 */
export function subtractPieces(
  subject: readonly ConvexPiece[],
  cutter: readonly ConvexPiece[],
  budget: PlanarClipBudget
): ConvexPiece[] {
  if (subject.length === 0 || cutter.length === 0) return [...subject]
  const cutterBounds = boundsOf(cutter)
  const all = cutter.map((_piece, index) => index)
  const out: ConvexPiece[] = []
  for (const piece of subject) subtractFromPiece(piece, all, cutter, cutterBounds, budget, out, 0)
  return out
}

/**
 * The part of the subject inside the clip.
 *
 * The clip's pieces must not overlap each other (see {@link disjointPieces}), or the overlap would
 * come back twice.
 */
export function intersectPieces(
  subject: readonly ConvexPiece[],
  clip: readonly ConvexPiece[],
  budget: PlanarClipBudget
): ConvexPiece[] {
  if (subject.length === 0 || clip.length === 0) return []
  const subjectBounds = boundsOf(subject)
  const clipBounds = boundsOf(clip)
  const out: ConvexPiece[] = []

  subject.forEach((piece, index) => {
    for (let c = 0; c < clip.length; c++) {
      if (boxesMiss(subjectBounds, index * 4, clipBounds, c * 4)) continue
      const inside = overlapOf(piece, clip[c]!)
      if (!hasArea(inside)) continue
      spend(budget, 1)
      out.push(inside)
    }
  })
  return out
}

type Box = NonNullable<ReturnType<typeof piecesBounds>>

/** Whether two boxes share any area. Touching does not count. */
export function boundsOverlap(a: Box, b: Box): boolean {
  return a.maxX > b.minX && b.maxX > a.minX && a.maxY > b.minY && b.maxY > a.minY
}

/**
 * Several sets as one set that covers the same area once: each keeps only what the earlier ones left.
 *
 * A set is only cut by the earlier sets its box reaches. Most sets in real artwork (the letters of
 * a line of text, say) reach none, and testing every piece against every other would be the whole
 * cost of reading the file.
 */
export function disjointPieces(sets: ReadonlyArray<readonly ConvexPiece[]>, budget: PlanarClipBudget): ConvexPiece[] {
  const kept: Array<{ pieces: readonly ConvexPiece[]; box: Box }> = []
  for (const set of sets) {
    const box = piecesBounds(set)
    if (!box) continue
    const cutter = kept.filter((earlier) => boundsOverlap(earlier.box, box)).flatMap((earlier) => earlier.pieces)
    const pieces = cutter.length === 0 ? set : subtractPieces(set, cutter, budget)
    if (pieces.length > 0) kept.push({ pieces, box })
  }
  return kept.flatMap((entry) => entry.pieces)
}

/**
 * Give every vertex within {@link WELD_DISTANCE} of an earlier one that vertex's exact coordinates.
 *
 * The same corner reached by two different cuts differs in its last bits. Left alone, the two
 * copies are two vertices to everything downstream and the surface has a hairline crack between
 * them. A plain rounding grid would still split a pair that straddles a grid line, so this looks in
 * the neighbouring cells too.
 */
function weldVertices(pieces: readonly ConvexPiece[]): ConvexPiece[] {
  const cell = WELD_DISTANCE * 2
  const cells = new Map<string, Array<[number, number]>>()

  const weld = (x: number, y: number): [number, number] => {
    const cx = Math.floor(x / cell)
    const cy = Math.floor(y / cell)
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        for (const known of cells.get(`${ix},${iy}`) ?? []) {
          if (Math.abs(known[0] - x) <= WELD_DISTANCE && Math.abs(known[1] - y) <= WELD_DISTANCE) return known
        }
      }
    }
    const fresh: [number, number] = [x, y]
    const key = `${cx},${cy}`
    const bucket = cells.get(key)
    if (bucket) bucket.push(fresh)
    else cells.set(key, [fresh])
    return fresh
  }

  return pieces.map((piece) => {
    const welded: ConvexPiece = []
    for (let i = 0; i < piece.length; i += 2) welded.push(...weld(piece[i]!, piece[i + 1]!))
    return welded
  })
}

/**
 * Pieces as flat triangles (x,y,z triples at z = 0), counter-clockwise, ready to extrude.
 *
 * Each convex piece is fanned from its first corner. Triangles that welding collapsed to nothing
 * are dropped here; thin ones are kept, because dropping a thin triangle leaves its neighbours with
 * an edge nothing shares.
 */
export function piecesToFlatTriangles(pieces: readonly ConvexPiece[]): Float64Array {
  const out: number[] = []
  for (const piece of weldVertices(pieces)) {
    for (let i = 2; i + 2 < piece.length; i += 2) {
      const triangle = trianglePiece(piece[0]!, piece[1]!, piece[i]!, piece[i + 1]!, piece[i + 2]!, piece[i + 3]!)
      if (!triangle) continue
      out.push(triangle[0]!, triangle[1]!, 0, triangle[2]!, triangle[3]!, 0, triangle[4]!, triangle[5]!, 0)
    }
  }
  return new Float64Array(out)
}

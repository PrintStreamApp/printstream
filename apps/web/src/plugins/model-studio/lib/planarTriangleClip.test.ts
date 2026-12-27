/**
 * Trimming flat artwork with convex cuts, and the solids that come out of it.
 *
 * The claims worth testing are the ones a picture hides: that no area is lost or counted twice, and
 * that what is left still extrudes to a closed solid facing outward. Shapes that share an edge and a
 * clip that runs along a shape's edge are the cases a tolerance gets wrong.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { isClosedSoup } from './meshBooleanCore'
import { extrudePlanarTriangles } from './planarExtrude'
import {
  disjointPieces,
  intersectPieces,
  piecesArea,
  piecesToFlatTriangles,
  planarClipBudget,
  PlanarClipBudgetError,
  subtractPieces,
  trianglePiece,
  type ConvexPiece
} from './planarTriangleClip'

/** An axis-aligned rectangle as two triangles. */
function rectangle(x: number, y: number, width: number, height: number): ConvexPiece[] {
  return [
    trianglePiece(x, y, x + width, y, x + width, y + height)!,
    trianglePiece(x, y, x + width, y + height, x, y + height)!
  ]
}

/** A disc as a fan, so curved boundaries cross at angles no grid lines up with. */
function disc(cx: number, cy: number, radius: number, segments = 48): ConvexPiece[] {
  const pieces: ConvexPiece[] = []
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2
    const b = ((i + 1) / segments) * Math.PI * 2
    pieces.push(trianglePiece(
      cx, cy,
      cx + radius * Math.cos(a), cy + radius * Math.sin(a),
      cx + radius * Math.cos(b), cy + radius * Math.sin(b)
    )!)
  }
  return pieces
}

/** Signed volume of a triangle soup: positive only when the faces point outward. */
function signedVolume(soup: Float32Array): number {
  let volume = 0
  for (let i = 0; i < soup.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = soup.subarray(i, i + 9) as unknown as number[]
    volume += ax! * (by! * cz! - bz! * cy!) - ay! * (bx! * cz! - bz! * cx!) + az! * (bx! * cy! - by! * cx!)
  }
  return volume / 6
}

/** Extrude pieces 2 thick and check the solid is closed, outward-facing and the expected size. */
function assertSolid(pieces: ConvexPiece[], expectedArea: number, label: string): void {
  const soup = extrudePlanarTriangles(piecesToFlatTriangles(pieces), 2)
  assert.ok(isClosedSoup(soup), `${label}: the solid has an open edge`)
  const volume = signedVolume(soup)
  assert.ok(Math.abs(volume - expectedArea * 2) < expectedArea * 2e-4 + 1e-6, `${label}: volume ${volume}, expected ${expectedArea * 2}`)
}

test('subtracting an overlapping shape removes exactly the overlap', () => {
  const budget = planarClipBudget()
  const left = rectangle(0, 0, 10, 10)
  const right = rectangle(6, 3, 10, 4)
  const visible = subtractPieces(left, right, budget)
  assert.ok(Math.abs(piecesArea(visible) - (100 - 16)) < 1e-9)
  assertSolid(visible, 84, 'notched square')
})

test('shapes that only share an edge are left whole', () => {
  // The fragile case for a 3D boolean, and the normal case in region artwork: two tiles side by side.
  const left = rectangle(0, 0, 10, 10)
  const right = rectangle(10, 0, 10, 10)
  const visible = subtractPieces(left, right, planarClipBudget())
  assert.equal(visible.length, left.length, 'a touching neighbour must not fragment the shape')
  assertSolid(visible, 100, 'left tile')
  // Both tiles in one part: the shared edge gets no wall, so they become one solid.
  assertSolid([...left, ...right], 200, 'two tiles as one part')
})

test('a shape fully covered by a later one leaves nothing', () => {
  const visible = subtractPieces(rectangle(2, 2, 3, 3), rectangle(0, 0, 10, 10), planarClipBudget())
  assert.equal(visible.length, 0)
})

test('a covering shape cut from the middle leaves a closed ring', () => {
  const ring = subtractPieces(rectangle(0, 0, 10, 10), rectangle(3, 3, 4, 4), planarClipBudget())
  assertSolid(ring, 100 - 16, 'square with a square hole')
})

test('overlapping discs split their area with nothing lost or doubled', () => {
  const budget = planarClipBudget()
  const a = disc(0, 0, 10)
  const b = disc(7, 2, 8)
  const onlyA = subtractPieces(a, b, budget)
  const both = intersectPieces(a, b, budget)
  assert.ok(Math.abs(piecesArea(onlyA) + piecesArea(both) - piecesArea(a)) < 1e-7)
  assertSolid(onlyA, piecesArea(onlyA), 'disc minus disc')
  assertSolid(both, piecesArea(both), 'lens')
})

test('a clip edge that runs along the shape edge trims cleanly', () => {
  // The clip's left edge is the shape's own left edge, and its top cuts through the middle.
  const clipped = intersectPieces(rectangle(0, 0, 10, 10), rectangle(0, -5, 20, 10), planarClipBudget())
  assert.ok(Math.abs(piecesArea(clipped) - 50) < 1e-9)
  assertSolid(clipped, 50, 'half square')
})

test('painting three discs over each other keeps each visible part a solid', () => {
  const budget = planarClipBudget()
  const layers = [disc(0, 0, 10, 64), disc(6, 0, 7, 40), disc(3, 5, 6, 56)]
  let total = 0
  layers.forEach((layer, index) => {
    let visible: ConvexPiece[] = layer
    for (const later of layers.slice(index + 1)) visible = subtractPieces(visible, later, budget)
    total += piecesArea(visible)
    assertSolid(visible, piecesArea(visible), `layer ${index + 1}`)
  })
  assert.ok(Math.abs(total - piecesArea(disjointPieces(layers, planarClipBudget()))) < 1e-6, 'the visible parts must tile the union')
})

test('overlapping sets merge into one that covers the area once', () => {
  const merged = disjointPieces([rectangle(0, 0, 10, 10), rectangle(5, 0, 10, 10)], planarClipBudget())
  assert.ok(Math.abs(piecesArea(merged) - 150) < 1e-9)
  assertSolid(merged, 150, 'merged rectangles')
})

test('artwork that fragments past the budget is refused rather than built', () => {
  assert.throws(
    () => subtractPieces(disc(0, 0, 10, 64), disc(1, 1, 10, 64), planarClipBudget(10)),
    PlanarClipBudgetError
  )
})

test('a pile of overlapping shapes at arbitrary angles still yields closed, non-overlapping parts', () => {
  // Seeded, so a failure is repeatable. Thirty shapes painted over each other is denser than most
  // artwork and crosses edges at angles nothing was tuned for.
  let seed = 20261219
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const layers: ConvexPiece[][] = []
  for (let i = 0; i < 30; i++) {
    const x = random() * 60
    const y = random() * 60
    if (i % 2 === 0) {
      layers.push(disc(x, y, 4 + random() * 14, 20 + Math.floor(random() * 30)))
      continue
    }
    const angle = random() * Math.PI
    const halfWidth = 3 + random() * 12
    const halfHeight = 3 + random() * 12
    const corner = (sx: number, sy: number): [number, number] => [
      x + sx * halfWidth * Math.cos(angle) - sy * halfHeight * Math.sin(angle),
      y + sx * halfWidth * Math.sin(angle) + sy * halfHeight * Math.cos(angle)
    ]
    const [a, b, c, d] = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
    layers.push([trianglePiece(...a, ...b, ...c)!, trianglePiece(...a, ...c, ...d)!])
  }

  const budget = planarClipBudget()
  let total = 0
  layers.forEach((layer, index) => {
    let visible: ConvexPiece[] = layer
    for (const later of layers.slice(index + 1)) visible = subtractPieces(visible, later, budget)
    if (visible.length === 0) return
    total += piecesArea(visible)
    assertSolid(visible, piecesArea(visible), `layer ${index + 1}`)
  })
  const union = piecesArea(disjointPieces(layers, planarClipBudget()))
  assert.ok(Math.abs(total - union) < union * 1e-9, `visible ${total}, union ${union}`)
})

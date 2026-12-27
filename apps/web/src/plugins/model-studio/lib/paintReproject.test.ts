import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStlMesh } from '@printstream/shared/three-mf'
import { withoutCollapsedTriangles } from './clonePart'
import { evaluateMeshBooleanSoups } from './meshBooleanCore'
import { cutTriangleSoup, triangleSoupToBinaryStl } from './meshCut'
import { hasPaintToReproject, reprojectPaint, type PaintSource } from './paintReproject'
import {
  createCapsule3DCursor,
  decodePaintTree,
  encodePaintTree,
  isPaintTreeEmpty,
  MAX_PAINT_CODE_LENGTH,
  paintTreeWithBrush,
  walkPaintTree,
  type PaintTreeNode,
  type PaintVec3
} from './trianglePaintTree'

/** An axis-aligned box as twelve outward-facing triangles. */
function boxSoup(min: [number, number, number], max: [number, number, number]): Float32Array {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const quads: number[][][] = [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]
  ]
  return new Float32Array(quads.flatMap(([a, b, c, d]) => [...a!, ...b!, ...c!, ...a!, ...c!, ...d!]))
}

/** The painted state at a point of a triangle, read off its code. */
function stateAt(code: string | undefined, soup: Float32Array, triangle: number, point: PaintVec3): number {
  const corner = (index: number): PaintVec3 => ({
    x: soup[triangle * 9 + index * 3]!, y: soup[triangle * 9 + index * 3 + 1]!, z: soup[triangle * 9 + index * 3 + 2]!
  })
  let found = 0
  const inside = (p: PaintVec3, [a, b, c]: PaintVec3[]) => {
    const side = (u: PaintVec3, v: PaintVec3) => (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x)
    const signs = [side(a!, b!), side(b!, c!), side(c!, a!)]
    return signs.every((value) => value >= -1e-9) || signs.every((value) => value <= 1e-9)
  }
  walkPaintTree(decodePaintTree(code ?? '0') ?? { kind: 'leaf', state: 0 }, [corner(0), corner(1), corner(2)], (state, vertices) => {
    if (inside(point, vertices)) found = state
  })
  return found
}

test('a whole triangle keeps its code and gets its corners back in the painted order', () => {
  const source = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0])
  const turned = new Float32Array([10, 0, 0, 0, 10, 0, 0, 0, 0])
  const code = encodePaintTree({ kind: 'split', splits: 1, special: 0, children: [{ kind: 'leaf', state: 1 }, { kind: 'leaf', state: 0 }] })
  const { soup, paint } = reprojectPaint(turned, [{ soup: source, paint: { supportPaint: { 0: code } }, filamentId: 1 }], 1)
  assert.deepEqual([...soup], [...source])
  assert.deepEqual(paint, { supportPaint: { 0: code } })
})

test('nothing painted and one material leaves the result untouched', () => {
  const soup = boxSoup([0, 0, 0], [1, 1, 1])
  const sources: PaintSource[] = [{ soup, paint: {}, filamentId: 2 }]
  assert.equal(hasPaintToReproject(sources, 2), false)
  assert.equal(reprojectPaint(soup, sources, 2).soup, soup)
})

test('a cut triangle carries only its own part of the painting', () => {
  // One big triangle whose right-hand half (child 1 of a one-way split) is a support enforcer.
  const source = new Float32Array([0, 0, 0, 20, 0, 0, 0, 20, 0])
  const tree: PaintTreeNode = { kind: 'split', splits: 3, special: 0, children: [
    { kind: 'leaf', state: 1 }, { kind: 'leaf', state: 0 }, { kind: 'leaf', state: 2 }, { kind: 'leaf', state: 0 }
  ] }
  const code = encodePaintTree(tree)
  // Pieces a cut at x = 7 would leave: three triangles covering the source.
  const pieces = new Float32Array([
    0, 0, 0, 7, 0, 0, 7, 13, 0,
    0, 0, 0, 7, 13, 0, 0, 20, 0,
    7, 0, 0, 20, 0, 0, 7, 13, 0
  ])
  const { soup, paint } = reprojectPaint(pieces, [{ soup: source, paint: { supportPaint: { 0: code } }, filamentId: 1 }], 1)
  let checked = 0
  for (let triangle = 0; triangle < 3; triangle += 1) {
    for (let step = 0; step < 400; step += 1) {
      // Points strictly inside the piece, on a fixed lattice.
      const u = ((step * 7) % 19 + 1) / 21
      const v = ((step * 11) % 17 + 1) / 21 * (1 - u)
      const w = 1 - u - v
      const at = (axis: number) => soup[triangle * 9 + axis]! * u + soup[triangle * 9 + 3 + axis]! * v + soup[triangle * 9 + 6 + axis]! * w
      const point = { x: at(0), y: at(1), z: 0 }
      const expected = stateAt(code, source, 0, point)
      const actual = stateAt(paint.supportPaint?.[triangle], soup, triangle, point)
      // Paint may be LOST within a leaf of a paint edge, never gained or changed.
      if (actual !== 0) assert.equal(actual, expected, `piece ${triangle} at ${point.x},${point.y}`)
      if (actual === expected) checked += 1
    }
  }
  assert.ok(checked > 1100, `only ${checked} of 1200 samples kept their state`)
})

test('a boolean keeps each solid in its own material and its paint on its own faces', async () => {
  const red = boxSoup([0, 0, 0], [10, 10, 10])
  const blue = boxSoup([5, 5, 5], [15, 15, 15])
  // Triangle 2 and 3 are red's top face.
  const sources: PaintSource[] = [
    { soup: red, paint: { supportPaint: { 2: '4', 3: '4' } }, filamentId: 1 },
    { soup: blue, paint: {}, filamentId: 2 }
  ]
  const result = await evaluateMeshBooleanSoups('union', [red, blue])
  const { soup, paint } = reprojectPaint(result, sources, 1)
  assert.equal(soup.length, result.length)
  const insideBox = (x: number, y: number, z: number, min: number, max: number) =>
    [x, y, z].every((value) => value >= min - 1e-6 && value <= max + 1e-6)
  for (let triangle = 0; triangle < soup.length / 9; triangle += 1) {
    const centre = [0, 1, 2].map((axis) => (soup[triangle * 9 + axis]! + soup[triangle * 9 + 3 + axis]! + soup[triangle * 9 + 6 + axis]!) / 3)
    const onRed = insideBox(centre[0]!, centre[1]!, centre[2]!, 0, 10)
    const colour = stateAt(paint.colorPaint?.[triangle], soup, triangle, { x: 0, y: 0, z: 0 })
    const wholeColour = paint.colorPaint?.[triangle]
    assert.equal(wholeColour, onRed ? undefined : '8', `triangle ${triangle} colour ${colour}`)
    const onRedTop = onRed && Math.abs(centre[2]! - 10) < 1e-6
    assert.equal(paint.supportPaint?.[triangle], onRedTop ? '4' : undefined, `triangle ${triangle} support`)
  }
})

test('the hole a subtracted solid leaves takes the nearest kept solid\'s material and no paint', async () => {
  // BambuStudio's rule: what is subtracted brings no paint, so it is not a source at all.
  const red = boxSoup([0, 0, 0], [10, 10, 10])
  const blue = boxSoup([10, 0, 0], [20, 10, 10])
  const cutter = boxSoup([12, 2, 5], [18, 8, 15])
  const result = await evaluateMeshBooleanSoups('difference', [red, blue], [cutter])
  const { soup, paint } = reprojectPaint(result, [
    { soup: red, paint: { supportPaint: Object.fromEntries(Array.from({ length: 12 }, (_, index) => [index, '4'])) }, filamentId: 1 },
    { soup: blue, paint: {}, filamentId: 2 }
  ], 1)
  let holeFaces = 0
  for (let triangle = 0; triangle < soup.length / 9; triangle += 1) {
    const centre = [0, 1, 2].map((axis) => (soup[triangle * 9 + axis]! + soup[triangle * 9 + 3 + axis]! + soup[triangle * 9 + 6 + axis]!) / 3)
    const inHole = centre[0]! > 12 - 1e-6 && centre[0]! < 18 + 1e-6 && centre[1]! > 2 - 1e-6 && centre[1]! < 8 + 1e-6
      && centre[2]! < 10 - 1e-6 && centre[2]! > 5 - 1e-6
    if (!inHole) continue
    holeFaces += 1
    assert.equal(paint.colorPaint?.[triangle], '8', `hole face ${triangle} is in the blue solid`)
    assert.equal(paint.supportPaint?.[triangle], undefined, `hole face ${triangle} has no paint of its own`)
  }
  assert.ok(holeFaces >= 10)
})

test('a plane cut keeps paint on the kept faces and leaves the new face bare', () => {
  const box = boxSoup([0, 0, 0], [10, 10, 10])
  // The +X side (triangles 10 and 11) is a seam enforcer; the cut at z = 4 crosses it.
  const sources: PaintSource[] = [{ soup: box, paint: { seamPaint: { 10: '4', 11: '4' } }, filamentId: 1 }]
  const { lower } = cutTriangleSoup(box, 'z', 4)
  const { soup, paint } = reprojectPaint(lower, sources, 1)
  let painted = 0
  for (let triangle = 0; triangle < soup.length / 9; triangle += 1) {
    const xs = [0, 3, 6].map((corner) => soup[triangle * 9 + corner]!)
    const onSide = xs.every((x) => Math.abs(x - 10) < 1e-6)
    if (onSide) painted += 1
    assert.equal(paint.seamPaint?.[triangle], onSide ? '4' : undefined, `triangle ${triangle}`)
  }
  assert.ok(painted >= 2)
})

test('paint still lines up after the staged file drops collapsed triangles', () => {
  // Two real triangles around one with two corners in the same place, which staging drops.
  const soup = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    5, 5, 5, 5, 5, 5, 6, 5, 5,
    0, 0, 1, 1, 0, 1, 0, 1, 1
  ])
  const compact = withoutCollapsedTriangles(soup, { supportPaint: { 0: '4', 2: '8' } })
  const mesh = parseStlMesh(new Uint8Array(triangleSoupToBinaryStl(compact.soup)))
  assert.equal(mesh.indices.length / 3, compact.soup.length / 9)
  assert.deepEqual(compact.paint.supportPaint, { 0: '4', 1: '8' })
  for (let corner = 0; corner < mesh.indices.length; corner += 1) {
    const vertex = mesh.indices[corner]!
    assert.deepEqual(
      [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]],
      [compact.soup[corner * 3], compact.soup[corner * 3 + 1], compact.soup[corner * 3 + 2]]
    )
  }
})

/** Triangle number `triangle` of a soup as three points. */
function cornersOf(soup: Float32Array, triangle: number): [PaintVec3, PaintVec3, PaintVec3] {
  const corner = (index: number): PaintVec3 => ({
    x: soup[triangle * 9 + index * 3]!, y: soup[triangle * 9 + index * 3 + 1]!, z: soup[triangle * 9 + index * 3 + 2]!
  })
  return [corner(0), corner(1), corner(2)]
}

/** Paint brush lines over a soup, as the brush does: each line is the sweep between two points. */
function paintLines(soup: Float32Array, lines: ReadonlyArray<readonly [PaintVec3, PaintVec3]>, radius: number, state: number): Record<number, string> {
  const codes: Record<number, string> = {}
  for (let triangle = 0; triangle < soup.length / 9; triangle += 1) {
    let tree: PaintTreeNode = { kind: 'leaf', state: 0 }
    for (const [from, to] of lines) {
      const cursor = createCapsule3DCursor(from, to, radius, Math.min(radius / 5, 0.2))
      tree = paintTreeWithBrush(tree, cornersOf(soup, triangle), cursor, state)
    }
    if (!isPaintTreeEmpty(tree)) codes[triangle] = encodePaintTree(tree)
  }
  return codes
}

/** The area, in mm2, that `state` covers on every triangle, and that which lies outside `within`. */
function paintedArea(
  soup: Float32Array,
  codes: Record<number, string> | undefined,
  state: number,
  within: (point: PaintVec3) => boolean
): { inside: number; outside: number } {
  const area = { inside: 0, outside: 0 }
  for (const [triangle, code] of Object.entries(codes ?? {})) {
    walkPaintTree(decodePaintTree(code)!, cornersOf(soup, Number(triangle)), (leafState, [a, b, c]) => {
      if (leafState !== state) return
      const u = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }
      const v = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z }
      const size = Math.hypot(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x) / 2
      const centre = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3, z: (a.z + b.z + c.z) / 3 }
      area[within(centre) ? 'inside' : 'outside'] += size
    })
  }
  return area
}

/** Turn a soup about the Z axis, so its sides face neither X nor Y. */
function turnedAboutZ(soup: Float32Array, angle: number): Float32Array {
  const turned = soup.slice()
  for (let index = 0; index < turned.length; index += 3) {
    turned[index] = soup[index]! * Math.cos(angle) - soup[index + 1]! * Math.sin(angle)
    turned[index + 1] = soup[index]! * Math.sin(angle) + soup[index + 1]! * Math.cos(angle)
  }
  return turned
}

for (const [label, angle] of [['facing an axis', 0], ['facing none', 0.6]] as const) {
  test(`a thin brush line neither wears away nor spreads over three cuts, on a side ${label}`, () => {
    // A 0.4 mm wide line down one side of a box that has two triangles a side.
    const onSide = (y: number, z: number): PaintVec3 =>
      ({ x: 20 * Math.cos(angle) - y * Math.sin(angle), y: 20 * Math.sin(angle) + y * Math.cos(angle), z })
    const radius = 0.2
    let soup = turnedAboutZ(boxSoup([-20, -20, 0], [20, 20, 40]), angle)
    const line = [onSide(3, 2), onSide(5, 38)] as const
    let paint: PaintSource['paint'] = { seamPaint: paintLines(soup, [line], radius, 1) }
    // The kept part of the line, whose ends the cuts take off.
    const cuts = [[21.37, 'lower'], [1.1, 'upper'], [19.2, 'lower']] as const
    for (const [z, side] of cuts) {
      const half = cutTriangleSoup(soup, 'z', z)[side]
      const result = reprojectPaint(half, [{ soup, paint, filamentId: 1 }], 1)
      assert.equal(result.coarsened, false)
      soup = result.soup
      paint = result.paint
    }
    const slope = Math.hypot(2, 36) / 36
    const expected = (19.2 - 2) * 2 * radius * slope
    const nearLine = (point: PaintVec3) => {
      const across = -point.x * Math.sin(angle) + point.y * Math.cos(angle)
      return Math.abs(across - (3 + (point.z - 2) / 18)) < (radius + 0.2) * slope
    }
    const { inside, outside } = paintedArea(soup, paint.seamPaint, 1, nearLine)
    assert.ok(Math.abs(inside - expected) < expected * 0.15, `${inside} mm2 of line left of ${expected}`)
    assert.equal(outside, 0, 'paint reached more than one leaf away from the line')
  })
}

test('a densely painted flat face keeps all its painting through a cut', () => {
  // Two triangles a side and eight long lines on one: far more than a fixed budget could redraw.
  const box = boxSoup([0, 0, 0], [200, 200, 200])
  const lines = Array.from({ length: 8 }, (_, index) =>
    [{ x: 200, y: 10, z: 8 + index * 11 }, { x: 200, y: 190, z: 11 + index * 11 }] as const)
  const paint = { colorPaint: paintLines(box, lines, 1, 18) }
  const { lower } = cutTriangleSoup(box, 'z', 100.3)
  const result = reprojectPaint(lower, [{ soup: box, paint, filamentId: 1 }], 1)
  // All the lines lie below the cut, so the half must hold what the box held.
  const expected = paintedArea(box, paint.colorPaint, 18, () => true).inside
  const { inside } = paintedArea(result.soup, result.paint.colorPaint, 18, () => true)
  assert.ok(Math.abs(inside - expected) < expected * 0.03, `${inside} mm2 painted of ${expected}`)
  assert.equal(result.coarsened, false)
  for (const code of Object.values(result.paint.colorPaint ?? {})) assert.ok(code.length <= MAX_PAINT_CODE_LENGTH)
})

test('paint too fine to carry over loses sharpness evenly, keeps its area, and says so', () => {
  // A chequerboard of 0.6 mm squares over a whole 280 mm side, in a material whose codes are long.
  const source = new Float32Array([0, 0, 0, 280, 0, 0, 0, 280, 0])
  const chequered = (depth: number, index: number): PaintTreeNode => (depth === 0
    ? { kind: 'leaf', state: index === 3 ? 96 : 0 }
    : { kind: 'split', splits: 3, special: 0, children: [0, 1, 2, 3].map((child) => chequered(depth - 1, child)) })
  const code = encodePaintTree(chequered(9, 0))
  const piece = new Float32Array([0, 0, 0, 270.3, 0, 0, 0, 280, 0])
  const { soup, paint, coarsened } = reprojectPaint(piece, [{ soup: source, paint: { colorPaint: { 0: code } }, filamentId: 1 }], 1)
  assert.equal(coarsened, true)
  assert.ok(paint.colorPaint![0]!.length <= MAX_PAINT_CODE_LENGTH, 'the result can still be saved')
  // Both ends of the piece kept paint: nothing was spent on one corner at the cost of the other.
  const nearOrigin = paintedArea(soup, paint.colorPaint, 96, (point) => point.x + point.y < 140)
  assert.ok(nearOrigin.inside > 500 && nearOrigin.outside > 500, JSON.stringify(nearOrigin))
})

/** A flat square of `size` mm made of `cells` by `cells` squares, facing up at height `z`. */
function gridSoup(size: number, cells: number, z: number): Float32Array {
  const step = size / cells
  const corners: number[] = []
  for (let row = 0; row < cells; row += 1) {
    for (let column = 0; column < cells; column += 1) {
      const [x0, y0, x1, y1] = [column * step, row * step, (column + 1) * step, (row + 1) * step]
      corners.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z)
    }
  }
  return new Float32Array(corners)
}

/** How much area of a flat mesh is in a painted state, and how far right that area starts. */
function paintedStateArea(codes: Record<number, string> | undefined, soup: Float32Array, wanted: number): { area: number; minX: number } {
  let area = 0
  let minX = Number.POSITIVE_INFINITY
  for (const [triangle, code] of Object.entries(codes ?? {})) {
    const corner = (index: number): PaintVec3 => {
      const at = Number(triangle) * 9 + index * 3
      return { x: soup[at]!, y: soup[at + 1]!, z: soup[at + 2]! }
    }
    walkPaintTree(decodePaintTree(code)!, [corner(0), corner(1), corner(2)], (state, [a, b, c]) => {
      if (state !== wanted) return
      area += Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2
      minX = Math.min(minX, (a.x + b.x + c.x) / 3)
    })
  }
  return { area, minX }
}

test('a simplified face is painted by all the small faces it replaces', () => {
  const source = gridSoup(20, 20, 0)
  const simplified = gridSoup(20, 1, 0)
  // Everything from x = 15 on is a support enforcer: a quarter of the square.
  const supportPaint: Record<number, string> = {}
  for (let triangle = 0; triangle < source.length / 9; triangle += 1) {
    if (Math.min(source[triangle * 9]!, source[triangle * 9 + 3]!, source[triangle * 9 + 6]!) >= 15) supportPaint[triangle] = '4'
  }
  const { soup, paint } = reprojectPaint(simplified, [{ soup: source, paint: { supportPaint }, filamentId: 1 }], 1, undefined, { leafEdge: 0.2 })
  const painted = paintedStateArea(paint.supportPaint, soup, 1)
  assert.ok(Math.abs(painted.area - 100) < 2, `painted ${painted.area} mm2 of 100`)
  assert.ok(painted.minX > 14.8, `painting starts at ${painted.minX}`)
  assert.deepEqual(Object.keys(paint), ['supportPaint'])
})

test('painting comes neither through a wall nor from a surface far behind', () => {
  const down = gridSoup(20, 4, -0.1)
  for (let start = 0; start < down.length; start += 9) down.set([...down.slice(start + 3, start + 6), ...down.slice(start, start + 3)], start)
  const upTop = gridSoup(20, 4, 0)
  const far = gridSoup(20, 4, -5)
  const source = new Float32Array([...upTop, ...down, ...far])
  const count = upTop.length / 9
  const seamPaint = Object.fromEntries(Array.from({ length: count * 2 }, (_, index) => [count + index, '4']))
  const { paint } = reprojectPaint(gridSoup(20, 1, 0), [{ soup: source, paint: { seamPaint }, filamentId: 1 }], 1, undefined, { leafEdge: 0.2 })
  assert.deepEqual(paint, {})
})

test('a face that was not simplified keeps its code exactly', () => {
  const soup = gridSoup(4, 2, 0)
  const code = encodePaintTree({ kind: 'split', splits: 1, special: 1, children: [{ kind: 'leaf', state: 2 }, { kind: 'leaf', state: 0 }] })
  const { paint } = reprojectPaint(soup, [{ soup, paint: { colorPaint: { 3: code } }, filamentId: 1 }], 1, undefined, { leafEdge: 0.2 })
  assert.deepEqual(paint, { colorPaint: { 3: code } })
})

test('a hole wall close to a painted face, but not on it, stays bare', async () => {
  // A sloped wall that starts 0.3 mm behind a painted side, nearly parallel to it.
  const box = boxSoup([0, 0, 0], [10, 10, 10])
  const wall = new Float32Array([2, 0.3, 2, 8, 0.3, 2, 8, 0.5, 8])
  const { paint } = reprojectPaint(wall, [{ soup: box, paint: { fuzzyPaint: { 4: '4', 5: '4' } }, filamentId: 1 }], 1)
  assert.deepEqual(paint, {})
})

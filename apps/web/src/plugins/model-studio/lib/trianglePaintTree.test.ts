import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createCircleCursor,
  createHeightRangeCursor,
  createSphereCursor,
  decodePaintTree,
  encodePaintTree,
  remapColorPaintCode,
  remapColorPaintMap,
  isPaintTreeEmpty,
  paintLeafCodeLength,
  paintTreeWithBrush,
  splitChildTriangles,
  walkPaintTree,
  type PaintTreeNode,
  type PaintVec3
} from './trianglePaintTree'

const TRI: [PaintVec3, PaintVec3, PaintVec3] = [
  { x: 0, y: 0, z: 0 },
  { x: 100, y: 0, z: 0 },
  { x: 0, y: 100, z: 0 }
]

test('whole-triangle leaf codes match the Bambu nibble encoding', () => {
  assert.equal(encodePaintTree({ kind: 'leaf', state: 1 }), '4')
  assert.equal(encodePaintTree({ kind: 'leaf', state: 2 }), '8')
  assert.equal(encodePaintTree({ kind: 'leaf', state: 3 }), '0C')
  assert.equal(encodePaintTree({ kind: 'leaf', state: 4 }), '1C')
  assert.deepEqual(decodePaintTree('8'), { kind: 'leaf', state: 2 })
  assert.deepEqual(decodePaintTree('1C'), { kind: 'leaf', state: 4 })
})

test('a leaf takes as many characters as its length says, and reads back, in every material', () => {
  for (let state = 0; state <= 96; state += 1) {
    const code = encodePaintTree({ kind: 'leaf', state })
    assert.equal(code.length, paintLeafCodeLength(state), `material ${state}`)
    assert.deepEqual(decodePaintTree(code), { kind: 'leaf', state })
    assert.deepEqual(decodePaintTree(code.toLowerCase()), { kind: 'leaf', state })
  }
})

test('a code that is cut short, is not hex, or nests without end is refused, not thrown on', () => {
  assert.equal(decodePaintTree(''), null)
  assert.equal(decodePaintTree('4G'), null)
  assert.equal(decodePaintTree('C'), null, 'a material with its number missing')
  assert.equal(decodePaintTree('43'), null, 'a four-way split with one child')
  // Nothing but splits: each digit opens another level, which used to overflow the stack.
  assert.equal(decodePaintTree('1'.repeat(100_000)), null)
})

test('split trees round-trip through encode/decode', () => {
  const tree: PaintTreeNode = {
    kind: 'split',
    splits: 3,
    special: 0,
    children: [
      { kind: 'leaf', state: 1 },
      { kind: 'leaf', state: 0 },
      { kind: 'split', splits: 1, special: 2, children: [{ kind: 'leaf', state: 2 }, { kind: 'leaf', state: 0 }] },
      { kind: 'leaf', state: 5 }
    ]
  }
  const code = encodePaintTree(tree)
  assert.deepEqual(decodePaintTree(code), tree)
})

test('split child layout bisects edges per perform_split', () => {
  // 3-way split of TRI: corner children + the centre triangle of midpoints.
  const children = splitChildTriangles(TRI, 3, 0)
  assert.equal(children.length, 4)
  assert.deepEqual(children[3], [
    { x: 50, y: 0, z: 0 },
    { x: 50, y: 50, z: 0 },
    { x: 0, y: 50, z: 0 }
  ])
  // 1-way split keeps two children sharing the bisected edge's midpoint.
  const halves = splitChildTriangles(TRI, 1, 0)
  assert.equal(halves.length, 2)
  assert.deepEqual(halves[0]![2], { x: 50, y: 50, z: 0 })
})

test('brush painting splits partially covered leaves and erasing collapses back', () => {
  const brush = createSphereCursor({ x: 2, y: 2, z: 0 }, 6, 1.2)
  const painted = paintTreeWithBrush({ kind: 'leaf', state: 0 }, TRI, brush, 1)
  assert.equal(painted.kind, 'split')
  // Painted leaves are concentrated near the brushed corner.
  let paintedArea = 0
  let totalLeaves = 0
  walkPaintTree(painted, TRI, (state, verts) => {
    totalLeaves += 1
    if (state === 1) {
      const area = Math.abs(
        (verts[1].x - verts[0].x) * (verts[2].y - verts[0].y) -
        (verts[2].x - verts[0].x) * (verts[1].y - verts[0].y)
      ) / 2
      paintedArea += area
    }
  })
  assert.ok(totalLeaves > 1)
  assert.ok(paintedArea > 0)
  assert.ok(paintedArea < 1000, `painted ${paintedArea}mm^2 of a 5000mm^2 triangle`)

  const erased = paintTreeWithBrush(painted, TRI, brush, 0)
  assert.equal(isPaintTreeEmpty(erased), true)
  assert.deepEqual(erased, { kind: 'leaf', state: 0 })
})

test('circle cursor is an infinite cylinder around the pointer ray', () => {
  const circle = createCircleCursor({ x: 2, y: 2, z: 0 }, { x: 0, y: 0, z: -1 }, 6, 1.2)
  // Distance from the axis ignores z entirely.
  assert.equal(circle.containsPoint({ x: 3, y: 3, z: 50 }), true)
  assert.equal(circle.containsPoint({ x: 20, y: 2, z: 0 }), false)
  // Painting TRI near the corner behaves like the sphere brush footprint.
  const painted = paintTreeWithBrush({ kind: 'leaf', state: 0 }, TRI, circle, 1)
  assert.equal(painted.kind, 'split')
  let paintedArea = 0
  walkPaintTree(painted, TRI, (state, verts) => {
    if (state !== 1) return
    paintedArea += Math.abs(
      (verts[1].x - verts[0].x) * (verts[2].y - verts[0].y) -
      (verts[2].x - verts[0].x) * (verts[1].y - verts[0].y)
    ) / 2
  })
  assert.ok(paintedArea > 0)
  assert.ok(paintedArea < 1000, `painted ${paintedArea}mm^2 of a 5000mm^2 triangle`)
})

test('height-range cursor paints a crisp z band', () => {
  // Vertical right triangle in the xz plane: legs 10mm along x and z.
  const wall: [PaintVec3, PaintVec3, PaintVec3] = [
    { x: 0, y: 0, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 0, y: 0, z: 10 }
  ]
  const slab = createHeightRangeCursor((p) => p.z, 2, 3, 0.1)
  const painted = paintTreeWithBrush({ kind: 'leaf', state: 0 }, wall, slab, 2)
  assert.equal(painted.kind, 'split')
  let bandArea = 0
  let outsideArea = 0
  walkPaintTree(painted, wall, (state, verts) => {
    const area = Math.abs(
      (verts[1].x - verts[0].x) * (verts[2].z - verts[0].z) -
      (verts[2].x - verts[0].x) * (verts[1].z - verts[0].z)
    ) / 2
    const zMid = (verts[0].z + verts[1].z + verts[2].z) / 3
    if (state === 2) bandArea += area
    else if (zMid > 3.2 || zMid < 1.8) outsideArea += area
  })
  // The band's exact area on this triangle is 7.5mm^2 (trapezoid between z=2 and z=3).
  assert.ok(Math.abs(bandArea - 7.5) < 1, `band area ${bandArea}`)
  // Nothing clearly outside the band may be painted.
  walkPaintTree(painted, wall, (state, verts) => {
    const zMin = Math.min(verts[0].z, verts[1].z, verts[2].z)
    const zMax = Math.max(verts[0].z, verts[1].z, verts[2].z)
    if (state === 2) assert.ok(zMax > 1.8 && zMin < 3.2, `painted leaf outside band z=[${zMin},${zMax}]`)
  })
  assert.ok(outsideArea > 0)
})

// --- Colour-paint filament remap ---
// Colour is the one channel whose leaf state IS a filament id, so a save that renumbers filaments
// must rewrite these codes; otherwise painted regions survive pointing at whatever material now
// holds the old number.

const leafStates = (code: string): number[] => {
  const out: number[] = []
  const walk = (n: ReturnType<typeof decodePaintTree>): void => {
    if (!n) return
    if (n.kind === 'leaf') { out.push(n.state); return }
    n.children.forEach(walk)
  }
  walk(decodePaintTree(code))
  return out
}

test('colour paint leaves move with the renumber', () => {
  const code = encodePaintTree({ kind: 'split', splits: 1, special: 0, children: [
    { kind: 'leaf', state: 3 }, { kind: 'leaf', state: 1 }
  ] })
  assert.deepEqual(leafStates(code), [3, 1])
  const moved = remapColorPaintCode(code, new Map([[3, 2], [1, 1]]))
  assert.deepEqual(leafStates(moved), [2, 1], 'filament 3 must become 2')
})

test('a removed material becomes unpainted, never a substitute', () => {
  // Repointing at whatever now holds the old number is worse than losing the paint: the region
  // survives and quietly prints in the wrong colour.
  const code = encodePaintTree({ kind: 'split', splits: 1, special: 0, children: [
    { kind: 'leaf', state: 2 }, { kind: 'leaf', state: 1 }
  ] })
  const moved = remapColorPaintCode(code, new Map([[1, 1]]))
  assert.deepEqual(leafStates(moved), [0, 1], 'the dropped material becomes unpainted (0)')
})

test('unpainted stays unpainted and an identity remap is a no-op on the exact string', () => {
  const code = encodePaintTree({ kind: 'split', splits: 1, special: 0, children: [
    { kind: 'leaf', state: 0 }, { kind: 'leaf', state: 2 }
  ] })
  assert.equal(remapColorPaintCode(code, new Map([[2, 2]])), code)
  assert.deepEqual(leafStates(remapColorPaintCode(code, new Map([[2, 2]]))), [0, 2])
})

test('paint that becomes entirely unpainted collapses to empty, and malformed codes pass through', () => {
  const code = encodePaintTree({ kind: 'split', splits: 1, special: 0, children: [
    { kind: 'leaf', state: 2 }, { kind: 'leaf', state: 2 }
  ] })
  assert.equal(remapColorPaintCode(code, new Map()), '', 'all leaves dropped -> no code at all')
  assert.equal(remapColorPaintCode('zzz', new Map([[1, 2]])), 'zzz')
})

test('the map form drops emptied triangles and then emptied parts', () => {
  const painted = encodePaintTree({ kind: 'split', splits: 1, special: 0, children: [
    { kind: 'leaf', state: 3 }, { kind: 'leaf', state: 0 }
  ] })
  const doomed = encodePaintTree({ kind: 'split', splits: 1, special: 0, children: [
    { kind: 'leaf', state: 2 }, { kind: 'leaf', state: 2 }
  ] })
  const out = remapColorPaintMap({ '7:1': { 0: painted, 1: doomed }, '7:2': { 0: doomed } }, new Map([[3, 2]]))
  assert.deepEqual(Object.keys(out), ['7:1'], 'a part with nothing left is dropped entirely')
  assert.deepEqual(Object.keys(out['7:1']!), ['0'])
  assert.deepEqual(leafStates(out['7:1']![0]!), [2, 0])
})

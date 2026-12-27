import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { soupHasReversedFaces } from './meshWinding'

function cube(offset = 0): Float32Array {
  const geometry = new THREE.BoxGeometry(10, 10, 10).translate(offset, 0, 0).toNonIndexed()
  return new Float32Array(geometry.getAttribute('position').array)
}

/** Swap two corners of one triangle, which turns it to face the other way. */
function flip(soup: Float32Array, triangle: number): void {
  const start = triangle * 9
  const second = soup.slice(start + 3, start + 6)
  soup.copyWithin(start + 3, start + 6, start + 9)
  soup.set(second, start + 6)
}

test('a sound cube has no reversed faces, wherever it sits', () => {
  assert.equal(soupHasReversedFaces(cube()), false)
  assert.equal(soupHasReversedFaces(cube(500)), false)
})

test('one flipped face and a whole inside-out cube are both found', () => {
  const oneFlipped = cube()
  flip(oneFlipped, 3)
  assert.equal(soupHasReversedFaces(oneFlipped), true)

  const insideOut = cube(500)
  for (let triangle = 0; triangle < insideOut.length / 9; triangle += 1) flip(insideOut, triangle)
  assert.equal(soupHasReversedFaces(insideOut), true)
})

test('an open surface and an empty mesh are not reported', () => {
  assert.equal(soupHasReversedFaces(cube().slice(0, 18)), false)
  assert.equal(soupHasReversedFaces(new Float32Array()), false)
})

/** A cube of the given edge length centred at (x, 0, 0), every face turned inward when asked. */
function shell(size: number, x: number, insideOut = false): Float32Array {
  const geometry = new THREE.BoxGeometry(size, size, size).translate(x, 0, 0).toNonIndexed()
  const soup = new Float32Array(geometry.getAttribute('position').array)
  if (insideOut) for (let triangle = 0; triangle < soup.length / 9; triangle += 1) flip(soup, triangle)
  return soup
}

function join(...soups: Float32Array[]): Float32Array {
  const joined = new Float32Array(soups.reduce((length, soup) => length + soup.length, 0))
  let offset = 0
  for (const soup of soups) {
    joined.set(soup, offset)
    offset += soup.length
  }
  return joined
}

test('a small inside-out shell beside a large sound one is found', () => {
  // The total volume stays positive, so a verdict on the whole mesh misses it.
  assert.equal(soupHasReversedFaces(join(shell(100, 0), shell(1, 200, true))), true)
  assert.equal(soupHasReversedFaces(join(shell(1, 200, true), shell(100, 0))), true)
})

test('a cavity inside a solid is not reported, however deep the nesting', () => {
  // An inward-facing shell enclosed by another is a hollow, which is how a cavity is modelled.
  assert.equal(soupHasReversedFaces(join(shell(100, 0), shell(10, 20, true))), false)
  // A solid floating in that hollow, and a hollow inside a solid nested in another solid.
  assert.equal(soupHasReversedFaces(join(shell(100, 0), shell(40, 0, true), shell(10, 0))), false)
  assert.equal(soupHasReversedFaces(join(shell(100, 0), shell(40, 0), shell(10, 0, true))), false)
})

test('a cavity does not hide an inside-out shell elsewhere in the file', () => {
  assert.equal(soupHasReversedFaces(join(shell(100, 0), shell(10, 20, true), shell(5, 300, true))), true)
})

test('an inside-out shell that encloses a sound one is found', () => {
  assert.equal(soupHasReversedFaces(join(shell(100, 0, true), shell(10, 0))), true)
})

test('several sound shells are not reported, apart or nested', () => {
  assert.equal(soupHasReversedFaces(join(shell(100, 0), shell(1, 200), shell(30, -300))), false)
  assert.equal(soupHasReversedFaces(join(shell(100, 0), shell(10, 0))), false)
})

test('an inside-out shell beside a slanted solid is found, though it sits within its bounds', () => {
  // A cube turned 45 degrees leaves the corners of its bounding box empty, so only counting
  // crossings of its surface can tell a shell out there from a cavity.
  const turned = new Float32Array(
    new THREE.BoxGeometry(100, 100, 100).rotateZ(Math.PI / 4).toNonIndexed().getAttribute('position').array
  )
  assert.equal(soupHasReversedFaces(turned), false)

  const insideOutAt = (x: number, y: number, z: number): Float32Array => {
    const soup = shell(1, x, true)
    for (let i = 0; i < soup.length; i += 3) {
      soup[i + 1]! += y
      soup[i + 2]! += z
    }
    return soup
  }
  assert.equal(soupHasReversedFaces(join(turned, insideOutAt(65, 65, 0))), true)
  // From here the way out passes right through the solid: in one side and out the other.
  assert.equal(soupHasReversedFaces(join(turned, insideOutAt(-65, -65, -40))), true)
  assert.equal(soupHasReversedFaces(join(turned, insideOutAt(0, 0, 0))), false)
})

/** A block with `perSide`^3 small cavities in it, each a tetrahedron facing inward. */
function lattice(perSide: number): Float32Array {
  const block = shell(perSide * 2 + 2, 0)
  const cavities: number[] = []
  const size = 0.3
  for (let i = 0; i < perSide; i += 1) for (let j = 0; j < perSide; j += 1) for (let k = 0; k < perSide; k += 1) {
    const [x, y, z] = [2 * i - perSide + 1, 2 * j - perSide + 1, 2 * k - perSide + 1]
    const corners = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(([a, b, c]) => [x + a! * size, y + b! * size, z + c! * size])
    for (const face of [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]) cavities.push(...face.flatMap((corner) => corners[corner]!))
  }
  return join(block, new Float32Array(cavities))
}

test('a lattice of thousands of cavities is judged within its budget', () => {
  // 21,952 hollows. Comparing each with every other took over seven seconds; the budget stops that
  // after a fraction of a second, and leaves the mark off.
  const block = lattice(28)
  const startedAt = performance.now()
  assert.equal(soupHasReversedFaces(block), false)
  const elapsed = performance.now() - startedAt
  assert.ok(elapsed < 3_500, `took ${Math.round(elapsed)} ms`)
})

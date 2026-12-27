import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { liftedTriangle, triangleNormal } from './paintOverlayLift'
import { buildTrianglePaintOverlay, SUPPORT_PAINT_COLORS } from './supportPaint'

const LIFT = 0.05

/** Each lifted corner's height above its own triangle, and where each source position ended up. */
function liftAll(positions: Float32Array) {
  const clearances: number[] = []
  const placesByCorner = new Map<string, Set<string>>()
  const normal = new Float64Array(3)
  for (let triangle = 0; triangle < positions.length / 9; triangle += 1) {
    if (!triangleNormal(positions, triangle, normal)) continue
    liftedTriangle(positions, triangle, LIFT).forEach((lifted, side) => {
      const o = triangle * 9 + side * 3
      const [x, y, z] = [positions[o]!, positions[o + 1]!, positions[o + 2]!]
      clearances.push((lifted.x - x) * normal[0]! + (lifted.y - y) * normal[1]! + (lifted.z - z) * normal[2]!)
      const key = `${x + 0},${y + 0},${z + 0}`
      const places = placesByCorner.get(key) ?? new Set()
      places.add(`${lifted.x.toFixed(6)},${lifted.y.toFixed(6)},${lifted.z.toFixed(6)}`)
      placesByCorner.set(key, places)
    })
  }
  return { clearances, places: [...placesByCorner.values()].map((set) => set.size) }
}

function positionsOf(geometry: THREE.BufferGeometry): Float32Array {
  return Float32Array.from(geometry.toNonIndexed().getAttribute('position').array)
}

test('triangles that share a corner stay joined there and all clear the surface', () => {
  // A cube has the sharpest corners of the two; an icosahedron's are welded exactly, as a mesh's are.
  for (const positions of [positionsOf(new THREE.BoxGeometry(10, 10, 10)), positionsOf(new THREE.OctahedronGeometry(10, 0))]) {
    const { clearances, places } = liftAll(positions)
    assert.ok(places.every((count) => count === 1), 'a shared corner came apart')
    assert.ok(clearances.every((clearance) => clearance >= LIFT * 0.999), `lowest ${Math.min(...clearances)}`)
    assert.ok(clearances.every((clearance) => clearance <= LIFT * 2))
  }
})

test('a flat face is lifted straight up', () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0])
  for (const triangle of [0, 1]) {
    for (const corner of liftedTriangle(positions, triangle, LIFT)) assert.ok(Math.abs(corner.z - LIFT) < 1e-6)
  }
})

test('two faces back to back each rise from their own side', () => {
  // The same triangle twice, wound the other way: there is no common outside to share.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0])
  assert.ok(liftedTriangle(positions, 0, LIFT).every((corner) => Math.abs(corner.z - LIFT) < 1e-6))
  assert.ok(liftedTriangle(positions, 1, LIFT).every((corner) => Math.abs(corner.z + LIFT) < 1e-6))
})

test('the painted overlay of a curved surface has no gaps between whole and split triangles', () => {
  const geometry = new THREE.BufferGeometry()
  const positions = positionsOf(new THREE.OctahedronGeometry(10, 0))
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  // Triangle 0 is split in four (each child filament 1), the others are painted whole.
  const codes = Object.fromEntries(Array.from({ length: 8 }, (_unused, triangle) => [triangle, triangle === 0 ? '44443' : '4']))
  const overlay = buildTrianglePaintOverlay(geometry, codes, { palette: SUPPORT_PAINT_COLORS, name: 'test', offsetFactor: -1 })!
  const painted = overlay.geometry.getAttribute('position')
  assert.equal(painted.count / 3, 11)
  const corners = new Set<string>()
  for (let index = 0; index < painted.count; index += 1) {
    corners.add([painted.getX(index), painted.getY(index), painted.getZ(index)].map((value) => (value + 0).toFixed(4)).join())
  }
  // Six corners of the octahedron, plus the three edge midpoints of the split triangle.
  assert.equal(corners.size, 9)
})

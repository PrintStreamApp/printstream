/**
 * How far, and which way, each corner of a mesh is lifted so that a painted overlay floats just above
 * the surface without coming apart.
 *
 * Lifting every triangle along its own normal pulls neighbours on a curved surface away from each
 * other, and the model underneath shows through as specks at the shared corners. Here the triangles
 * that meet at a corner share one lift: along the average of their normals, and far enough that each of
 * them still clears the surface by the asked distance.
 */

/** Per-corner lifts of one position array, shared by every overlay built on it. */
export interface CornerLifts {
  /** For each triangle corner, its point: corners at the same place share one. */
  pointOf: Uint32Array
  /** Three floats per point: what to add for a lift of 1. All 0 where the triangles have no common outside. */
  directions: Float32Array
}

/** The least a corner's direction may agree with its flattest-lying triangle; it caps the lift at twice the distance. */
const MIN_AGREEMENT = 0.5
/** Below this a triangle would hardly rise at the corner, so it is lifted along its own normal instead. */
const MIN_CLEARANCE = 0.5

/** Reused between calls, which run by the hundred thousand while a painted model loads. */
const faceNormal = new Float64Array(3)

/** Keyed by the array, so a geometry that gets new positions gets new lifts. */
const liftsByPositions = new WeakMap<ArrayLike<number> & object, CornerLifts>()

/** Give corners at the same position the same number, without a string key per corner: meshes reach millions. */
function weldCorners(positions: ArrayLike<number>, cornerCount: number): { pointOf: Uint32Array; pointCount: number } {
  const pointOf = new Uint32Array(cornerCount)
  // One corner per point, to compare positions with.
  const firstCorner = new Uint32Array(cornerCount)
  let pointCount = 0

  // Open addressing at most half full; an entry is a point number plus 1.
  let size = 16
  while (size < cornerCount * 2) size *= 2
  const table = new Uint32Array(size)
  const floats = new Float32Array(3)
  const bits = new Int32Array(floats.buffer)

  for (let corner = 0; corner < cornerCount; corner += 1) {
    const x = positions[corner * 3]!
    const y = positions[corner * 3 + 1]!
    const z = positions[corner * 3 + 2]!
    // Adding 0 turns -0 into 0, which compare as equal but differ in bits.
    floats[0] = x + 0
    floats[1] = y + 0
    floats[2] = z + 0
    let hash = Math.imul(bits[0]!, 73856093) ^ Math.imul(bits[1]!, 19349663) ^ Math.imul(bits[2]!, 83492791)
    hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
    let entry = (hash ^ (hash >>> 16)) & (size - 1)

    for (;;) {
      const point = table[entry]! - 1
      if (point < 0) {
        table[entry] = pointCount + 1
        firstCorner[pointCount] = corner
        pointOf[corner] = pointCount
        pointCount += 1
        break
      }
      const other = firstCorner[point]! * 3
      if (positions[other] === x && positions[other + 1] === y && positions[other + 2] === z) {
        pointOf[corner] = point
        break
      }
      entry = (entry + 1) & (size - 1)
    }
  }
  return { pointOf, pointCount }
}

/** The unit normal of one triangle, written to `into`; false for a triangle without an area. */
export function triangleNormal(positions: ArrayLike<number>, triangle: number, into: Float64Array): boolean {
  const o = triangle * 9
  const abx = positions[o + 3]! - positions[o]!
  const aby = positions[o + 4]! - positions[o + 1]!
  const abz = positions[o + 5]! - positions[o + 2]!
  const acx = positions[o + 6]! - positions[o]!
  const acy = positions[o + 7]! - positions[o + 1]!
  const acz = positions[o + 8]! - positions[o + 2]!
  const nx = aby * acz - abz * acy
  const ny = abz * acx - abx * acz
  const nz = abx * acy - aby * acx
  const length = Math.sqrt(nx * nx + ny * ny + nz * nz)
  into[0] = length > 0 ? nx / length : 0
  into[1] = length > 0 ? ny / length : 0
  into[2] = length > 0 ? nz / length : 0
  return length > 0
}

/** The angle a triangle has at one of its corners, so that how a face is cut up does not sway the average. */
function cornerAngle(positions: ArrayLike<number>, triangle: number, side: number): number {
  const at = (triangle * 3 + side) * 3
  const next = (triangle * 3 + (side + 1) % 3) * 3
  const previous = (triangle * 3 + (side + 2) % 3) * 3
  const ux = positions[next]! - positions[at]!
  const uy = positions[next + 1]! - positions[at + 1]!
  const uz = positions[next + 2]! - positions[at + 2]!
  const vx = positions[previous]! - positions[at]!
  const vy = positions[previous + 1]! - positions[at + 1]!
  const vz = positions[previous + 2]! - positions[at + 2]!
  const cx = uy * vz - uz * vy
  const cy = uz * vx - ux * vz
  const cz = ux * vy - uy * vx
  return Math.atan2(Math.sqrt(cx * cx + cy * cy + cz * cz), ux * vx + uy * vy + uz * vz)
}

/**
 * The lifts of a mesh's corners, worked out once per position array.
 *
 * @param positions Nine floats per triangle, as the editor's non-indexed meshes hold them.
 */
export function getCornerLifts(positions: ArrayLike<number> & object): CornerLifts {
  const known = liftsByPositions.get(positions)
  if (known) return known

  const triangleCount = Math.floor(positions.length / 9)
  const { pointOf, pointCount } = weldCorners(positions, triangleCount * 3)
  const directions = new Float32Array(pointCount * 3)
  const normal = new Float64Array(3)

  // The average normal at each point.
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    if (!triangleNormal(positions, triangle, normal)) continue
    for (let side = 0; side < 3; side += 1) {
      const angle = cornerAngle(positions, triangle, side)
      const d = pointOf[triangle * 3 + side]! * 3
      directions[d] = directions[d]! + normal[0]! * angle
      directions[d + 1] = directions[d + 1]! + normal[1]! * angle
      directions[d + 2] = directions[d + 2]! + normal[2]! * angle
    }
  }
  for (let d = 0; d < directions.length; d += 3) {
    const length = Math.sqrt(directions[d]! ** 2 + directions[d + 1]! ** 2 + directions[d + 2]! ** 2)
    const scale = length > 1e-6 ? 1 / length : 0
    directions[d] = directions[d]! * scale
    directions[d + 1] = directions[d + 1]! * scale
    directions[d + 2] = directions[d + 2]! * scale
  }

  // How well it agrees with the triangle that lies flattest to it, which sets how far to go.
  const agreement = new Float32Array(pointCount).fill(1)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    if (!triangleNormal(positions, triangle, normal)) continue
    for (let side = 0; side < 3; side += 1) {
      const point = pointOf[triangle * 3 + side]!
      const dot = normal[0]! * directions[point * 3]! + normal[1]! * directions[point * 3 + 1]! + normal[2]! * directions[point * 3 + 2]!
      if (dot < agreement[point]!) agreement[point] = dot
    }
  }
  for (let point = 0; point < pointCount; point += 1) {
    const scale = 1 / Math.max(agreement[point]!, MIN_AGREEMENT)
    directions[point * 3] = directions[point * 3]! * scale
    directions[point * 3 + 1] = directions[point * 3 + 1]! * scale
    directions[point * 3 + 2] = directions[point * 3 + 2]! * scale
  }

  const lifts = { pointOf, directions }
  liftsByPositions.set(positions, lifts)
  return lifts
}

/**
 * One triangle's three corners, lifted. A sharp spike, where the shared lift would leave this triangle
 * on or under its own surface, falls back to the triangle's own normal at that corner.
 */
export function liftedTriangle(
  positions: ArrayLike<number> & object,
  triangle: number,
  distance: number
): [{ x: number; y: number; z: number }, { x: number; y: number; z: number }, { x: number; y: number; z: number }] {
  const { pointOf, directions } = getCornerLifts(positions)
  const normal = faceNormal
  triangleNormal(positions, triangle, normal)

  const corner = (side: number) => {
    const o = (triangle * 3 + side) * 3
    const d = pointOf[triangle * 3 + side]! * 3
    const clearance = normal[0]! * directions[d]! + normal[1]! * directions[d + 1]! + normal[2]! * directions[d + 2]!
    const isShared = clearance >= MIN_CLEARANCE
    return {
      x: positions[o]! + distance * (isShared ? directions[d]! : normal[0]!),
      y: positions[o + 1]! + distance * (isShared ? directions[d + 1]! : normal[1]!),
      z: positions[o + 2]! + distance * (isShared ? directions[d + 2]! : normal[2]!)
    }
  }
  return [corner(0), corner(1), corner(2)]
}

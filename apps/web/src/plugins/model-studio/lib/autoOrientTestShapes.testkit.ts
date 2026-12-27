/**
 * Triangle soups of simple solids for the Auto-orient tests, all wound outwards.
 *
 * Kept apart from the tests so the scoring tests and the job tests build the same shapes. Each
 * builder returns nine numbers per triangle in millimetres.
 */

type Point = readonly [number, number, number]

/** Append one triangle. */
function push(soup: number[], a: Point, b: Point, c: Point): void {
  soup.push(...a, ...b, ...c)
}

/**
 * Extrude a flat outline along Z from `z0` to `z1`.
 *
 * `outline` is counter-clockwise seen from +Z; `caps` lists the outline's triangulation as index
 * triples, also counter-clockwise, so a shape that is not convex (a T) can be closed correctly.
 */
export function extrusionSoup(
  outline: ReadonlyArray<readonly [number, number]>,
  caps: ReadonlyArray<readonly [number, number, number]>,
  z0: number,
  z1: number
): Float32Array {
  const soup: number[] = []
  const at = (index: number, z: number): Point => [outline[index]![0], outline[index]![1], z]
  for (const [a, b, c] of caps) {
    push(soup, at(a, z1), at(b, z1), at(c, z1))
    push(soup, at(a, z0), at(c, z0), at(b, z0))
  }
  for (let index = 0; index < outline.length; index += 1) {
    const next = (index + 1) % outline.length
    push(soup, at(index, z0), at(next, z0), at(next, z1))
    push(soup, at(index, z0), at(next, z1), at(index, z1))
  }
  return new Float32Array(soup)
}

/** An axis-aligned box between two corners. */
export function boxSoup(min: Point, max: Point): Float32Array {
  return extrusionSoup(
    [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]],
    [[0, 1, 2], [0, 2, 3]],
    min[2],
    max[2]
  )
}

/** A regular prism (a faceted rod) about Z, from z=0 to `height`. */
export function rodSoup(radius: number, height: number, segments: number): Float32Array {
  const outline: Array<[number, number]> = []
  const caps: Array<[number, number, number]> = []
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2
    outline.push([Math.cos(angle) * radius, Math.sin(angle) * radius])
    if (index >= 2) caps.push([0, index - 1, index])
  }
  return extrusionSoup(outline, caps, 0, height)
}

/** A cone with its base on z=0 and its tip at z=`height`. */
export function coneSoup(radius: number, height: number, segments: number): Float32Array {
  const soup: number[] = []
  const rim = (index: number): Point => {
    const angle = (index / segments) * Math.PI * 2
    return [Math.cos(angle) * radius, Math.sin(angle) * radius, 0]
  }
  for (let index = 0; index < segments; index += 1) {
    push(soup, rim(index), rim(index + 1), [0, 0, height])
    push(soup, [0, 0, 0], rim(index + 1), rim(index))
  }
  return new Float32Array(soup)
}

/**
 * A T seen from the front (bar 40 wide and 10 tall on a stem 10 wide and 20 tall), 10 deep.
 * It is extruded along Z, so it LIES on its T-shaped face; turn it to stand it up.
 */
export function teeSoup(): Float32Array {
  return extrusionSoup(
    [[-5, 0], [5, 0], [5, 20], [20, 20], [20, 30], [-20, 30], [-20, 20], [-5, 20]],
    // No triangle edge passes through another's corner, so the solid is closed as a mesh and a
    // slicer loads it without repairing it.
    [[0, 1, 2], [0, 2, 7], [6, 7, 5], [7, 2, 5], [2, 4, 5], [2, 3, 4]],
    0,
    10
  )
}

/** Join several soups into one. */
export function joinSoups(...soups: Float32Array[]): Float32Array {
  const joined = new Float32Array(soups.reduce((total, soup) => total + soup.length, 0))
  let offset = 0
  for (const soup of soups) {
    joined.set(soup, offset)
    offset += soup.length
  }
  return joined
}

/** Row-major 3x3 rotation about a unit axis. */
export function rotationMatrix(axis: Point, angle: number): number[] {
  const [x, y, z] = axis
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const t = 1 - c
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c
  ]
}

/** Apply a row-major 3x3 matrix to a direction or point. */
export function applyMatrix(m: ReadonlyArray<number>, p: Point): [number, number, number] {
  return [
    m[0]! * p[0] + m[1]! * p[1] + m[2]! * p[2],
    m[3]! * p[0] + m[4]! * p[1] + m[5]! * p[2],
    m[6]! * p[0] + m[7]! * p[1] + m[8]! * p[2]
  ]
}

/** Turn a whole soup by a row-major 3x3 matrix. */
export function transformSoup(soup: Float32Array, m: ReadonlyArray<number>): Float32Array {
  const turned = new Float32Array(soup.length)
  for (let read = 0; read < soup.length; read += 3) {
    turned.set(applyMatrix(m, [soup[read]!, soup[read + 1]!, soup[read + 2]!]), read)
  }
  return turned
}

/** Enclosed volume; positive only when every triangle is wound outwards. */
export function soupVolume(soup: Float32Array): number {
  let volume = 0
  for (let read = 0; read < soup.length; read += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = soup.subarray(read, read + 9) as unknown as number[]
    volume += (ax! * (by! * cz! - bz! * cy!) - ay! * (bx! * cz! - bz! * cx!) + az! * (bx! * cy! - by! * cx!)) / 6
  }
  return volume
}

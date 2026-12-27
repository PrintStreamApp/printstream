/**
 * Mesh preparation for Auto-orient: turns an object's printed parts into the welded, world-space
 * triangle mesh that {@link module:autoOrient} scores.
 *
 * OWNS the three steps between "the scene's buffers" and "what the scoring reads": placing each
 * part in the world ({@link buildWorldTriangleSoup}), welding equal corners into shared vertices
 * ({@link weldTriangleSoup}) and the per-face normals and areas. Pure typed-array arithmetic: no
 * Three.js, no scene, so it runs in the Auto-orient worker and in plain unit tests.
 *
 * WHY WELD. BambuStudio scores an indexed mesh (`indexed_triangle_set`), ours arrive as triangle
 * soups. Welding changes no result (every face keeps its corners, bit for bit); it is here for
 * speed, because each candidate direction projects every VERTEX once, and a soup holds each one
 * about six times. The welded vertices are also the convex hull's input.
 *
 * Degenerate triangles (a repeated corner, or zero area) are dropped. Studio's loaders remove them
 * before the orienter ever runs, and a zero-area face has no normal to score.
 */

/** One printed part as the scene holds it: local positions, an optional index, and its world matrix. */
export interface OrientPart {
  /** xyz triples in the part's own frame. */
  positions: Float32Array
  /** Corner indices, three per triangle; null when `positions` is already a triangle soup. */
  index: Uint32Array | Uint16Array | null
  /** The part's world matrix, 16 numbers in column-major order (`THREE.Matrix4.elements`). */
  matrix: ArrayLike<number>
}

/** A welded triangle mesh in world millimetres, with the per-face values the scoring reads. */
export interface OrientMesh {
  /** Unique vertices, xyz triples. */
  vertices: Float32Array
  /** Three vertex numbers per face. */
  indices: Uint32Array
  /** Unit face normals, xyz triples, single precision like Studio's `its_face_normals`. */
  normals: Float32Array
  /** Face areas in mm2. */
  areas: Float32Array
}

/** Number of triangles a part contributes. */
function partTriangleCount(part: OrientPart): number {
  return Math.floor((part.index ? part.index.length : part.positions.length / 3) / 3)
}

/** Sign of the upper 3x3 determinant: negative means the matrix mirrors the part. */
function mirrors(m: ArrayLike<number>): boolean {
  const determinant =
    m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!)
    - m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!)
    + m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!)
  return determinant < 0
}

/**
 * Place every part in the world and return one triangle soup (nine numbers per triangle).
 *
 * A mirrored part has its corner order reversed. A mirror turns every triangle inside out, and the
 * scoring reads which way a face points to tell an overhang from a top surface, so without the
 * swap a mirrored object would be scored as its own negative.
 */
export function buildWorldTriangleSoup(parts: ReadonlyArray<OrientPart>): Float32Array {
  let triangles = 0
  for (const part of parts) triangles += partTriangleCount(part)
  const soup = new Float32Array(triangles * 9)

  let write = 0
  for (const part of parts) {
    const { positions, index, matrix: m } = part
    const flip = mirrors(m)
    const count = partTriangleCount(part)
    for (let triangle = 0; triangle < count; triangle += 1) {
      for (let corner = 0; corner < 3; corner += 1) {
        // Reversing the order of the last two corners is what turns the triangle back outwards.
        const sourceCorner = flip && corner > 0 ? 3 - corner : corner
        const slot = triangle * 3 + sourceCorner
        const vertex = (index ? index[slot]! : slot) * 3
        const x = positions[vertex]!
        const y = positions[vertex + 1]!
        const z = positions[vertex + 2]!
        soup[write] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
        soup[write + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
        soup[write + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
        write += 3
      }
    }
  }
  return soup
}

/** Smallest power of two that is at least `value`. */
function nextPowerOfTwo(value: number): number {
  let size = 1
  while (size < value) size *= 2
  return size
}

/**
 * Give every distinct corner position one vertex number.
 *
 * Positions are compared by their exact single-precision bits through an open-addressing table,
 * which keeps a million-triangle soup to a few hundred milliseconds where a `Map` keyed by strings
 * takes seconds. Returns the unique vertices and, for each soup corner, its vertex number.
 */
function weldCorners(soup: Float32Array): { vertices: Float32Array; cornerVertex: Uint32Array } {
  const cornerCount = soup.length / 3
  const bits = new Int32Array(soup.buffer, soup.byteOffset, soup.length)
  const tableSize = nextPowerOfTwo(Math.max(16, cornerCount * 2))
  const mask = tableSize - 1
  // Each slot holds a vertex number plus one, so zero means "empty".
  const table = new Uint32Array(tableSize)
  const cornerVertex = new Uint32Array(cornerCount)
  const unique = new Float32Array(soup.length)
  const uniqueBits = new Int32Array(unique.buffer)
  let vertexCount = 0

  for (let corner = 0; corner < cornerCount; corner += 1) {
    const base = corner * 3
    const bx = bits[base]!
    const by = bits[base + 1]!
    const bz = bits[base + 2]!
    let slot = (Math.imul(bx, 73856093) ^ Math.imul(by, 19349663) ^ Math.imul(bz, 83492791)) & mask

    for (;;) {
      const entry = table[slot]!
      if (entry === 0) {
        const target = vertexCount * 3
        uniqueBits[target] = bx
        uniqueBits[target + 1] = by
        uniqueBits[target + 2] = bz
        table[slot] = vertexCount + 1
        cornerVertex[corner] = vertexCount
        vertexCount += 1
        break
      }
      const candidate = (entry - 1) * 3
      if (uniqueBits[candidate] === bx && uniqueBits[candidate + 1] === by && uniqueBits[candidate + 2] === bz) {
        cornerVertex[corner] = entry - 1
        break
      }
      slot = (slot + 1) & mask
    }
  }
  return { vertices: unique.slice(0, vertexCount * 3), cornerVertex }
}

const f = Math.fround

/** Scale a single-precision vector to unit length the way Eigen's `normalized()` does, in place. */
function normalizeSingle(v: Float32Array): void {
  const squared = f(f(v[0]! * v[0]!) + f(f(v[1]! * v[1]!) + f(v[2]! * v[2]!)))
  if (!(squared > 0)) return
  const length = f(Math.sqrt(squared))
  v[0] = v[0]! / length
  v[1] = v[1]! / length
  v[2] = v[2]! / length
}

/** Single-precision cross product of `(a - b)` and `(c - d)`, written to `out`. */
function crossOfDifferences(
  vertices: Float32Array, a: number, b: number, c: number, d: number, out: Float32Array
): void {
  const ux = f(vertices[a]! - vertices[b]!), uy = f(vertices[a + 1]! - vertices[b + 1]!), uz = f(vertices[a + 2]! - vertices[b + 2]!)
  const vx = f(vertices[c]! - vertices[d]!), vy = f(vertices[c + 1]! - vertices[d + 1]!), vz = f(vertices[c + 2]! - vertices[d + 2]!)
  out[0] = f(uy * vz) - f(uz * vy)
  out[1] = f(uz * vx) - f(ux * vz)
  out[2] = f(ux * vy) - f(uy * vx)
}

/**
 * Weld a world-space triangle soup into the mesh the scoring reads, dropping degenerate triangles.
 *
 * Normals and areas follow Studio's own single-precision arithmetic step by step
 * (`face_normal_normalized`, which normalises twice, and `facet_area`), rounding after every
 * operation. That is not pedantry: candidates are grouped by normals rounded DOWN to 0.001 and
 * de-duplicated at a tolerance of 1e-7, so a normal that Studio computes as exactly (0, -1, 0) has
 * to come out exactly so here, or it lands in a different group.
 */
export function weldTriangleSoup(soup: Float32Array): OrientMesh {
  const { vertices, cornerVertex } = weldCorners(soup)
  const triangleCount = cornerVertex.length / 3
  const indices = new Uint32Array(triangleCount * 3)
  const normals = new Float32Array(triangleCount * 3)
  const areas = new Float32Array(triangleCount)
  const normal = new Float32Array(3)
  const doubled = new Float32Array(3)

  let kept = 0
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const a = cornerVertex[triangle * 3]!
    const b = cornerVertex[triangle * 3 + 1]!
    const c = cornerVertex[triangle * 3 + 2]!
    if (a === b || b === c || a === c) continue

    // `face_normal`: (v1 - v0) x (v2 - v1). `facet_area`: |(v0 - v1) x (v0 - v2)| / 2.
    crossOfDifferences(vertices, b * 3, a * 3, c * 3, b * 3, normal)
    crossOfDifferences(vertices, a * 3, b * 3, a * 3, c * 3, doubled)
    const area = f(Math.sqrt(f(f(doubled[0]! * doubled[0]!) + f(f(doubled[1]! * doubled[1]!) + f(doubled[2]! * doubled[2]!))))) / 2
    normalizeSingle(normal)
    normalizeSingle(normal)
    if (!(area > 0) || (normal[0] === 0 && normal[1] === 0 && normal[2] === 0)) continue

    indices[kept * 3] = a
    indices[kept * 3 + 1] = b
    indices[kept * 3 + 2] = c
    normals.set(normal, kept * 3)
    areas[kept] = area
    kept += 1
  }
  return {
    vertices,
    indices: indices.slice(0, kept * 3),
    normals: normals.slice(0, kept * 3),
    areas: areas.slice(0, kept)
  }
}

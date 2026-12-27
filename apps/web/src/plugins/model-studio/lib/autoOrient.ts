/**
 * BambuStudio's Auto-orient: which way up an object prints best.
 *
 * OWNS the port of `AutoOrienter` (`libslic3r/Orient.cpp`, parameter sets in `Orient.hpp`), as
 * shipped in BambuStudio 2.9.2.65, and the Z turn towards the auxiliary fan that the toolbar
 * button adds (`find_cooling_direction2`, same file). BambuStudio is AGPL-3.0, as is this
 * project's open core. Pure arithmetic over typed arrays: no Three.js, no scene. Callers prepare
 * the mesh with {@link module:autoOrientMesh}, supply its convex hull, and apply the answer.
 *
 * CONTRACT. {@link chooseOrientation} returns the world direction that should point UP, and an
 * optional turn about Z. It scores a fixed list of candidate directions and never searches between
 * them, exactly like Studio:
 *
 * 1. the current pose;
 * 2. the ten largest groups of faces that share a normal (rounded to 0.001), each represented by
 *    its largest face's exact normal (plus any that tie for tenth, see EQUAL GROUPS below);
 * 3. the same for the fourteen largest groups of convex-hull faces;
 * 4. the three principal axes of the surface, both ways (since 2.9.1, `add_principal_axes`), each
 *    snapped to a real face normal within one degree, so a thin rod is offered its end caps;
 * 5. eighteen fixed directions (the axes and their 45 degree diagonals).
 *
 * Each candidate is scored by `target_function`: overhang area raises the cost, and the area
 * resting on the first layer, its contour (`4 * sqrt(bottom)`) and the convex hull's bottom area
 * lower it. A candidate with almost nothing on the bed (under 0.1 mm2) is penalised by 100.
 *
 * WHICH PARAMETERS. The toolbar button runs with "Optimize support interface area" ticked, its
 * default (`OrientSettings::min_area`, `GLCanvas3D.hpp`), so `OrientJob::process` copies
 * `OrientParamsArea` over the defaults and clears `min_volume`. The command line (`--orient 1`)
 * reaches the same set through `orient(ModelObject*)`. That is {@link ORIENT_PARAMS_AREA} and the
 * default here. Unticking the box selects {@link ORIENT_PARAMS_VOLUME} with `min_volume`, which
 * weights each overhang by its height; it is ported for completeness and reachable through
 * {@link AutoOrientOptions.optimizeSupportInterfaceArea}.
 *
 * The overhang threshold is not a constant: `ASCENT = cos(PI - support_threshold_angle)`, taken
 * from the object's own setting or else the process (`OrientJob::get_orient_mesh`).
 *
 * WHERE THIS DIFFERS FROM STUDIO, on purpose:
 *
 * - TIES. Studio keeps its scores in a hash map and sorts with an unstable sort, so which of
 *   several equal-cost directions wins depends on hash order. Here ties go to the earlier
 *   candidate in the list above. Studio's one deliberate tie rule is kept: when the current pose
 *   scores within 1e-4 of the best, the object is left as it is. (Studio's loop also skips the last
 *   entry of its sorted list, `i < size() - 1`, which can only matter when every candidate ties.)
 * - ONE COPY AT A TIME. Studio builds its mesh from `ModelObject::mesh()`, which merges every
 *   copy of the object at its own placement, so two differently turned copies influence each
 *   other's answer. Here each copy is scored from its own printed geometry.
 * - APPEARANCE FACES. Studio triples the overhang cost of faces typed `eExteriorAppearance`
 *   (`APPERANCE_FACE_SUPP`). That type only exists on meshes from its CAD importer and is not
 *   carried by a 3MF, so it is treated as absent.
 * - PRECISION. Studio works in single precision; sums here are double. Face normals and areas
 *   are computed with Studio's own single-precision steps ({@link module:autoOrientMesh}) and
 *   vertex heights are rounded to single, so the 0.001 grouping and the thresholds see the values
 *   Studio sees.
 * - EQUAL GROUPS. When more face groups share an area than there are places left on the candidate
 *   list (the facets of a cone, the eight corners of a chamfered cube), Studio's choice among them
 *   follows the same hash order, so it scores an arbitrary few of them and can miss the best.
 *   Here every group that ties with the last place is scored as well (up to 32 more), so the
 *   answer does not depend on the order of the faces. Against the engine this is what made a
 *   chamfered cube land on the same corner; it can still differ where Studio's own pick was a
 *   matter of hash order.
 * - ROUND OBJECTS. Two equal principal moments (a cone, a rod) leave two of the three axes free to
 *   point anywhere around the third. Eigen and the Jacobi solver here pick different pairs, so
 *   those four candidates differ. They are never the ones that matter: the third axis is the same.
 * - HULL TRIANGLES. The hull is triangulated differently (see {@link module:autoOrientJob}), which
 *   moves the hull bottom term by a few mm2 where a hull face straddles the first layer.
 * - FAN TURN AXIS. Studio turns the object so its overhangs face the auxiliary fan with
 *   `rotation_from_two_vectors`, which for two exactly opposite directions picks an arbitrary
 *   perpendicular axis. Here the turn is always about Z, which is what it is for.
 * - FAN TURN AFTER A TIE. Studio measures the fan-facing overhangs for the lowest-cost entry of
 *   its sorted list even when the tie rule then keeps the current pose instead. Here they are
 *   measured for the pose that was actually chosen.
 *
 * NOT DIFFERENT, though it looks tempting: mesh size. Nothing is decimated or sampled. The cost is
 * one pass over the faces per candidate (about fifty), which is why callers run this in a worker.
 *
 * `area_projected` is declared in Studio's cost but never filled in, so its term is always zero
 * and is omitted.
 *
 * CHECKED AGAINST THE ENGINE. BambuStudio 2.9.2.65's command line logs every candidate with its
 * terms (`--orient 1 --debug 3`). On 23 models and poses (Benchy and the other stock models,
 * turned several ways, and the shapes in the tests) the candidates that both score agree term for
 * term to the log's one decimal, apart from the hull bottom term above. The chosen direction is
 * the same to within 0.06 degrees on 20, and on the other 3 an equally scored twin of it (the
 * other face of a plate or of a T, another strip of a round rod). That run covers the scoring and
 * the candidate list. It does not cover the fan turn, a process-level overhang angle or the merged
 * copies, which only the desktop application's path has.
 */
import type { OrientMesh } from './autoOrientMesh'

/** A direction or point as xyz. */
export type Vec3 = readonly [number, number, number]

/** The tunables `target_function` and `get_features` read, named as in `Orient.hpp`. */
export interface OrientCostParameters {
  TAR_A: number
  TAR_B: number
  RELATIVE_F: number
  CONTOUR_F: number
  BOTTOM_F: number
  BOTTOM_HULL_F: number
  TAR_C: number
  TAR_D: number
  TAR_E: number
  FIRST_LAY_H: number
  LAF_MAX: number
  LAF_MIN: number
  TAR_LAF: number
  BOTTOM_MIN: number
}

/** `OrientParamsArea`: the set behind "Optimize support interface area", Studio's default. */
export const ORIENT_PARAMS_AREA: OrientCostParameters = {
  TAR_A: 0.015,
  TAR_B: 0.177,
  RELATIVE_F: 20,
  CONTOUR_F: 0.5,
  BOTTOM_F: 2.5,
  BOTTOM_HULL_F: 0.1,
  TAR_C: 0.1,
  TAR_D: 1,
  TAR_E: 0.0115,
  FIRST_LAY_H: 0.2,
  LAF_MAX: 0.999,
  LAF_MIN: 0.97,
  TAR_LAF: 0.001,
  BOTTOM_MIN: 0.1
}

/** `OrientParams`: the set used with the option unticked, together with `min_volume`. */
export const ORIENT_PARAMS_VOLUME: OrientCostParameters = {
  TAR_A: 0.01,
  TAR_B: 0.177,
  RELATIVE_F: 6.610621027964314,
  CONTOUR_F: 0.23228623269775997,
  BOTTOM_F: 1.167152017941474,
  BOTTOM_HULL_F: 0.1,
  TAR_C: 0.24308070476924726,
  TAR_D: 0.6284515508160871,
  TAR_E: 0,
  FIRST_LAY_H: 0.2,
  LAF_MAX: 0.999,
  LAF_MIN: 0.9703,
  TAR_LAF: 0.01,
  BOTTOM_MIN: 0.1
}

/** `support_threshold_angle` when neither the object nor the process states one (`OrientMesh`). */
export const DEFAULT_OVERHANG_ANGLE = 30

/** libslic3r's `EPSILON`. */
const EPSILON = 1e-4

/** How many face-normal groups of the mesh and of its hull become candidates (`process`). */
const MESH_NORMAL_CANDIDATES = 10
const HULL_NORMAL_CANDIDATES = 14

/** Two group areas this close, relatively, count as tied for the last place on the list. */
const TIE_TOLERANCE = 1e-6

/** At most this many tied groups are added beyond Studio's limit, to bound a faceted sphere. */
const MAX_TIED_GROUPS = 32

/** `add_principal_axes` snaps an axis to a face normal within this many degrees. */
const PRINCIPAL_AXIS_SNAP_DEGREES = 1

/** `remove_duplicates` tolerance, in Eigen's `isApprox` sense. */
const DUPLICATE_TOLERANCE = 1e-7

/** Normal range of the overhangs the auxiliary fan is turned towards (`get_features`). */
const COOLING_NORMAL_MAX = Math.fround(-0.6427)
const COOLING_NORMAL_MIN = Math.fround(-0.97)

/** `find_cooling_direction2` tries this many directions around Z. */
const COOLING_SAMPLES = 180

const DIAGONAL = 0.70710678

/** `add_supplements`: the fixed directions, as DOWN vectors like every other candidate. */
const SUPPLEMENT_DIRECTIONS: ReadonlyArray<Vec3> = [
  [0, 0, -1], [DIAGONAL, 0, -DIAGONAL], [0, DIAGONAL, -DIAGONAL],
  [-DIAGONAL, 0, -DIAGONAL], [0, -DIAGONAL, -DIAGONAL],
  [1, 0, 0], [DIAGONAL, DIAGONAL, 0], [0, 1, 0], [-DIAGONAL, DIAGONAL, 0],
  [-1, 0, 0], [-DIAGONAL, -DIAGONAL, 0], [0, -1, 0], [DIAGONAL, -DIAGONAL, 0],
  [DIAGONAL, 0, DIAGONAL], [0, DIAGONAL, DIAGONAL],
  [-DIAGONAL, 0, DIAGONAL], [0, -DIAGONAL, DIAGONAL], [0, 0, 1]
]

/** What the caller may vary. Every field defaults to what Studio's toolbar button uses. */
export interface AutoOrientOptions {
  /** `support_threshold_angle` in degrees: faces steeper than this from vertical count as overhang. */
  overhangAngle?: number
  /** Studio's "Optimize support interface area" checkbox. Default true, as in Studio. */
  optimizeSupportInterfaceArea?: boolean
  /**
   * Where the printer's auxiliary fan blows from, as a sign on X: -1 left (or both sides), 1 right,
   * 0 for none. With a fan, the object is also turned about Z so its overhangs face it.
   */
  coolingDirection?: -1 | 0 | 1
}

/** One scored candidate, with the terms Studio logs at `--debug 3` for the same direction. */
export interface OrientCandidateScore {
  /** The world direction that would point up. */
  up: Vec3
  overhang: number
  bottom: number
  bottomHull: number
  contour: number
  areaLowAngleFaces: number
  /** `unprintability`: lower is better. */
  cost: number
}

/** The chosen orientation. */
export interface AutoOrientResult {
  /** World direction to turn to +Z. `[0, 0, 1]` means the object stays as it is. */
  up: Vec3
  /** Turn about +Z in radians, applied AFTER `up` is brought to +Z by the shortest turn. */
  yaw: number
  /** Every candidate in the order it was scored, for comparison with Studio's log. */
  candidates: OrientCandidateScore[]
}

/** Pack a normal rounded down to 0.001 into one number, like `quantize_vec3f` used as a map key. */
function quantizedNormalKey(normals: Float32Array, face: number): number {
  const qx = Math.floor(Math.fround(normals[face * 3]! * 1000)) + 1001
  const qy = Math.floor(Math.fround(normals[face * 3 + 1]! * 1000)) + 1001
  const qz = Math.floor(Math.fround(normals[face * 3 + 2]! * 1000)) + 1001
  return (qx * 2003 + qy) * 2003 + qz
}

/**
 * `area_cumulation_accurate`: the exact normals of the `limit` face groups with the most area.
 *
 * Faces are grouped by their rounded normal; a group is represented by its largest face's exact
 * normal, because the rounded one tilts the object by up to 0.06 degrees.
 */
function largestNormalGroups(mesh: OrientMesh, limit: number): Vec3[] {
  const faceCount = mesh.areas.length
  const groupOfKey = new Map<number, number>()
  // Single precision, accumulated in face order, as Studio does: near-equal groups rank the same.
  const totals = new Float32Array(faceCount)
  const largestArea = new Float32Array(faceCount)
  const largestFace = new Uint32Array(faceCount)

  for (let face = 0; face < faceCount; face += 1) {
    const key = quantizedNormalKey(mesh.normals, face)
    let group = groupOfKey.get(key)
    if (group === undefined) {
      group = groupOfKey.size
      groupOfKey.set(key, group)
    }
    const area = mesh.areas[face]!
    totals[group] = totals[group]! + area
    if (area > largestArea[group]!) {
      largestArea[group] = area
      largestFace[group] = face
    }
  }

  // Keep the best `limit` groups in order, earlier groups first among equals.
  const best: number[] = []
  for (let group = 0; group < groupOfKey.size; group += 1) {
    const total = totals[group]!
    if (best.length === limit && total <= totals[best[limit - 1]!]!) continue
    let position = best.length
    while (position > 0 && totals[best[position - 1]!]! < total) position -= 1
    best.splice(position, 0, group)
    if (best.length > limit) best.pop()
  }

  // Then every group that ties with the last place (see EQUAL GROUPS in the module header).
  if (best.length === limit) {
    const tied = totals[best[limit - 1]!]! * (1 - TIE_TOLERANCE)
    const chosen = new Set(best)
    for (let group = 0; group < groupOfKey.size && best.length < limit + MAX_TIED_GROUPS; group += 1) {
      if (!chosen.has(group) && totals[group]! >= tied) best.push(group)
    }
  }
  return best.map((group) => faceNormal(mesh, largestFace[group]!))
}

/** A face's stored normal. */
function faceNormal(mesh: OrientMesh, face: number): Vec3 {
  return [mesh.normals[face * 3]!, mesh.normals[face * 3 + 1]!, mesh.normals[face * 3 + 2]!]
}

/**
 * Eigenvectors of a symmetric 3x3 matrix by Jacobi rotations, sorted by ascending eigenvalue like
 * Eigen's `SelfAdjointEigenSolver`. `m` is row-major and is not modified.
 */
function symmetricEigenvectors(m: ReadonlyArray<number>): Vec3[] {
  const a = [[m[0]!, m[1]!, m[2]!], [m[3]!, m[4]!, m[5]!], [m[6]!, m[7]!, m[8]!]]
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

  for (let sweep = 0; sweep < 50; sweep += 1) {
    const offDiagonal = Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!)
    const diagonal = Math.abs(a[0]![0]!) + Math.abs(a[1]![1]!) + Math.abs(a[2]![2]!)
    if (offDiagonal <= 1e-15 * diagonal) break

    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (a[p]![q] === 0) continue
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!)
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(t * t + 1)
      const s = t * c
      for (let k = 0; k < 3; k += 1) {
        const akp = a[k]![p]!, akq = a[k]![q]!
        a[k]![p] = c * akp - s * akq
        a[k]![q] = s * akp + c * akq
      }
      for (let k = 0; k < 3; k += 1) {
        const apk = a[p]![k]!, aqk = a[q]![k]!
        a[p]![k] = c * apk - s * aqk
        a[q]![k] = s * apk + c * aqk
      }
      for (let k = 0; k < 3; k += 1) {
        const vkp = v[k]![p]!, vkq = v[k]![q]!
        v[k]![p] = c * vkp - s * vkq
        v[k]![q] = s * vkp + c * vkq
      }
    }
  }

  return [0, 1, 2]
    .sort((left, right) => a[left]![left]! - a[right]![right]!)
    .map((column) => [v[0]![column]!, v[1]![column]!, v[2]![column]!] as const)
}

/** Covariance of the SURFACE (area-weighted over every triangle), row-major; null for no area. */
function surfaceCovariance(mesh: OrientMesh): number[] | null {
  const { vertices, indices } = mesh
  let totalArea = 0
  const first = [0, 0, 0]
  const second = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  const corner = [0, 0, 0, 0, 0, 0, 0, 0, 0]

  for (let face = 0; face < mesh.areas.length; face += 1) {
    for (let k = 0; k < 3; k += 1) {
      const vertex = indices[face * 3 + k]! * 3
      corner[k * 3] = vertices[vertex]!
      corner[k * 3 + 1] = vertices[vertex + 1]!
      corner[k * 3 + 2] = vertices[vertex + 2]!
    }
    const ux = corner[3]! - corner[0]!, uy = corner[4]! - corner[1]!, uz = corner[5]! - corner[2]!
    const vx = corner[6]! - corner[0]!, vy = corner[7]! - corner[1]!, vz = corner[8]! - corner[2]!
    const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    if (area <= 0) continue

    const sum = [corner[0]! + corner[3]! + corner[6]!, corner[1]! + corner[4]! + corner[7]!, corner[2]! + corner[5]! + corner[8]!]
    totalArea += area
    for (let row = 0; row < 3; row += 1) {
      first[row] = first[row]! + (area / 3) * sum[row]!
      for (let column = 0; column < 3; column += 1) {
        const outer = corner[row]! * corner[column]! + corner[3 + row]! * corner[3 + column]!
          + corner[6 + row]! * corner[6 + column]! + sum[row]! * sum[column]!
        second[row * 3 + column] = second[row * 3 + column]! + (area / 12) * outer
      }
    }
  }
  if (totalArea < EPSILON) return null

  const covariance: number[] = []
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      covariance.push(second[row * 3 + column]! / totalArea - (first[row]! / totalArea) * (first[column]! / totalArea))
    }
  }
  return covariance
}

/** The face normal closest to `direction` when one lies within the snap angle, else `direction`. */
function snapToFaceNormal(mesh: OrientMesh, direction: Vec3, snapCosine: number): Vec3 {
  const { normals } = mesh
  let bestDot = -1
  let bestFace = 0
  for (let face = 0; face < mesh.areas.length; face += 1) {
    const dot = normals[face * 3]! * direction[0] + normals[face * 3 + 1]! * direction[1] + normals[face * 3 + 2]! * direction[2]
    if (dot > bestDot) {
      bestDot = dot
      bestFace = face
    }
  }
  return bestDot > snapCosine ? faceNormal(mesh, bestFace) : direction
}

/**
 * `add_principal_axes`: the three principal axes of the surface, each both ways.
 *
 * They are fixed to the body, so the candidate list no longer depends on how the object happens to
 * be lying. The cap of a long thin rod is smaller than any strip of its side and never makes the
 * area-ranked groups; its long axis is always here.
 */
function principalAxisDirections(mesh: OrientMesh): Vec3[] {
  const covariance = surfaceCovariance(mesh)
  if (!covariance) return []

  const snapCosine = Math.fround(Math.cos((PRINCIPAL_AXIS_SNAP_DEGREES * Math.PI) / 180))
  const directions: Vec3[] = []
  for (const eigenvector of symmetricEigenvectors(covariance)) {
    const axis = normalized(toSingle(eigenvector))
    for (const direction of [axis, [-axis[0], -axis[1], -axis[2]] as const]) {
      directions.push(snapToFaceNormal(mesh, direction, snapCosine))
    }
  }
  return directions
}

/** Round each component to single precision. */
function toSingle(vector: Vec3): Vec3 {
  return [Math.fround(vector[0]), Math.fround(vector[1]), Math.fround(vector[2])]
}

/** The vector scaled to unit length in single precision; a zero vector is returned unchanged. */
function normalized(vector: Vec3): Vec3 {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  return length > 0 ? toSingle([vector[0] / length, vector[1] / length, vector[2] / length]) : vector
}

/** Eigen's `a.isApprox(b, tolerance)` for two vectors. */
function isApprox(a: Vec3, b: Vec3, tolerance: number): boolean {
  const difference = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
  const smaller = Math.min(a[0] ** 2 + a[1] ** 2 + a[2] ** 2, b[0] ** 2 + b[1] ** 2 + b[2] ** 2)
  return difference <= tolerance * tolerance * smaller
}

/** `remove_duplicates`: drop repeats and zero vectors, keeping the first of each direction. */
function withoutDuplicates(directions: ReadonlyArray<Vec3>): Vec3[] {
  const kept: Vec3[] = []
  for (const direction of directions) {
    const zero = direction[0] === 0 && direction[1] === 0 && direction[2] === 0
    if (kept.length > 0 && zero) continue
    if (kept.some((earlier) => isApprox(earlier, direction, DUPLICATE_TOLERANCE))) continue
    kept.push(direction)
  }
  return kept
}

/**
 * Every direction Studio scores for this mesh, as DOWN vectors in `process()` order.
 *
 * Exported for tests: which directions are offered is half of the port, and the half 2.9.1 changed.
 */
export function candidateDownDirections(mesh: OrientMesh, hull: OrientMesh): Vec3[] {
  return withoutDuplicates([
    [0, 0, -1],
    ...largestNormalGroups(mesh, MESH_NORMAL_CANDIDATES),
    ...largestNormalGroups(hull, HULL_NORMAL_CANDIDATES),
    ...principalAxisDirections(mesh),
    ...SUPPLEMENT_DIRECTIONS.map(toSingle)
  ])
}

/** Height of every vertex along `up`, in single precision; returns the lowest. */
function projectVertices(vertices: Float32Array, up: Vec3, heights: Float32Array): number {
  let lowest = Infinity
  for (let vertex = 0, read = 0; read < vertices.length; vertex += 1, read += 3) {
    const height = vertices[read]! * up[0] + vertices[read + 1]! * up[1] + vertices[read + 2]! * up[2]
    heights[vertex] = height
    if (heights[vertex]! < lowest) lowest = heights[vertex]!
  }
  return lowest
}

/** Scratch buffers reused across candidates so a large mesh is not reallocated fifty times. */
interface ScoringScratch {
  meshHeights: Float32Array
  hullHeights: Float32Array
}

/** What `get_features` measures for one direction. */
interface DirectionFeatures {
  overhang: number
  bottom: number
  bottomHull: number
  contour: number
  areaLowAngleFaces: number
}

/**
 * `project_vertices` and `get_features` for one up direction.
 *
 * The first layer is sliced at half its height, so the bottom is the area of faces wholly below the
 * first layer height counted half, plus those wholly below half of it counted in full. Studio's
 * note: this keeps a large flat face from winning wrongly without disturbing complex objects that
 * touch the bed on little.
 */
function measureDirection(
  mesh: OrientMesh,
  hull: OrientMesh,
  up: Vec3,
  parameters: OrientCostParameters,
  ascent: number,
  weightByHeight: boolean,
  scratch: ScoringScratch
): DirectionFeatures {
  const lowest = projectVertices(mesh.vertices, up, scratch.meshHeights)
  projectVertices(hull.vertices, up, scratch.hullHeights)

  const firstLayer = Math.fround(parameters.FIRST_LAY_H)
  const firstLayerTop = Math.fround(lowest + firstLayer)
  const bottomLimit = firstLayerTop - EPSILON
  const lowerBottomLimit = Math.fround(lowest + Math.fround(firstLayer / 2)) - EPSILON
  const lowAngleMax = Math.fround(parameters.LAF_MAX)
  const lowAngleMin = Math.fround(parameters.LAF_MIN)

  const { indices, normals, areas } = mesh
  const heights = scratch.meshHeights
  let bottomUpper = 0
  let bottomLower = 0
  let overhang = 0
  let areaLowAngleFaces = 0

  for (let face = 0, corner = 0; face < areas.length; face += 1, corner += 3) {
    const z0 = heights[indices[corner]!]!
    const z1 = heights[indices[corner + 1]!]!
    const z2 = heights[indices[corner + 2]!]!
    const highest = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2)
    const area = areas[face]!
    const facing = Math.fround(normals[corner]! * up[0] + normals[corner + 1]! * up[1] + normals[corner + 2]! * up[2])

    const onLowerBottom = highest < lowerBottomLimit
    if (highest < bottomLimit) bottomUpper += area
    if (onLowerBottom) bottomLower += area

    if (facing < ascent && !onLowerBottom) {
      overhang += weightByHeight
        ? ((z0 + z1 + z2) / 3 - lowest) * area * Math.abs(facing - ascent)
        : area
    }

    const steepness = Math.abs(facing)
    if (steepness < lowAngleMax && steepness > lowAngleMin && highest > firstLayerTop) areaLowAngleFaces += area
  }

  const bottom = bottomUpper * 0.5 + bottomLower
  return {
    overhang,
    bottom,
    bottomHull: hullBottomArea(hull, scratch.hullHeights, bottomLimit),
    // Studio's own comment: this simple contour estimate beats the measured one on small bridges.
    contour: 4 * Math.sqrt(bottom),
    areaLowAngleFaces
  }
}

/** Area of the convex hull's faces that lie wholly within the first layer. */
function hullBottomArea(hull: OrientMesh, heights: Float32Array, bottomLimit: number): number {
  const { indices, areas } = hull
  let total = 0
  for (let face = 0, corner = 0; face < areas.length; face += 1, corner += 3) {
    const highest = Math.max(heights[indices[corner]!]!, heights[indices[corner + 1]!]!, heights[indices[corner + 2]!]!)
    if (highest < bottomLimit) total += areas[face]!
  }
  return total
}

/** `target_function`: the cost ("unprintability") of one direction's features. Lower is better. */
function unprintability(features: DirectionFeatures, parameters: OrientCostParameters, weightByHeight: boolean): number {
  const p = parameters
  const support = p.TAR_D + p.CONTOUR_F * features.contour + p.BOTTOM_F * features.bottom + p.BOTTOM_HULL_F * features.bottomHull
  let cost: number

  if (weightByHeight) {
    const overhang = features.overhang / 25
    cost = p.TAR_A * (overhang + p.TAR_B)
      + (p.RELATIVE_F * (overhang * p.TAR_C + p.TAR_D + p.TAR_LAF * features.areaLowAngleFaces)) / (support + p.TAR_E * overhang)
  } else {
    cost = (p.RELATIVE_F * (features.overhang * p.TAR_C + p.TAR_D + p.TAR_LAF * features.areaLowAngleFaces)) / support
  }

  // Too little on the bed to stand: effectively disqualified, but still ranked among its kind.
  if (features.bottom < p.BOTTOM_MIN) cost += 100
  return Math.fround(cost)
}

/**
 * The winning candidate's index.
 *
 * Lowest cost wins and the earlier candidate takes a tie. The exception is Studio's rule against
 * needless flips: candidate 0 is the current pose, and it is kept whenever it is within `EPSILON`
 * of the best.
 */
function bestCandidateIndex(candidates: ReadonlyArray<OrientCandidateScore>): number {
  let best = 0
  for (let index = 1; index < candidates.length; index += 1) {
    if (candidates[index]!.cost < candidates[best]!.cost) best = index
  }
  return Math.abs(candidates[0]!.cost - candidates[best]!.cost) < EPSILON ? 0 : best
}

/** The axis an upside-down object is turned over about, to land as it does in Studio. */
export const FLIP_AXIS: Vec3 = [1, 0, 0]

/** A unit quaternion as `[x, y, z, w]`. */
type Quaternion = readonly [number, number, number, number]

/**
 * The shortest turn that brings `up` to +Z.
 *
 * An exact flip has no shortest turn. Studio's (Eigen's `setFromTwoVectors`) is made about X,
 * as measured on the engine: flipping a model with `--orient 1` writes `diag(1, -1, -1)`. The
 * same axis is used here and by the caller that applies the turn ({@link FLIP_AXIS}).
 */
function quaternionToUp(up: Vec3): Quaternion {
  const w = up[2] + 1
  if (w < 1e-9) return [FLIP_AXIS[0], FLIP_AXIS[1], FLIP_AXIS[2], 0]
  // cross(up, +Z) = (up.y, -up.x, 0)
  const length = Math.hypot(up[1], up[0], w)
  return [up[1] / length, -up[0] / length, 0, w / length]
}

/** The horizontal part of `normal` after turning it by `q`. */
function rotatedXY(q: Quaternion, nx: number, ny: number, nz: number): [number, number] {
  const [qx, qy, qz, qw] = q
  // t = 2 * cross(q.xyz, n); n' = n + qw * t + cross(q.xyz, t)
  const tx = 2 * (qy * nz - qz * ny)
  const ty = 2 * (qz * nx - qx * nz)
  const tz = 2 * (qx * ny - qy * nx)
  return [nx + qw * tx + (qy * tz - qz * ty), ny + qw * ty + (qz * tx - qx * tz)]
}

/**
 * The overhangs the auxiliary fan should face, for the pose where `up` points up: each face's
 * horizontal normal after the turn, weighted by its area and by how far it leans over.
 *
 * `get_features` selects faces leaning between about 50 and 76 degrees past vertical that are not
 * on the bed, and weights each by `area * (1 - facing)`.
 */
function coolingOverhangs(mesh: OrientMesh, up: Vec3, parameters: OrientCostParameters, scratch: ScoringScratch): number[] {
  const lowest = projectVertices(mesh.vertices, up, scratch.meshHeights)
  const firstLayer = Math.fround(parameters.FIRST_LAY_H)
  const lowerBottomLimit = Math.fround(lowest + Math.fround(firstLayer / 2)) - EPSILON
  const turn = quaternionToUp(up)
  const { indices, normals, areas } = mesh
  const heights = scratch.meshHeights
  const overhangs: number[] = []

  for (let face = 0, corner = 0; face < areas.length; face += 1, corner += 3) {
    const nx = normals[corner]!, ny = normals[corner + 1]!, nz = normals[corner + 2]!
    const facing = Math.fround(nx * up[0] + ny * up[1] + nz * up[2])
    if (!(facing < COOLING_NORMAL_MAX && facing > COOLING_NORMAL_MIN)) continue
    const highest = Math.max(heights[indices[corner]!]!, heights[indices[corner + 1]!]!, heights[indices[corner + 2]!]!)
    if (highest < lowerBottomLimit) continue

    const weight = areas[face]! * (1 - facing)
    if (!(weight > 0)) continue
    const [x, y] = rotatedXY(turn, nx, ny, nz)
    overhangs.push(x, y, weight)
  }
  return overhangs
}

/**
 * `find_cooling_direction2`: how far to turn about Z so the overhangs face the auxiliary fan.
 *
 * Tries 180 directions two degrees apart and takes the one the weighted overhangs project onto
 * most. Returns 0 when that beats the fan's own direction by less than 1 mm2: a symmetric model
 * gains nothing from turning. `overhangs` holds `x, y, weight` triples.
 */
function coolingYaw(overhangs: ReadonlyArray<number>, coolingDirection: -1 | 1): number {
  let bestProjection = 0
  let bestSample = -1
  let fanProjection = 0

  for (let sample = 0; sample < COOLING_SAMPLES; sample += 1) {
    const angle = Math.fround((Math.fround(sample * (360 / COOLING_SAMPLES)) * Math.PI) / 180)
    const dx = Math.fround(Math.cos(angle))
    const dy = Math.fround(Math.sin(angle))

    let projection = 0
    for (let read = 0; read < overhangs.length; read += 3) {
      const along = overhangs[read]! * dx + overhangs[read + 1]! * dy
      if (along > 0) projection += overhangs[read + 2]! * along
    }
    if (projection > bestProjection) {
      bestProjection = projection
      bestSample = sample
    }
    // Studio's test also passes for the two neighbouring samples; the last one to pass is kept.
    if (dx * coolingDirection > 0.999) fanProjection = projection
  }

  if (bestSample < 0 || Math.abs(fanProjection - bestProjection) < 1) return 0
  const fanAngle = coolingDirection > 0 ? 0 : Math.PI
  const turn = fanAngle - (bestSample * 2 * Math.PI) / COOLING_SAMPLES
  return Math.atan2(Math.sin(turn), Math.cos(turn))
}

/**
 * Choose the orientation BambuStudio's Auto-orient would for this mesh.
 *
 * `mesh` is the object's printed geometry in world millimetres and `hull` its convex hull, both
 * from {@link module:autoOrientMesh}. Returns null for a mesh with no faces. The result is a
 * direction, not a matrix: callers own how a turn is applied to their scene.
 */
export function chooseOrientation(mesh: OrientMesh, hull: OrientMesh, options: AutoOrientOptions = {}): AutoOrientResult | null {
  if (mesh.areas.length === 0) return null

  const minimizeArea = options.optimizeSupportInterfaceArea ?? true
  const parameters = minimizeArea ? ORIENT_PARAMS_AREA : ORIENT_PARAMS_VOLUME
  const overhangAngle = options.overhangAngle ?? DEFAULT_OVERHANG_ANGLE
  const ascent = Math.fround(Math.cos(Math.PI - (overhangAngle * Math.PI) / 180))
  const scratch: ScoringScratch = {
    meshHeights: new Float32Array(mesh.vertices.length / 3),
    hullHeights: new Float32Array(hull.vertices.length / 3)
  }

  // Score every candidate. A candidate is a DOWN direction; Studio scores its negation, the up.
  const candidates = candidateDownDirections(mesh, hull).map((down): OrientCandidateScore => {
    // Subtracting from zero rather than negating keeps a level component at +0, not -0.
    const up: Vec3 = [0 - down[0], 0 - down[1], 0 - down[2]]
    const features = measureDirection(mesh, hull, up, parameters, ascent, !minimizeArea, scratch)
    return { up, ...features, cost: unprintability(features, parameters, !minimizeArea) }
  })
  const best = candidates[bestCandidateIndex(candidates)]!

  // Only the button's default mode turns towards the fan: Studio runs that step on its parallel
  // path alone, and `OrientParamsArea` is the set that enables it.
  const coolingDirection = options.coolingDirection ?? 0
  const yaw = minimizeArea && coolingDirection !== 0
    ? coolingYaw(coolingOverhangs(mesh, best.up, parameters, scratch), coolingDirection)
    : 0

  return { up: best.up, yaw, candidates }
}

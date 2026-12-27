/**
 * Detects meshes whose faces point the wrong way, so the object list can mark them.
 *
 * Runs in the mesh worker on each parsed triangle soup (`meshParseCore.ts`). Reporting only: the
 * slicer tolerates most such meshes, so nothing here changes geometry. Follows BambuStudio's
 * `MeshDiagnostics.cpp`, with one difference: edges shared by three or more faces are ignored,
 * because two solids touching along an edge have them without any face being reversed.
 */
import { analyzeSoupTopology, edgeKeyFor } from './meshTopology'

/**
 * Above this the check is skipped. At the limit it takes about 0.4 s on a desktop and several times
 * that on a phone, and it only decides whether the object list shows a mark.
 */
const MAX_CHECKED_TRIANGLES = 250_000

/** Volumes smaller than this share of the bounding diagonal cubed are rounding noise. */
const VOLUME_NOISE_RATIO = 1e-6

/**
 * Tests allowed while telling cavities from inside-out shells: shell against shell, then ray against
 * triangle. A lattice with thousands of hollows would otherwise cost a minute; past this the rest are
 * taken to be cavities, which leaves the mark off rather than guessing.
 */
const MAX_ENCLOSURE_TESTS = 20_000_000

/** How close to a triangle's edge, in barycentric units, a ray hit is too close to call. */
const EDGE_HIT_MARGIN = 1e-7

/**
 * Directions tried in turn for the enclosure ray. Skewed off every axis so they do not run along
 * the faces of boxy parts; a later one is only used when an earlier one hit an edge.
 */
const RAY_DIRECTIONS: ReadonlyArray<readonly [number, number, number]> = [
  [0.3713, 0.5571, 0.7428],
  [-0.6247, 0.2673, 0.7337],
  [0.5345, -0.8018, 0.2673],
  [-0.1826, -0.3651, -0.9129]
]

/**
 * Whether a soup (nine floats per triangle) has reversed faces: two neighbours that disagree on
 * which side is out, or a closed mesh with a shell that is inside out where it shows.
 */
export function soupHasReversedFaces(soup: Float32Array): boolean {
  if (soup.length / 9 > MAX_CHECKED_TRIANGLES) return false
  const topology = analyzeSoupTopology(soup)
  // A mesh written twice over has no meaningful neighbours to compare.
  if (!topology || topology.cover !== 1) return false
  const { ids, span, edgeUses } = topology

  // Neighbours that agree walk their shared edge in opposite directions, which cancels out.
  const directions = new Map<number, number>()
  for (let t = 0; t < ids.length; t += 3) {
    const corners = [ids[t]!, ids[t + 1]!, ids[t + 2]!] as const
    if (corners[0] === corners[1] || corners[1] === corners[2] || corners[0] === corners[2]) continue
    for (let side = 0; side < 3; side += 1) {
      const from = corners[side]!
      const to = corners[(side + 1) % 3]!
      const key = edgeKeyFor(span, from, to)
      directions.set(key, (directions.get(key) ?? 0) + (from < to ? 1 : -1))
    }
  }

  let closed = true
  for (const [key, uses] of edgeUses) {
    if (uses === 2 && directions.get(key) !== 0) return true
    if (uses !== 2) closed = false
  }
  return closed && hasExposedInsideOutShell(soup, labelShells(ids, span))
}

/** Which shell each triangle belongs to (-1 for a triangle with no area), and how many there are. */
interface ShellLabels {
  shellOf: Int32Array
  count: number
}

/**
 * Group triangles into shells: sets joined through shared edges. Joined by edge rather than by
 * vertex, so two solids that only touch at a corner are still judged one at a time.
 */
function labelShells(ids: Int32Array, span: number): ShellLabels {
  const triangleCount = ids.length / 3
  const parent = new Int32Array(triangleCount)
  for (let t = 0; t < triangleCount; t += 1) parent[t] = t
  const rootOf = (triangle: number): number => {
    let root = triangle
    while (parent[root] !== root) root = parent[root]!
    while (parent[triangle] !== root) {
      const next = parent[triangle]!
      parent[triangle] = root
      triangle = next
    }
    return root
  }

  const shellOf = new Int32Array(triangleCount).fill(-1)
  const firstOnEdge = new Map<number, number>()
  for (let t = 0; t < triangleCount; t += 1) {
    const corners = [ids[t * 3]!, ids[t * 3 + 1]!, ids[t * 3 + 2]!] as const
    if (corners[0] === corners[1] || corners[1] === corners[2] || corners[0] === corners[2]) continue
    shellOf[t] = 0
    for (let side = 0; side < 3; side += 1) {
      const key = edgeKeyFor(span, corners[side]!, corners[(side + 1) % 3]!)
      const neighbour = firstOnEdge.get(key)
      if (neighbour === undefined) firstOnEdge.set(key, t)
      else parent[rootOf(t)] = rootOf(neighbour)
    }
  }

  const shellOfRoot = new Map<number, number>()
  for (let t = 0; t < triangleCount; t += 1) {
    if (shellOf[t] === -1) continue
    const root = rootOf(t)
    let shell = shellOfRoot.get(root)
    if (shell === undefined) {
      shell = shellOfRoot.size
      shellOfRoot.set(root, shell)
    }
    shellOf[t] = shell
  }
  return { shellOf, count: shellOfRoot.size }
}

/** One shell's size and signed volume, plus a triangle of its own to probe from. */
interface ShellMeasure {
  /** Soup offset of the shell's first triangle. */
  start: number
  min: [number, number, number]
  max: [number, number, number]
  /** Six times the signed volume; negative when the faces point inward. */
  sixVolumes: number
}

/**
 * Measure every shell on its own. Each volume is taken from a corner of that shell, so a part far
 * from the origin keeps its precision, and each is later held against that shell's own size, so a
 * small shell beside a large one is not lost in the large one's rounding noise.
 */
function measureShells(soup: Float32Array, labels: ShellLabels): ShellMeasure[] {
  const shells: ShellMeasure[] = []
  for (let t = 0; t < labels.shellOf.length; t += 1) {
    const label = labels.shellOf[t]!
    if (label === -1) continue
    const o = t * 9
    const shell = shells[label] ??= {
      start: o,
      min: [Infinity, Infinity, Infinity],
      max: [-Infinity, -Infinity, -Infinity],
      sixVolumes: 0
    }

    for (let i = 0; i < 9; i += 1) {
      const axis = i % 3
      shell.min[axis] = Math.min(shell.min[axis]!, soup[o + i]!)
      shell.max[axis] = Math.max(shell.max[axis]!, soup[o + i]!)
    }

    const at = (offset: number) => soup[o + offset]! - soup[shell.start + (offset % 3)]!
    shell.sixVolumes += at(0) * (at(4) * at(8) - at(5) * at(7))
      - at(1) * (at(3) * at(8) - at(5) * at(6))
      + at(2) * (at(3) * at(7) - at(4) * at(6))
  }
  return shells
}

/** Whether a closed shell encloses a negative volume, meaning every face of it points inward. */
function isInsideOut(shell: ShellMeasure): boolean {
  const diagonal = Math.hypot(shell.max[0] - shell.min[0], shell.max[1] - shell.min[1], shell.max[2] - shell.min[2])
  return shell.sixVolumes / 6 < -VOLUME_NOISE_RATIO * diagonal ** 3
}

/**
 * Whether any inside-out shell of a closed soup can be seen from outside.
 *
 * An inward-facing shell enclosed by another shell is a cavity, which is how a hollow is modelled,
 * so it is not reported. This is BambuStudio's rule (`its_detect_reversed_faces`: only a
 * back-facing OUTERMOST hit from outside counts), reached from the shells rather than from rays
 * cast at the whole mesh. A verdict on the total volume missed a small inside-out shell beside a
 * larger sound one.
 */
function hasExposedInsideOutShell(soup: Float32Array, labels: ShellLabels): boolean {
  const shells = measureShells(soup, labels)
  let testsLeft = MAX_ENCLOSURE_TESTS
  for (let shell = 0; shell < shells.length; shell += 1) {
    if (!isInsideOut(shells[shell]!)) continue

    testsLeft -= shells.length
    if (testsLeft < 0) return false
    const probe = triangleCentre(soup, shells[shell]!.start)
    const around = shells.map((other, index) => index !== shell && boxContains(other, probe))
    if (!around.includes(true)) return true

    testsLeft -= labels.shellOf.length
    if (testsLeft < 0) return false
    if (!isEnclosed(soup, labels, around, probe)) return true
  }
  return false
}

type Point = readonly [number, number, number]

/** The centre of the triangle starting at soup offset `o`: a point on its shell and off its edges. */
function triangleCentre(soup: Float32Array, o: number): Point {
  return [
    (soup[o]! + soup[o + 3]! + soup[o + 6]!) / 3,
    (soup[o + 1]! + soup[o + 4]! + soup[o + 7]!) / 3,
    (soup[o + 2]! + soup[o + 5]! + soup[o + 8]!) / 3
  ]
}

function boxContains(shell: ShellMeasure, point: Point): boolean {
  for (let axis = 0; axis < 3; axis += 1) {
    if (point[axis]! < shell.min[axis]! || point[axis]! > shell.max[axis]!) return false
  }
  return true
}

/**
 * Whether `probe` lies inside one of the shells marked in `candidates`: a ray from it crosses that
 * shell's surface an odd number of times. Counted per shell, not in total, because a cavity inside
 * a solid that itself sits inside another crosses two surfaces on the way out and is still a cavity.
 * When every direction grazes an edge the answer is "enclosed", so a doubtful shell is not marked.
 */
function isEnclosed(soup: Float32Array, labels: ShellLabels, candidates: boolean[], probe: Point): boolean {
  const crossings = new Uint8Array(labels.count)
  for (const direction of RAY_DIRECTIONS) {
    crossings.fill(0)
    let sure = true
    for (let t = 0; t < labels.shellOf.length && sure; t += 1) {
      const shell = labels.shellOf[t]!
      if (shell === -1 || !candidates[shell]) continue
      const hit = rayHitsTriangle(soup, t * 9, probe, direction)
      if (hit === 'unsure') sure = false
      else if (hit === 'yes') crossings[shell]! ^= 1
    }
    if (sure) return crossings.includes(1)
  }
  return true
}

/**
 * Whether the ray from `origin` along `direction` passes through the triangle at soup offset `o`
 * (Moller-Trumbore). 'unsure' when it runs along the triangle's plane or meets it within
 * {@link EDGE_HIT_MARGIN} of an edge, where the two triangles sharing that edge could both count
 * the hit or both miss it.
 */
function rayHitsTriangle(soup: Float32Array, o: number, origin: Point, direction: Point): 'yes' | 'no' | 'unsure' {
  const ax = soup[o]!, ay = soup[o + 1]!, az = soup[o + 2]!
  const e1x = soup[o + 3]! - ax, e1y = soup[o + 4]! - ay, e1z = soup[o + 5]! - az
  const e2x = soup[o + 6]! - ax, e2y = soup[o + 7]! - ay, e2z = soup[o + 8]! - az

  const px = direction[1] * e2z - direction[2] * e2y
  const py = direction[2] * e2x - direction[0] * e2z
  const pz = direction[0] * e2y - direction[1] * e2x
  const det = e1x * px + e1y * py + e1z * pz
  const scale = Math.hypot(e1x, e1y, e1z) * Math.hypot(e2x, e2y, e2z)
  if (Math.abs(det) <= 1e-9 * scale) return 'unsure'

  const sx = origin[0] - ax, sy = origin[1] - ay, sz = origin[2] - az
  const u = (sx * px + sy * py + sz * pz) / det
  if (u < -EDGE_HIT_MARGIN || u > 1 + EDGE_HIT_MARGIN) return 'no'

  const qx = sy * e1z - sz * e1y
  const qy = sz * e1x - sx * e1z
  const qz = sx * e1y - sy * e1x
  const v = (direction[0] * qx + direction[1] * qy + direction[2] * qz) / det
  if (v < -EDGE_HIT_MARGIN || u + v > 1 + EDGE_HIT_MARGIN) return 'no'

  // Behind the probe is not a crossing on the way out.
  const distance = (e2x * qx + e2y * qy + e2z * qz) / det
  if (distance <= 0) return 'no'

  const nearEdge = u < EDGE_HIT_MARGIN || v < EDGE_HIT_MARGIN || u + v > 1 - EDGE_HIT_MARGIN
  return nearEdge ? 'unsure' : 'yes'
}

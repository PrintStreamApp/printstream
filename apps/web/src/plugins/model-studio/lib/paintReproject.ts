/**
 * Carries painting (supports, seam, colour, fuzzy skin) and part materials from the meshes a tool
 * consumed onto the mesh it produced: mesh boolean, merge into single part, cut and simplify.
 *
 * Paint is stored per triangle NUMBER, as a tree that splits the triangle by its corner order, so a
 * new mesh can only keep it by finding, for each of its triangles, the old triangle it came from:
 *
 *  1. A result triangle that IS a source triangle (same three corners, bit for bit) takes that
 *     triangle's codes unchanged. Its corners are written back in the source's order, because a
 *     code means something else on a triangle whose corners were turned.
 *  2. A result triangle that is a PIECE of a source triangle (what a cut or a boolean leaves of a
 *     triangle it crossed) is given a new tree: it is subdivided until each leaf lies in one state
 *     of the source's tree, so it carries its own part of the painting and nothing else.
 *  3. A result triangle no source covers (a new cut face) gets no supports, seam or fuzzy skin, and
 *     the material of the source it was carved out of.
 *
 * A REMESHED result (simplify) has no pieces of source triangles: each of its faces stands for many
 * old ones near it. Step 2 then draws the painting of all of them onto the face (`paintRemesh.ts`).
 *
 * A source whose material differs from the result's has that material written into its unpainted
 * faces as colour paint, which is what keeps a red part red once it is merged into a blue one
 * (BambuStudio's `fill_unpainted` before `reproject_paint_from_volumes`).
 *
 * A leaf that still crosses a paint edge at the smallest size takes the state covering most of it,
 * in every channel. Leaning the other way wears thin lines away, a little with each cut, and leaning
 * towards paint spreads them. Regions are refined coarsest first, so where a triangle is painted too
 * finely for its budget the whole of it loses sharpness evenly, and `coarsened` says so; nothing is
 * dropped.
 *
 * Pure and free of the DOM, so it runs in the boolean worker as well as on the page.
 */
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { TRIANGLE_PAINT_SOURCES, type TrianglePaintUserDataKey } from './meshParseCore'
import { PaintUnderFaceFinder } from './paintRemesh'
import { refinePaintRegions, refinePaintTree, SourcePaintTree } from './paintTreeRefinement'
import { decodePaintTree, encodePaintTree, type PaintTreeNode } from './trianglePaintTree'

/** Each paint layer's codes for one mesh, by triangle number. */
export type PaintByKey = Partial<Record<TrianglePaintUserDataKey, Record<number, string>>>

/** One painted mesh that went into the result. */
export interface PaintSource {
  /** Its triangles in the RESULT's frame, in the order and corner order its paint refers to. */
  soup: Float32Array
  paint: PaintByKey
  /** The 1-based material its unpainted faces print in. */
  filamentId: number
}

export interface PaintReprojection {
  /** The result's triangles, same order, with matched triangles' corners in their source's order. */
  soup: Float32Array
  paint: PaintByKey
  /** Whether some face was painted too finely to carry over at full sharpness, which the user is told. */
  coarsened: boolean
}

/** For a result whose faces are new ones laid along the source's surface, rather than pieces of it. */
export interface RemeshedSurface {
  /** The finest side to draw a paint edge with, in the result's own units. */
  leafEdge: number
}

/** How far a result face may sit from a source face and still count as lying on it, in mm. */
const COVER_DISTANCE_MM = 2e-3
/** How closely the two faces' normals must agree (either way round: a subtracted solid is flipped). */
const COVER_NORMAL_ALIGNMENT = 0.95
/** Whether any source has something the result would otherwise lose. */
export function hasPaintToReproject(sources: readonly PaintSource[], resultFilamentId: number): boolean {
  return sources.some((source) => source.filamentId !== resultFilamentId
    || Object.values(source.paint).some((codes) => codes && Object.keys(codes).length > 0))
}

/** Which corner leads a triangle's canonical order: the smallest by x, then y, then z. */
function leadCorner(soup: Float32Array, start: number): number {
  let lead = 0
  for (let corner = 1; corner < 3; corner += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const difference = soup[start + corner * 3 + axis]! - soup[start + lead * 3 + axis]!
      if (difference === 0) continue
      if (difference < 0) lead = corner
      break
    }
  }
  return lead
}

const hashFloats = new Float32Array(1)
const hashBits = new Uint32Array(hashFloats.buffer)

/** A hash of a triangle's nine numbers read from its lead corner, so a turned copy hashes the same. */
function triangleHash(soup: Float32Array, start: number, lead: number): number {
  let hash = 0
  for (let index = 0; index < 9; index += 1) {
    // `+ 0` folds -0 into 0, which compare equal and must hash equal.
    hashFloats[0] = soup[start + (lead * 3 + index) % 9]! + 0
    hash = (Math.imul(hash, 31) + hashBits[0]!) | 0
  }
  return hash
}

function sameTriangle(a: Float32Array, aStart: number, aLead: number, b: Float32Array, bStart: number, bLead: number): boolean {
  for (let index = 0; index < 9; index += 1) {
    if (a[aStart + (aLead * 3 + index) % 9] !== b[bStart + (bLead * 3 + index) % 9]) return false
  }
  return true
}

/** Finds the source triangle with exactly a given triangle's corners, in the same winding. */
class ExactTriangleIndex {
  private readonly heads = new Map<number, number>()
  private readonly next: Int32Array
  private readonly offsets: number[] = []

  constructor(private readonly sources: readonly PaintSource[]) {
    let total = 0
    for (const source of sources) {
      this.offsets.push(total)
      total += source.soup.length / 9
    }
    this.next = new Int32Array(total).fill(-1)
    sources.forEach((source, sourceIndex) => {
      for (let triangle = 0; triangle * 9 < source.soup.length; triangle += 1) {
        const hash = triangleHash(source.soup, triangle * 9, leadCorner(source.soup, triangle * 9))
        const id = this.offsets[sourceIndex]! + triangle
        // Chained so the FIRST source to hold a triangle wins when two hold the same one.
        const head = this.heads.get(hash)
        if (head === undefined) {
          this.heads.set(hash, id)
          continue
        }
        let tail = head
        while (this.next[tail]! >= 0) tail = this.next[tail]!
        this.next[tail] = id
      }
    })
  }

  find(soup: Float32Array, start: number): { source: number; triangle: number } | null {
    const lead = leadCorner(soup, start)
    let id = this.heads.get(triangleHash(soup, start, lead)) ?? -1
    while (id >= 0) {
      let source = this.offsets.length - 1
      while (this.offsets[source]! > id) source -= 1
      const triangle = id - this.offsets[source]!
      const candidate = this.sources[source]!.soup
      if (sameTriangle(soup, start, lead, candidate, triangle * 9, leadCorner(candidate, triangle * 9))) {
        return { source, triangle }
      }
      id = this.next[id]!
    }
    return null
  }
}

/** Finds the source face a point lies on, across all sources, through one search tree per source. */
class CoveringFaceFinder {
  private readonly trees: Array<MeshBVH | null>
  private readonly sizes: number[]
  private readonly hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  private readonly point = new THREE.Vector3()
  /** An arbitrary skew direction, so a ray does not run along a face or through an edge. */
  private readonly ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0.5377, 0.3183, 0.7807).normalize())
  private readonly sourceNormal = new THREE.Vector3()
  private readonly edgeA = new THREE.Vector3()
  private readonly edgeB = new THREE.Vector3()

  constructor(private readonly sources: readonly PaintSource[]) {
    this.trees = sources.map(() => null)
    this.sizes = sources.map((source) => {
      const box = new THREE.Box3().setFromArray(source.soup)
      return box.isEmpty() ? 0 : box.min.distanceTo(box.max)
    })
  }

  /** Built on first use: a result made only of whole source triangles never needs one. */
  treeFor(source: number): MeshBVH {
    const existing = this.trees[source]
    if (existing) return existing
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(this.sources[source]!.soup, 3))
    // `indirect` leaves the triangles in their own order, which is the order paint is numbered in.
    const tree = new MeshBVH(geometry, { indirect: true })
    this.trees[source] = tree
    return tree
  }

  private normalOf(source: number, triangle: number): THREE.Vector3 {
    const soup = this.sources[source]!.soup
    const start = triangle * 9
    this.edgeA.set(soup[start + 3]! - soup[start]!, soup[start + 4]! - soup[start + 1]!, soup[start + 5]! - soup[start + 2]!)
    this.edgeB.set(soup[start + 6]! - soup[start]!, soup[start + 7]! - soup[start + 1]!, soup[start + 8]! - soup[start + 2]!)
    return this.sourceNormal.crossVectors(this.edgeA, this.edgeB).normalize()
  }

  /**
   * The source face that the point lies ON, facing along `normal` (either way), or null.
   * Where two sources share the face, the nearer wins and then the smaller part, as in BambuStudio.
   */
  covering(x: number, y: number, z: number, normal: THREE.Vector3): { source: number; triangle: number } | null {
    this.point.set(x, y, z)
    let best: { source: number; triangle: number; distance: number } | null = null
    for (let source = 0; source < this.sources.length; source += 1) {
      if (this.sources[source]!.soup.length === 0) continue
      const hit = this.treeFor(source).closestPointToPoint(this.point, this.hit, 0, COVER_DISTANCE_MM)
      // The limit only prunes the search: a face farther away than it can still come back.
      if (!hit || hit.distance > COVER_DISTANCE_MM) continue
      if (Math.abs(this.normalOf(source, hit.faceIndex).dot(normal)) < COVER_NORMAL_ALIGNMENT) continue
      const isNearer = !best || hit.distance < best.distance - 1e-6
      const isTieForSmaller = best && Math.abs(hit.distance - best.distance) <= 1e-6
        && this.sizes[source]! < this.sizes[best.source]!
      if (isNearer || isTieForSmaller) best = { source, triangle: hit.faceIndex, distance: hit.distance }
    }
    return best
  }

  /** Whether a point is inside a source's solid, by how many times a ray from it leaves the mesh. */
  private contains(source: number): boolean {
    this.ray.origin.copy(this.point)
    return this.treeFor(source).raycast(this.ray, THREE.DoubleSide).length % 2 === 1
  }

  /**
   * The source a brand new face belongs to: whose material it takes.
   *
   * A face carved out of a solid lies inside that solid, which settles it even where two solids
   * touch and are equally near. Failing that (an open mesh has no inside), the nearest one.
   */
  owner(x: number, y: number, z: number): number | null {
    this.point.set(x, y, z)
    for (let source = 0; source < this.sources.length; source += 1) {
      if (this.sources[source]!.soup.length > 0 && this.contains(source)) return source
    }
    let best: number | null = null
    let bestDistance = Number.POSITIVE_INFINITY
    for (let source = 0; source < this.sources.length; source += 1) {
      if (this.sources[source]!.soup.length === 0) continue
      const hit = this.treeFor(source).closestPointToPoint(this.point, this.hit, 0, bestDistance)
      if (hit && hit.distance < bestDistance) {
        best = source
        bestDistance = hit.distance
      }
    }
    return best
  }
}

/** A copy of a tree with every state passed through `mapState`. */
function mapTreeStates(node: PaintTreeNode, mapState: (state: number) => number): PaintTreeNode {
  if (node.kind === 'leaf') return { kind: 'leaf', state: mapState(node.state) }
  return { ...node, children: node.children.map((child) => mapTreeStates(child, mapState)) }
}

function isUnpainted(node: PaintTreeNode): boolean {
  return node.kind === 'leaf' ? node.state === 0 : node.children.every(isUnpainted)
}

const UNPAINTED: PaintTreeNode = { kind: 'leaf', state: 0 }
const UNPAINTED_CODE = encodePaintTree(UNPAINTED)

/** A triangle in one state throughout. */
function filled(state: number): PaintTreeNode {
  return { kind: 'leaf', state }
}

/**
 * Work out the result's paint from the meshes it was made of.
 *
 * `resultFilamentId` is the material the result's unpainted faces will print in; a source in any
 * other material keeps it as colour paint. `onProgress` is called with 0..1 as triangles are done.
 * `remeshed` is for a result that was simplified out of its ONE source.
 */
export function reprojectPaint(
  result: Float32Array,
  sources: readonly PaintSource[],
  resultFilamentId: number,
  onProgress?: (fraction: number) => void,
  remeshed?: RemeshedSurface
): PaintReprojection {
  if (!hasPaintToReproject(sources, resultFilamentId)) return { soup: result, paint: {}, coarsened: false }

  const soup = result.slice()
  const paint: Record<TrianglePaintUserDataKey, Record<number, string>> = {
    supportPaint: {}, seamPaint: {}, colorPaint: {}, fuzzyPaint: {}
  }
  const exact = new ExactTriangleIndex(sources)
  const finder = new CoveringFaceFinder(sources)
  /** The colour a source's unpainted faces need on the result; 0 when it is the result's own. */
  const fillOf = (source: number) => (sources[source]!.filamentId === resultFilamentId ? 0 : sources[source]!.filamentId)
  const anyFill = sources.some((_, index) => fillOf(index) !== 0)
  const sourceTrees = new Map<string, SourcePaintTree>()
  const normal = new THREE.Vector3()
  const edgeA = new THREE.Vector3()
  const edgeB = new THREE.Vector3()
  const triangleCount = soup.length / 9
  const underFace = remeshed ? new PaintUnderFaceFinder(sources[0]!.soup, finder.treeFor(0)) : null
  // One face of a simplified model can take as long as thousands of a cut one's.
  const progressStep = remeshed ? 64 : 4096
  let coarsened = false

  const write = (key: TrianglePaintUserDataKey, triangle: number, tree: PaintTreeNode) => {
    if (!isUnpainted(tree)) paint[key][triangle] = encodePaintTree(tree)
  }
  const decoded = (key: TrianglePaintUserDataKey, source: number, triangle: number): PaintTreeNode => {
    const code = sources[source]!.paint[key]?.[triangle]
    return (code ? decodePaintTree(code) : null) ?? UNPAINTED
  }
  /** What a state of a source becomes on the result: in colour, "unpainted" can be a material. */
  const fillFor = (key: TrianglePaintUserDataKey, source: number) => (key === 'colorPaint' ? fillOf(source) : 0)
  /** Carry a whole triangle's code over. Untouched unless its unpainted parts need a material. */
  const carryWhole = (key: TrianglePaintUserDataKey, triangle: number, source: number, sourceTriangle: number) => {
    const code = sources[source]!.paint[key]?.[sourceTriangle]
    const fill = fillFor(key, source)
    if (fill === 0) {
      if (code && code !== UNPAINTED_CODE) paint[key][triangle] = code
      return
    }
    write(key, triangle, code ? mapTreeStates(decoded(key, source, sourceTriangle), (state) => state || fill) : filled(fill))
  }
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    if (onProgress && triangle % progressStep === 0) onProgress(triangle / triangleCount)
    const start = triangle * 9

    // 1. The triangle came through whole: its codes are still right, in the source's corner order.
    const same = exact.find(soup, start)
    if (same) {
      soup.set(sources[same.source]!.soup.subarray(same.triangle * 9, same.triangle * 9 + 9), start)
      for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
        carryWhole(userDataKey, triangle, same.source, same.triangle)
      }
      continue
    }

    if (remeshed && underFace) {
      if (!underFace.select(soup, triangle)) continue
      for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
        const under = underFace.paintUnder(sources[0]!.paint[userDataKey], soup, triangle)
        if (!under) continue
        const refined = refinePaintRegions(under.face, under.regions, under.regions.length, 0, remeshed.leafEdge)
        if (refined.ranOut) coarsened = true
        write(userDataKey, triangle, refined.tree)
      }
      continue
    }

    edgeA.set(soup[start + 3]! - soup[start]!, soup[start + 4]! - soup[start + 1]!, soup[start + 5]! - soup[start + 2]!)
    edgeB.set(soup[start + 6]! - soup[start]!, soup[start + 7]! - soup[start + 1]!, soup[start + 8]! - soup[start + 2]!)
    normal.crossVectors(edgeA, edgeB)
    // A triangle with no area shows nothing and has no face to find.
    if (normal.lengthSq() === 0) continue
    normal.normalize()
    const centreX = (soup[start]! + soup[start + 3]! + soup[start + 6]!) / 3
    const centreY = (soup[start + 1]! + soup[start + 4]! + soup[start + 7]!) / 3
    const centreZ = (soup[start + 2]! + soup[start + 5]! + soup[start + 8]!) / 3

    // 2. A piece of a source triangle: it takes its own part of that triangle's paint.
    const cover = finder.covering(centreX, centreY, centreZ, normal)
    if (cover) {
      for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
        const fill = fillFor(userDataKey, cover.source)
        const tree = decoded(userDataKey, cover.source, cover.triangle)
        if (tree.kind === 'leaf') {
          write(userDataKey, triangle, filled(tree.state || fill))
          continue
        }
        const cacheKey = `${userDataKey}:${cover.source}:${cover.triangle}`
        let sourceTree = sourceTrees.get(cacheKey)
        if (!sourceTree) {
          sourceTree = new SourcePaintTree(tree, sources[cover.source]!.soup, cover.triangle)
          sourceTrees.set(cacheKey, sourceTree)
        }
        const refined = refinePaintTree(sourceTree, soup, triangle, fill)
        if (refined.ranOut) coarsened = true
        write(userDataKey, triangle, refined.tree)
      }
      continue
    }

    // 3. A new face. Only its material can be known, and only when the sources differ in theirs.
    if (!anyFill) continue
    const owner = finder.owner(centreX, centreY, centreZ)
    if (owner !== null) write('colorPaint', triangle, filled(fillOf(owner)))
  }
  onProgress?.(1)

  return {
    soup,
    paint: Object.fromEntries(Object.entries(paint).filter(([, codes]) => Object.keys(codes).length > 0)),
    coarsened
  }
}

/**
 * Gives a piece of a painted triangle its own paint tree.
 *
 * A code splits its triangle by corner order, so the part of a triangle a cut leaves cannot reuse
 * the original's: it is subdivided afresh until each leaf lies in one state of the original.
 * `paintReproject.ts` finds which triangle a piece came from; this does the subdivision.
 *
 * Everything is measured in the plane of the SOURCE triangle, in millimetres, so a slanted face is
 * refined exactly as finely as a level one.
 */
import { trianglesOverlap, type FlatTriangle as Triangle } from './flatTriangles'
import {
  MAX_PAINT_CODE_LENGTH,
  paintLeafCodeLength,
  splitChildTriangles,
  splitOfLongSides,
  type PaintTreeNode,
  type PaintVec3
} from './trianglePaintTree'

/**
 * No side longer than this is left on a leaf that crosses a paint edge. BambuStudio's number
 * (`RegionPaintTargetEdge`): the finest stroke its brush, or ours, can lay down.
 */
export const LEAF_EDGE_MM = 0.2
/** BambuStudio's depth limit. A metre long triangle reaches the leaf size in thirteen levels. */
const MAX_SPLIT_DEPTH = 20
/**
 * Nodes one triangle may be given, as BambuStudio budgets a mesh: at least this many, and this many
 * times what the source's own tree holds. {@link MAX_PAINT_CODE_LENGTH} bounds it as well, so that
 * a result can always be saved.
 */
const MIN_NODE_BUDGET = 65_536
const NODE_BUDGET_PER_SOURCE_NODE = 16

const MIXED = -1
const NO_OVERLAP = -2

/** A part of a source triangle that is all one state. */
export interface PaintRegion {
  state: number
  triangle: Triangle
}

/** Twice the signed area of a flat triangle; positive when it runs counter-clockwise. */
function doubleArea([a, b, c]: Triangle): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** Twice the area two flat triangles share: the first clipped by each side of the second. */
function sharedDoubleArea(subject: Triangle, clip: Triangle): number {
  // Which side of each edge is inside depends on the winding, which a subtracted solid reverses.
  const inward = doubleArea(clip) >= 0 ? 1 : -1
  let polygon: PaintVec3[] = subject
  for (let edge = 0; edge < 3 && polygon.length > 0; edge += 1) {
    const from = clip[edge]!
    const to = clip[(edge + 1) % 3]!
    const depth = (p: PaintVec3) => inward * ((to.x - from.x) * (p.y - from.y) - (to.y - from.y) * (p.x - from.x))
    const kept: PaintVec3[] = []
    polygon.forEach((point, index) => {
      const next = polygon[(index + 1) % polygon.length]!
      const here = depth(point)
      const there = depth(next)
      if (here >= 0) kept.push(point)
      if ((here > 0 && there < 0) || (here < 0 && there > 0)) {
        const t = here / (here - there)
        kept.push({ x: point.x + (next.x - point.x) * t, y: point.y + (next.y - point.y) * t, z: 0 })
      }
    })
    polygon = kept
  }
  let area = 0
  for (let index = 1; index + 1 < polygon.length; index += 1) {
    area += doubleArea([polygon[0]!, polygon[index]!, polygon[index + 1]!])
  }
  return Math.abs(area)
}

/** The one state of some regions, MIXED when they differ, NO_OVERLAP when there are none. */
function stateOfRegions(regions: readonly PaintRegion[]): number {
  if (regions.length === 0) return NO_OVERLAP
  const state = regions[0]!.state
  return regions.every((region) => region.state === state) ? state : MIXED
}

/** The state covering the most of a triangle. An exact tie goes to paint over none. */
function dominantState(regions: readonly PaintRegion[], triangle: Triangle): number {
  const areas = new Map<number, number>()
  for (const region of regions) {
    areas.set(region.state, (areas.get(region.state) ?? 0) + sharedDoubleArea(region.triangle, triangle))
  }
  let best = 0
  let bestArea = areas.get(0) ?? 0
  for (const [state, area] of areas) {
    if (area > bestArea || (area === bestArea && best === 0)) {
      best = state
      bestArea = area
    }
  }
  return best
}

/** A painted triangle, flattened into its evenly painted regions. */
export class SourcePaintTree {
  /** How many nodes the tree holds, which sets how finely a piece of it may be redrawn. */
  readonly nodeCount: number
  readonly regions: readonly PaintRegion[]
  private readonly origin: PaintVec3
  private readonly along: PaintVec3
  private readonly across: PaintVec3

  /** `root` is the tree painted on triangle number `triangle` of `soup`. */
  constructor(root: PaintTreeNode, soup: Float32Array, triangle: number) {
    const corner = (index: number): PaintVec3 => ({
      x: soup[triangle * 9 + index * 3]!,
      y: soup[triangle * 9 + index * 3 + 1]!,
      z: soup[triangle * 9 + index * 3 + 2]!
    })
    const [a, b, c] = [corner(0), corner(1), corner(2)]
    this.origin = a
    this.along = normalized(subtract(b, a))
    this.across = normalized(cross(cross(this.along, subtract(c, a)), this.along))

    let nodes = 0
    const regions: PaintRegion[] = []
    /** Lists a subtree's regions and returns its one state, so an evenly painted part is one region. */
    const collect = (node: PaintTreeNode, area: Triangle): number => {
      nodes += 1
      if (node.kind === 'leaf') {
        regions.push({ state: node.state, triangle: area })
        return node.state
      }
      const first = regions.length
      const states = splitChildTriangles(area, node.splits, node.special)
        .map((child, index) => collect(node.children[index]!, child))
      if (states.some((state) => state === MIXED || state !== states[0])) return MIXED
      regions.length = first
      regions.push({ state: states[0]!, triangle: area })
      return states[0]!
    }
    collect(root, [this.toPlane(a), this.toPlane(b), this.toPlane(c)])
    this.nodeCount = nodes
    this.regions = regions
  }

  /** A point in the source triangle's own plane. */
  private toPlane(point: PaintVec3): PaintVec3 {
    const offset = subtract(point, this.origin)
    return { x: dot(offset, this.along), y: dot(offset, this.across), z: 0 }
  }

  /** Triangle number `triangle` of `soup`, which lies on this one, in this one's plane. */
  flatten(soup: Float32Array, triangle: number): Triangle {
    const corner = (index: number) => this.toPlane({
      x: soup[triangle * 9 + index * 3]!,
      y: soup[triangle * 9 + index * 3 + 1]!,
      z: soup[triangle * 9 + index * 3 + 2]!
    })
    return [corner(0), corner(1), corner(2)]
  }
}

function subtract(a: PaintVec3, b: PaintVec3): PaintVec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
}

function dot(a: PaintVec3, b: PaintVec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}

function cross(a: PaintVec3, b: PaintVec3): PaintVec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}

function normalized(a: PaintVec3): PaintVec3 {
  const length = Math.sqrt(dot(a, a)) || 1
  return { x: a.x / length, y: a.y / length, z: a.z / length }
}

/** A node being built. `regions` is the source's paint under it, until its state is settled. */
interface DraftNode {
  triangle: Triangle
  depth: number
  regions: readonly PaintRegion[]
  state: number
  split: { splits: 1 | 2 | 3; special: 0 | 1 | 2; children: DraftNode[] } | null
}

/**
 * What a piece may still take: nodes, and characters in the code it will be saved as.
 *
 * The characters are counted as the tree grows. A settled node counts for what it will take; one
 * still mixed counts for the longest it could, since it may yet become a leaf in that state.
 */
class RefinementBudget {
  private nodes: number
  private characters: number
  private readonly longestLeaf: number

  constructor(sourceNodes: number, regions: readonly PaintRegion[], private readonly fill: number) {
    this.nodes = Math.max(MIN_NODE_BUDGET, sourceNodes * NODE_BUDGET_PER_SOURCE_NODE)
    this.longestLeaf = regions.reduce(
      (longest, region) => Math.max(longest, paintLeafCodeLength(region.state)),
      paintLeafCodeLength(fill)
    )
    this.characters = MAX_PAINT_CODE_LENGTH - this.longestLeaf
  }

  /** Whether a mixed node may become a split with this many children. */
  allows(children: number): boolean {
    return this.nodes >= children && this.characters >= children * this.longestLeaf
  }

  /** Account for a mixed node having become a split with these children. */
  spend(children: readonly DraftNode[]): void {
    this.nodes -= children.length
    // The node's own leaf becomes a one-character split.
    this.characters += this.longestLeaf - 1
    for (const child of children) {
      this.characters -= child.state === MIXED ? this.longestLeaf : paintLeafCodeLength(child.state || this.fill)
    }
  }
}

/** The finished tree of a draft, with `fill` for "unpainted" and evenly painted splits folded up. */
function settledTree(node: DraftNode, fill: number): PaintTreeNode {
  if (!node.split) return { kind: 'leaf', state: node.state || fill }
  const { splits, special } = node.split
  const children = node.split.children.map((child) => settledTree(child, fill))
  const first = children[0]!
  if (first.kind === 'leaf' && children.every((child) => child.kind === 'leaf' && child.state === first.state)) return first
  return { kind: 'split', splits, special, children }
}

/** The paint tree for triangle number `triangle` of `soup`, a piece of `source`. */
export function refinePaintTree(
  source: SourcePaintTree,
  soup: Float32Array,
  triangle: number,
  fill: number
): { tree: PaintTreeNode; ranOut: boolean } {
  return refinePaintRegions(source.flatten(soup, triangle), source.regions, source.nodeCount, fill)
}

/**
 * The paint tree for a flat triangle, from the painted regions lying in its plane.
 *
 * `sourceNodes` is how many nodes the painting it comes from holds, and `leafEdge` the finest side
 * to split down to, in the units of the triangle.
 *
 * Works level by level, so every region still mixed is refined once before any is refined twice.
 * When the budget ends (`ranOut`), what is still mixed is as coarse everywhere rather than exact in
 * one corner and missing in the rest. `fill` is the state unpainted areas take on the result.
 */
export function refinePaintRegions(
  area: Triangle,
  painted: readonly PaintRegion[],
  sourceNodes: number,
  fill: number,
  leafEdge = LEAF_EDGE_MM
): { tree: PaintTreeNode; ranOut: boolean } {
  const draft = (area: Triangle, depth: number, within: readonly PaintRegion[]): DraftNode => {
    // Narrowing the parent's list is far cheaper than searching the whole source for every piece.
    const regions = within.filter((region) => trianglesOverlap(region.triangle, area))
    const state = stateOfRegions(regions)
    return { triangle: area, depth, regions: state === MIXED ? regions : [], state: state === NO_OVERLAP ? 0 : state, split: null }
  }

  const root = draft(area, 0, painted)
  const budget = new RefinementBudget(sourceNodes, root.regions, fill)
  let ranOut = false
  let level = root.state === MIXED ? [root] : []
  while (level.length > 0) {
    const nextLevel: DraftNode[] = []
    for (const node of level) {
      const shape = node.depth < MAX_SPLIT_DEPTH ? splitOfLongSides(node.triangle, leafEdge * leafEdge) : null
      if (shape && budget.allows(shape.splits + 1)) {
        const children = splitChildTriangles(node.triangle, shape.splits, shape.special)
          .map((child) => draft(child, node.depth + 1, node.regions))
        budget.spend(children)
        node.split = { ...shape, children }
        for (const child of children) if (child.state === MIXED) nextLevel.push(child)
      } else {
        if (shape) ranOut = true
        node.state = dominantState(node.regions, node.triangle)
      }
      node.regions = []
    }
    level = nextLevel
  }
  return { tree: settledTree(root, fill), ranOut }
}

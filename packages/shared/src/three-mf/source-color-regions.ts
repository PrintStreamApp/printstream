/**
 * Merges small colour fragments of an imported model into their surroundings.
 *
 * A texture reduced to a few colours leaves specks: an island of a handful of faces that would cost
 * a material change on every layer it crosses. This ports BambuStudio's "Gap Area" control
 * (`TextureImportDialog.cpp`, `build_color_patches` and `build_gap_merge_events`): the smallest
 * island is folded into the neighbour it shares the longest border with, colours that look alike
 * counting for more, and that repeats until every remaining island is at least the chosen share of
 * the model's surface. An island with no neighbour (a separate shell) keeps its colour.
 *
 * The work is in finding the islands and the order they merge in, so that is done once per palette
 * as a plan, in flat typed arrays, and choosing a share only reads the plan.
 */
import { deltaE2000, rgbToLab } from '../color-distance.js'
import { labelsPerWholeFace, type QuantizedSourceColors } from './source-color-paint.js'

/** BambuStudio's `kGapAreaMaxPercent`: the largest share the control accepts. */
export const MAX_COLOR_REGION_MERGE_PERCENT = 5

/** `kGapMergeColorSigma`: a colour difference of this much halves how readily two colours merge. */
const COLOR_AFFINITY_SIGMA = 10

interface Region {
  label: number
  area: number
  /** Length of the border shared with each neighbouring region; absent for a region with none. */
  borders: Map<number, number> | null
  isLive: boolean
}

/**
 * Which faces touch which, as flat arrays: the neighbours of face `f` are entries
 * `offsets[f]` to `offsets[f + 1]` of `faces` and `lengths` (the shared edge's length).
 */
interface FaceAdjacency {
  areas: Float64Array
  offsets: Uint32Array
  faces: Uint32Array
  lengths: Float64Array
}

function edgeLength(positions: ArrayLike<number>, from: number, to: number): number {
  return Math.hypot(
    (positions[to * 3] ?? 0) - (positions[from * 3] ?? 0),
    (positions[to * 3 + 1] ?? 0) - (positions[from * 3 + 1] ?? 0),
    (positions[to * 3 + 2] ?? 0) - (positions[from * 3 + 2] ?? 0)
  )
}

function faceAreas(mesh: RegionMesh): Float64Array {
  const { positions, indices } = mesh
  const areas = new Float64Array(indices.length / 3)
  for (let face = 0; face < areas.length; face += 1) {
    const a = indices[face * 3]! * 3
    const b = indices[face * 3 + 1]! * 3
    const c = indices[face * 3 + 2]! * 3
    const abx = (positions[b] ?? 0) - (positions[a] ?? 0)
    const aby = (positions[b + 1] ?? 0) - (positions[a + 1] ?? 0)
    const abz = (positions[b + 2] ?? 0) - (positions[a + 2] ?? 0)
    const acx = (positions[c] ?? 0) - (positions[a] ?? 0)
    const acy = (positions[c + 1] ?? 0) - (positions[a + 1] ?? 0)
    const acz = (positions[c + 2] ?? 0) - (positions[a + 2] ?? 0)
    areas[face] = 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx)
  }
  return areas
}

/**
 * Every pair of half-edges that lie on the same edge, as (earlier, later) half-edge numbers
 * (`face * 3 + side`), ordered by the later one and then the earlier one.
 *
 * Half-edges are bucketed by their lower vertex, so only the few around one vertex are compared
 * with each other and no per-edge object or map entry is made. An edge shared by more than two
 * faces yields every pair, which keeps a non-manifold model connected the way it looks.
 */
function sharedEdgePairs(mesh: RegionMesh): { earlier: Uint32Array; later: Uint32Array } {
  const { indices } = mesh
  const halfEdgeCount = indices.length
  const vertexCount = mesh.positions.length / 3
  const lower = new Uint32Array(halfEdgeCount)
  const upper = new Uint32Array(halfEdgeCount)
  const bucketStart = new Uint32Array(vertexCount + 1)
  for (let halfEdge = 0; halfEdge < halfEdgeCount; halfEdge += 1) {
    const from = indices[halfEdge]!
    const to = indices[halfEdge - (halfEdge % 3) + ((halfEdge % 3) + 1) % 3]!
    lower[halfEdge] = Math.min(from, to)
    upper[halfEdge] = Math.max(from, to)
    bucketStart[lower[halfEdge]! + 1]! += 1
  }
  for (let vertex = 0; vertex < vertexCount; vertex += 1) bucketStart[vertex + 1]! += bucketStart[vertex]!

  // Filled in ascending half-edge order, so each bucket lists its half-edges in that order too.
  const bucketed = new Uint32Array(halfEdgeCount)
  const fill = bucketStart.slice(0, vertexCount)
  for (let halfEdge = 0; halfEdge < halfEdgeCount; halfEdge += 1) bucketed[fill[lower[halfEdge]!]!++] = halfEdge

  // Two passes over the same comparisons: count the pairs per later half-edge, then place them.
  const pairStart = new Uint32Array(halfEdgeCount + 1)
  const forEachPair = (visit: (earlier: number, later: number) => void) => {
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      for (let at = bucketStart[vertex]! + 1; at < bucketStart[vertex + 1]!; at += 1) {
        const later = bucketed[at]!
        for (let before = bucketStart[vertex]!; before < at; before += 1) {
          if (upper[bucketed[before]!] === upper[later]) visit(bucketed[before]!, later)
        }
      }
    }
  }
  forEachPair((_earlier, later) => { pairStart[later + 1]! += 1 })
  for (let halfEdge = 0; halfEdge < halfEdgeCount; halfEdge += 1) pairStart[halfEdge + 1]! += pairStart[halfEdge]!

  const pairCount = pairStart[halfEdgeCount]!
  const earlier = new Uint32Array(pairCount)
  const later = new Uint32Array(pairCount)
  const place = pairStart.slice(0, halfEdgeCount)
  forEachPair((first, second) => {
    const at = place[second]!++
    earlier[at] = first
    later[at] = second
  })
  return { earlier, later }
}

/**
 * The neighbours of every face. A face lists the faces before it first, edge by edge, then the
 * faces after it in their own order: the order the regions and their borders are summed in, which
 * has to stay fixed for two runs to agree to the last digit.
 */
function measureFaces(mesh: RegionMesh): FaceAdjacency {
  const faceCount = mesh.indices.length / 3
  const { earlier, later } = sharedEdgePairs(mesh)
  const pairCount = earlier.length

  const offsets = new Uint32Array(faceCount + 1)
  for (let pair = 0; pair < pairCount; pair += 1) {
    offsets[Math.floor(earlier[pair]! / 3) + 1]! += 1
    offsets[Math.floor(later[pair]! / 3) + 1]! += 1
  }
  for (let face = 0; face < faceCount; face += 1) offsets[face + 1]! += offsets[face]!

  const faces = new Uint32Array(pairCount * 2)
  const lengths = new Float64Array(pairCount * 2)
  const fill = offsets.slice(0, faceCount)
  const add = (face: number, neighbour: number, length: number) => {
    const at = fill[face]!++
    faces[at] = neighbour
    lengths[at] = length
  }
  const lengthOf = (pair: number) => {
    const halfEdge = later[pair]!
    const side = halfEdge % 3
    return edgeLength(mesh.positions, mesh.indices[halfEdge]!, mesh.indices[halfEdge - side + (side + 1) % 3]!)
  }
  // The pairs come ordered by their later half-edge, so the first pass gives each face its
  // earlier neighbours and the second, in the same order, its later ones.
  for (let pair = 0; pair < pairCount; pair += 1) add(Math.floor(later[pair]! / 3), Math.floor(earlier[pair]! / 3), lengthOf(pair))
  for (let pair = 0; pair < pairCount; pair += 1) add(Math.floor(earlier[pair]! / 3), Math.floor(later[pair]! / 3), lengthOf(pair))
  return { areas: faceAreas(mesh), offsets, faces, lengths }
}

/** Connected islands of one colour, with the borders between them. Uncoloured faces join none. */
function buildRegions(faceLabels: ArrayLike<number>, adjacency: FaceAdjacency): { regions: Region[]; regionOfFace: Int32Array } {
  const faceCount = faceLabels.length
  const regionOfFace = new Int32Array(faceCount).fill(-1)
  const regions: Region[] = []
  const stack = new Uint32Array(faceCount)

  for (let seed = 0; seed < faceCount; seed += 1) {
    if (regionOfFace[seed] !== -1 || faceLabels[seed]! < 0) continue
    const region: Region = { label: faceLabels[seed]!, area: 0, borders: null, isLive: true }
    const index = regions.length
    regions.push(region)
    regionOfFace[seed] = index
    let depth = 0
    stack[depth++] = seed
    while (depth > 0) {
      const face = stack[--depth]!
      region.area += adjacency.areas[face]!
      for (let at = adjacency.offsets[face]!; at < adjacency.offsets[face + 1]!; at += 1) {
        const neighbour = adjacency.faces[at]!
        if (regionOfFace[neighbour] !== -1 || faceLabels[neighbour] !== region.label) continue
        regionOfFace[neighbour] = index
        stack[depth++] = neighbour
      }
    }
  }

  const addBorder = (region: Region, other: number, length: number) => {
    const borders = region.borders ?? (region.borders = new Map())
    borders.set(other, (borders.get(other) ?? 0) + length)
  }
  for (let face = 0; face < faceCount; face += 1) {
    const own = regionOfFace[face]!
    if (own < 0) continue
    for (let at = adjacency.offsets[face]!; at < adjacency.offsets[face + 1]!; at += 1) {
      const neighbour = adjacency.faces[at]!
      const other = regionOfFace[neighbour]!
      // Each shared edge is listed from both of its faces; count it from the lower one only.
      if (other < 0 || other === own || face > neighbour) continue
      addBorder(regions[own]!, other, adjacency.lengths[at]!)
      addBorder(regions[other]!, own, adjacency.lengths[at]!)
    }
  }
  return { regions, regionOfFace }
}

/** Fold one region into another: its area, and its borders with everything else. */
function foldRegion(regions: Region[], from: number, into: number): void {
  const source = regions[from]!
  const target = regions[into]!
  target.area += source.area
  const targetBorders = target.borders ?? (target.borders = new Map())
  targetBorders.delete(from)

  for (const [neighbour, length] of source.borders ?? []) {
    regions[neighbour]!.borders?.delete(from)
    if (neighbour === into) continue
    targetBorders.set(neighbour, (targetBorders.get(neighbour) ?? 0) + length)
    const neighbourBorders = regions[neighbour]!.borders ?? (regions[neighbour]!.borders = new Map())
    neighbourBorders.set(into, (neighbourBorders.get(into) ?? 0) + length)
  }
  source.isLive = false
  source.borders = null
}

/** The neighbour a region merges into: the longest border, weighted towards similar colours. */
function mergeTarget(regions: readonly Region[], index: number, affinity: (a: number, b: number) => number): number {
  const region = regions[index]!
  let best = -1
  let bestScore = -1
  for (const [neighbour, length] of region.borders ?? []) {
    const candidate = regions[neighbour]!
    const score = length * affinity(region.label, candidate.label)
    const isBetter = score > bestScore
      || (score === bestScore && (candidate.area > regions[best]!.area
        || (candidate.area === regions[best]!.area && neighbour < best)))
    if (isBetter) {
      best = neighbour
      bestScore = score
    }
  }
  return best
}

/**
 * Regions ordered by area, smallest first. A region is queued again whenever it grows, so an entry
 * whose area no longer matches is out of date and skipped when it comes up.
 */
class SmallestRegionQueue {
  private readonly entries: Array<{ area: number; index: number }> = []

  push(area: number, index: number): void {
    const entries = this.entries
    entries.push({ area, index })
    let child = entries.length - 1
    while (child > 0) {
      const parent = (child - 1) >> 1
      if (!this.isBefore(child, parent)) break
      this.swap(child, parent)
      child = parent
    }
  }

  pop(): { area: number; index: number } | undefined {
    const entries = this.entries
    const first = entries[0]
    const last = entries.pop()
    if (entries.length === 0 || !last) return first
    entries[0] = last
    let parent = 0
    for (;;) {
      const left = parent * 2 + 1
      const right = left + 1
      let smallest = parent
      if (left < entries.length && this.isBefore(left, smallest)) smallest = left
      if (right < entries.length && this.isBefore(right, smallest)) smallest = right
      if (smallest === parent) return first
      this.swap(parent, smallest)
      parent = smallest
    }
  }

  private isBefore(a: number, b: number): boolean {
    const first = this.entries[a]!
    const second = this.entries[b]!
    return first.area < second.area || (first.area === second.area && first.index < second.index)
  }

  private swap(a: number, b: number): void {
    const held = this.entries[a]!
    this.entries[a] = this.entries[b]!
    this.entries[b] = held
  }
}

/** What the merge needs of a mesh; typed arrays are welcome, which is how a worker receives one. */
export interface RegionMesh {
  positions: ArrayLike<number>
  indices: ArrayLike<number>
}

/**
 * Every merge the control can ever ask for, worked out once.
 *
 * The islands are always merged in the same order, smallest first, whatever share is chosen; the
 * share only decides how far down that list to go. So the list is built once, up to the largest
 * share the control offers, and moving the slider then only picks how much of it applies, which
 * is immediate. BambuStudio does the same (`build_gap_merge_events`).
 *
 * All typed arrays, so a plan made in a worker reaches the page without being copied piece by piece.
 */
export interface ColorRegionMergePlan {
  /** The island each face starts in, or -1 for a face without a colour. */
  regionOfFace: Int32Array
  /** The palette index each island starts with. */
  regionLabel: Int32Array
  /** One entry per merge, in order: the island that goes, and the one it joins. */
  mergedRegion: Int32Array
  targetRegion: Int32Array
  /** The area of the island that set each merge off; these never decrease. */
  mergeArea: Float64Array
  /** The surface the shares are taken of. */
  totalArea: number
}

/**
 * Plan every merge of small colour islands, or null for a model with colours per corner (which has
 * no islands to speak of).
 */
export function planColorRegionMerges(mesh: RegionMesh, quantized: QuantizedSourceColors): ColorRegionMergePlan | null {
  if (quantized.labels.length !== mesh.indices.length) throw new Error('Source colour labels do not match the mesh')
  const faceLabels = labelsPerWholeFace(quantized.labels)
  if (!faceLabels) return null

  const adjacency = measureFaces(mesh)
  const { regions, regionOfFace } = buildRegions(faceLabels, adjacency)
  const regionLabel = Int32Array.from(regions, (region) => region.label)
  let totalArea = 0
  for (const area of adjacency.areas) totalArea += area
  const limit = MAX_COLOR_REGION_MERGE_PERCENT / 100 * totalArea

  const labs = quantized.clusters.map((cluster) => rgbToLab(cluster.color[0] * 255, cluster.color[1] * 255, cluster.color[2] * 255))
  const affinity = (a: number, b: number) => 1 / (1 + (deltaE2000(labs[a]!, labs[b]!) / COLOR_AFFINITY_SIGMA) ** 2)

  const merged: number[] = []
  const targets: number[] = []
  const areas: number[] = []
  const fold = (from: number, into: number, area: number) => {
    foldRegion(regions, from, into)
    merged.push(from)
    targets.push(into)
    areas.push(area)
  }

  const queue = new SmallestRegionQueue()
  regions.forEach((region, index) => { if (region.borders && region.borders.size > 0) queue.push(region.area, index) })
  for (let entry = queue.pop(); entry && entry.area < limit; entry = queue.pop()) {
    const region = regions[entry.index]!
    const isCurrent = region.isLive && region.area === entry.area && region.borders !== null && region.borders.size > 0
    if (!isCurrent) continue

    const target = mergeTarget(regions, entry.index, affinity)
    const formerNeighbours = [...region.borders!.keys()]
    fold(entry.index, target, entry.area)
    // Two islands the removed one kept apart may now touch in the same colour: they are one island.
    for (const neighbour of formerNeighbours) {
      const other = regions[neighbour]!
      if (neighbour !== target && other.isLive && other.label === regions[target]!.label) fold(neighbour, target, entry.area)
    }
    if (regions[target]!.borders!.size > 0) queue.push(regions[target]!.area, target)
  }

  return {
    regionOfFace,
    regionLabel,
    mergedRegion: Int32Array.from(merged),
    targetRegion: Int32Array.from(targets),
    mergeArea: Float64Array.from(areas),
    totalArea
  }
}

/**
 * The palette after merging every island smaller than a share of the surface, from a plan.
 *
 * Cheap enough to run on every slider movement: one pass over the merges that apply and one over
 * the faces. Colours that no longer cover a face leave the palette. At 0 percent, or without a
 * plan, the palette is returned as it is.
 *
 * @param percent Share of the whole surface, 0 to {@link MAX_COLOR_REGION_MERGE_PERCENT}.
 */
export function applyColorRegionMerges(
  plan: ColorRegionMergePlan | null,
  quantized: QuantizedSourceColors,
  percent: number
): QuantizedSourceColors {
  if (!(percent >= 0 && percent <= MAX_COLOR_REGION_MERGE_PERCENT)) {
    throw new Error(`Colour region merging must be between 0 and ${MAX_COLOR_REGION_MERGE_PERCENT} percent`)
  }
  if (!plan || percent === 0) return quantized

  // The merges whose island was smaller than the share: a leading stretch, as their areas never decrease.
  const threshold = percent / 100 * plan.totalArea
  let count = 0
  while (count < plan.mergeArea.length && plan.mergeArea[count]! < threshold) count += 1

  // Walked backwards, each island's final colour is known before the islands that joined it ask.
  const label = plan.regionLabel.slice()
  for (let merge = count - 1; merge >= 0; merge -= 1) label[plan.mergedRegion[merge]!] = label[plan.targetRegion[merge]!]!

  const faceLabels = new Array<number>(plan.regionOfFace.length)
  for (let face = 0; face < faceLabels.length; face += 1) {
    const region = plan.regionOfFace[face]!
    faceLabels[face] = region < 0 ? -1 : label[region]!
  }
  return relabelFaces(quantized, faceLabels)
}

/**
 * Merge every colour island smaller than a share of the model's surface into a neighbour.
 *
 * One call for a caller that asks once. A control that asks again and again keeps the plan
 * ({@link planColorRegionMerges}) and applies it ({@link applyColorRegionMerges}) instead.
 *
 * Works on whole-face colours only; a model with colours per corner is returned as it is, as is
 * anything at 0 percent.
 */
export function mergeSmallColorRegions(
  mesh: RegionMesh,
  quantized: QuantizedSourceColors,
  percent: number
): QuantizedSourceColors {
  if (!(percent >= 0 && percent <= MAX_COLOR_REGION_MERGE_PERCENT)) {
    throw new Error(`Colour region merging must be between 0 and ${MAX_COLOR_REGION_MERGE_PERCENT} percent`)
  }
  if (quantized.labels.length !== mesh.indices.length) throw new Error('Source colour labels do not match the mesh')
  if (percent === 0) return quantized
  return applyColorRegionMerges(planColorRegionMerges(mesh, quantized), quantized, percent)
}

/** A palette for new face labels: counts follow the faces and unused colours are dropped. */
function relabelFaces(quantized: QuantizedSourceColors, faceLabels: readonly number[]): QuantizedSourceColors {
  const counts = new Array<number>(quantized.clusters.length).fill(0)
  for (const label of faceLabels) if (label >= 0) counts[label]! += 3
  const used = counts.flatMap((count, index) => count > 0 ? [index] : [])
  const remap = new Int32Array(quantized.clusters.length).fill(-1)
  used.forEach((cluster, index) => { remap[cluster] = index })

  // Filled in place: this runs on the page for every slider release, over every face of the model.
  const labels = new Array<number>(faceLabels.length * 3)
  for (let face = 0; face < faceLabels.length; face += 1) {
    const label = faceLabels[face]!
    const next = label < 0 ? -1 : remap[label]!
    labels[face * 3] = next
    labels[face * 3 + 1] = next
    labels[face * 3 + 2] = next
  }
  return { clusters: used.map((index) => ({ ...quantized.clusters[index]!, count: counts[index]! })), labels }
}

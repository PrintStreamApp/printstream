/**
 * Where the editor puts the prime tower by itself: beside the models when it first appears and after
 * Auto-arrange, and back in reach when its size changes or the plate moves to another printer. Ported
 * from BambuStudio's `WipeTowerPlacement.cpp`.
 *
 * Pure geometry in plate-local millimetres. A tower the user dragged is never moved by anything here
 * except those actions; `primeTowerReach.ts` owns what a drag may do.
 */
import { convexHull, type HullPoint } from './convexHull2d'

/** A tower's lower-left corner. */
export interface TowerCorner { x: number; y: number }
export interface TowerSize {
  width: number
  depth: number
  /** The width of its brim. Absent means the engine's default of 3 mm. */
  brim?: number
}
interface Rect { minX: number; maxX: number; minY: number; maxY: number }
export interface TowerBed extends Rect {
  excludeAreas: ReadonlyArray<{ polygon: ReadonlyArray<{ x: number; y: number }> }>
}

/** How far from the edge of the bed an automatic position stays (`WIPE_TOWER_MARGIN`). */
const EDGE_MARGIN = 15
const DEFAULT_BRIM = 3
/** `WIPE_TOWER_ARRANGE_GAP`. */
const ZONE_GAP = 1
/**
 * Between the models and the tower, beyond its brim: `WIPE_TOWER_OPTIMAL_POS_EXTRA_CLEARANCE`, the gap
 * above, and the same gap again because BambuStudio first grows every model by it.
 */
const MODEL_GAP = 10 + 2 * ZONE_GAP

/**
 * The corner each printer prefers for the tower, as a fraction of its bed: `default_wipe_tower_pos`
 * in its profile. Everything not listed uses the common one.
 */
const COMMON_CORNER: TowerCorner = { x: 0.644, y: 0.977 }
const CORNER_BY_MODEL: Readonly<Record<string, TowerCorner>> = {
  A1: { x: 0, y: 1 },
  A1mini: { x: 0, y: 1 },
  A2L: { x: 0, y: 1 },
  H3C: { x: 1, y: 0 },
  P3C: { x: 1, y: 0 }
}

/** Room for the tower's brim, which BambuStudio counts twice (`wipe_tower_brim_footprint_expand`). */
function brimRoom(size: TowerSize): number {
  return 2 * (size.brim ?? DEFAULT_BRIM)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/**
 * The bed without the strips blocked along a whole side. Those are what only one of two nozzles
 * reaches, and both purge into the tower, so BambuStudio measures its margin from the shared area.
 */
function sharedArea(bed: TowerBed): Rect {
  const area: Rect = { minX: bed.minX, maxX: bed.maxX, minY: bed.minY, maxY: bed.maxY }
  const slack = 0.5
  for (const { polygon } of bed.excludeAreas) {
    if (polygon.length === 0) continue
    const xs = polygon.map((point) => point.x)
    const ys = polygon.map((point) => point.y)
    const isFullDepth = Math.min(...ys) <= bed.minY + slack && Math.max(...ys) >= bed.maxY - slack
    if (!isFullDepth) continue
    if (Math.min(...xs) <= bed.minX + slack) area.minX = Math.max(area.minX, Math.max(...xs))
    else if (Math.max(...xs) >= bed.maxX - slack) area.maxX = Math.min(area.maxX, Math.min(...xs))
  }
  return area.minX < area.maxX ? area : bed
}

/** The corners a tower of this size may sit at. One too big for the bed is held at the low edge. */
function reachableCorners(wholeBed: TowerBed, size: TowerSize): Rect {
  const bed = sharedArea(wholeBed)
  const minX = bed.minX + EDGE_MARGIN
  const minY = bed.minY + EDGE_MARGIN
  return {
    minX,
    minY,
    maxX: Math.max(minX, bed.maxX - EDGE_MARGIN - size.width),
    maxY: Math.max(minY, bed.maxY - EDGE_MARGIN - size.depth)
  }
}

/** The corners that would put the tower or its brim on a blocked area: one rectangle per area. */
function blockedCorners(bed: TowerBed, size: TowerSize): Rect[] {
  const room = brimRoom(size) + ZONE_GAP
  return bed.excludeAreas.filter((area) => area.polygon.length > 0).map((area) => {
    const xs = area.polygon.map((point) => point.x)
    const ys = area.polygon.map((point) => point.y)
    return {
      minX: Math.min(...xs) - room - size.width,
      maxX: Math.max(...xs) + room,
      minY: Math.min(...ys) - room - size.depth,
      maxY: Math.max(...ys) + room
    }
  })
}

/** Strictly inside, so a tower resting against a blocked area counts as clear of it. */
function contains(rect: Rect, corner: TowerCorner): boolean {
  const slack = 1e-3
  return corner.x > rect.minX + slack && corner.x < rect.maxX - slack
    && corner.y > rect.minY + slack && corner.y < rect.maxY - slack
}

/**
 * The nearest usable spot for a tower: on the bed, and off every blocked area when one straight push
 * can manage it. Where none can, the tower stays on the bed and the placement warnings speak up.
 */
export function keepTowerOnBed(corner: TowerCorner, size: TowerSize, bed: TowerBed): TowerCorner {
  const reach = reachableCorners(bed, size)
  const start = { x: clamp(corner.x, reach.minX, reach.maxX), y: clamp(corner.y, reach.minY, reach.maxY) }
  const blocked = blockedCorners(bed, size)

  const pushes = blocked.filter((area) => contains(area, start)).flatMap((area) => [
    { x: area.maxX, y: start.y },
    { x: area.minX, y: start.y },
    { x: start.x, y: area.maxY },
    { x: start.x, y: area.minY }
  ])
  const distance = (spot: TowerCorner) => Math.abs(spot.x - start.x) + Math.abs(spot.y - start.y)
  return pushes
    .filter((spot) => spot.x >= reach.minX && spot.x <= reach.maxX && spot.y >= reach.minY && spot.y <= reach.maxY)
    .filter((spot) => !blocked.some((area) => contains(area, spot)))
    .sort((a, b) => distance(a) - distance(b))[0] ?? start
}

/**
 * The spot just clear of the models, on the side of them the printer prefers for its tower. Closer
 * means less travel than the far corner of the bed.
 *
 * @param models points outlining everything on the plate
 * @returns null when that spot is off the bed or blocked, and the tower should stay where it is
 */
export function towerBesideModels(
  models: readonly HullPoint[],
  size: TowerSize,
  bed: TowerBed,
  printerModel: string | null
): TowerCorner | null {
  const hull = convexHull([...models])
  if (hull.length < 3 || size.width <= 0 || size.depth <= 0) return null

  const reach = reachableCorners(bed, size)
  const fraction = CORNER_BY_MODEL[printerModel ?? ''] ?? COMMON_CORNER
  // Only the direction counts, so this corner may well be off the bed.
  const preferred = {
    x: bed.minX + fraction.x * (bed.maxX - bed.minX),
    y: bed.minY + fraction.y * (bed.maxY - bed.minY)
  }
  const dx = preferred.x + size.width / 2 - (bed.minX + bed.maxX) / 2
  const dy = preferred.y + size.depth / 2 - (bed.minY + bed.maxY) / 2
  const length = Math.hypot(dx, dy)
  if (length < 1e-6) return null
  const direction = { x: dx / length, y: dy / length }

  // The tower's centre is clear of the models exactly when it is outside their outline grown by half
  // a tower, so leaving that grown outline along the direction gives the closest spot.
  const clearance = brimRoom(size) + MODEL_GAP
  const halfWidth = size.width / 2 + clearance
  const halfDepth = size.depth / 2 + clearance
  const grown = convexHull(hull.flatMap((point) => [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy) => ({ x: point.x + sx * halfWidth, y: point.y + sy * halfDepth })))))
  const from = centroid(hull)
  const exit = exitDistance(grown, from, direction)
  if (exit === null) return null

  const corner = { x: from.x + exit * direction.x - size.width / 2, y: from.y + exit * direction.y - size.depth / 2 }
  const isReachable = corner.x >= reach.minX && corner.x <= reach.maxX && corner.y >= reach.minY && corner.y <= reach.maxY
  return isReachable && !blockedCorners(bed, size).some((area) => contains(area, corner)) ? corner : null
}

/** What was known about a plate's tower the last time its place was considered. */
export interface TowerRecord {
  /** Whether it ever had a place of its own, given by its file, the user or this module. */
  isPlaced: boolean
  isShown: boolean
  materialCount: number
  size: TowerSize
  /** Whether `size` is for the height of the plate's own models rather than an assumed one. */
  isMeasured: boolean
}

interface TowerSituation {
  previous: TowerRecord | undefined
  /** Whether the plate has a tower now: enough materials, and a model to print. */
  isShown: boolean
  materialCount: number
  corner: TowerCorner
  size: TowerSize
  /** Whether `size` is for the height of the plate's own models rather than an assumed one. */
  isMeasured: boolean
  /** Points outlining the plate's models, or null for a plate that is not in view to be measured. */
  models: readonly HullPoint[] | null
  bed: TowerBed
  printerModel: string | null
}

/**
 * Decide whether a tower has to move, and what to remember for next time.
 *
 * One that is there from the start keeps the place its project gave it. One that first appears goes
 * beside the models, or stays near its stated corner when that has no room or they cannot be measured.
 * After that only a change of size, or coming back after being hidden, can move it, and only as far
 * as the bed requires.
 *
 * @returns `corner` is null when the tower stays where it is
 */
export function nextTowerPlacement(situation: TowerSituation): { record: TowerRecord; corner: TowerCorner | null } {
  const { previous, isShown, materialCount, size, isMeasured, models, bed, printerModel } = situation
  const isPlaced = isShown || (previous?.isPlaced ?? false)
  const record: TowerRecord = { isPlaced, isShown, materialCount, size, isMeasured }
  if (!isShown || !previous) return { record, corner: null }

  const isFirst = !previous.isPlaced
  // An estimate and a measurement differ without anything having changed, so only like is compared.
  const isResized = previous.isMeasured === isMeasured
    && Math.hypot(size.width - previous.size.width, size.depth - previous.size.depth) > 1e-3
  if (!isFirst && previous.isShown && previous.materialCount === materialCount && !isResized) {
    return { record, corner: null }
  }

  const beside = isFirst && models ? towerBesideModels(models, size, bed, printerModel) : null
  const corner = beside ?? keepTowerOnBed(situation.corner, size, bed)
  const isUnmoved = corner.x === situation.corner.x && corner.y === situation.corner.y
  return { record, corner: isUnmoved ? null : corner }
}

/** The centre of a polygon's area. Any point inside would do, and this one ignores how corners cluster. */
function centroid(polygon: readonly HullPoint[]): HullPoint {
  let doubledArea = 0
  let x = 0
  let y = 0
  polygon.forEach((point, index) => {
    const next = polygon[(index + 1) % polygon.length]!
    const cross = point.x * next.y - next.x * point.y
    doubledArea += cross
    x += (point.x + next.x) * cross
    y += (point.y + next.y) * cross
  })
  return { x: x / (3 * doubledArea), y: y / (3 * doubledArea) }
}

/** How far a ray starting inside a convex polygon travels before it leaves. */
function exitDistance(polygon: readonly HullPoint[], from: HullPoint, direction: HullPoint): number | null {
  let nearest = Infinity
  polygon.forEach((a, index) => {
    const b = polygon[(index + 1) % polygon.length]!
    const edge = { x: b.x - a.x, y: b.y - a.y }
    const across = direction.x * edge.y - direction.y * edge.x
    if (Math.abs(across) < 1e-9) return
    const along = ((a.x - from.x) * edge.y - (a.y - from.y) * edge.x) / across
    if (along > 0) nearest = Math.min(nearest, along)
  })
  return Number.isFinite(nearest) ? nearest : null
}

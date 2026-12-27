/**
 * Plate packing: greedy centre-out placement of object footprints on the plate grid.
 *
 * Pure module (no Three.js) so the packing is unit-testable. Footprints arrive as
 * rasterized grid-cell keys (the same 2mm grid and key packing the editor's
 * placement-warning rasterizer uses: see `footprintCellKey`); results are XY
 * translations in mm. Two callers, one occupancy model:
 * - {@link arrangePlateItems} (Auto-arrange) moves every item. Largest first, each to the free
 *   spot closest to the plate centre.
 * - {@link planFillBedCopies} (Fill bed with copies) moves nothing and instead places as many
 *   congruent copies of ONE footprint as still fit around what is already there.
 *
 * Both keep a configurable clearance ring between items (but not against the plate edge),
 * mirroring Bambu Studio's defaults.
 */

/** Collision/packing grid resolution (mm). Matches the editor's warning rasterizer. */
export const FOOTPRINT_CELL_MM = 2

/** Pack grid cell coords into one integer key (supports +/- ~16k cells). */
export function footprintCellKey(cx: number, cy: number): number {
  return (cx + 16384) * 32768 + (cy + 16384)
}

/** Inverse of {@link footprintCellKey}. */
export function decodeFootprintCellKey(key: number): [number, number] {
  return [Math.floor(key / 32768) - 16384, (key % 32768) - 16384]
}

/**
 * Translate a footprint cell set by a whole number of grid cells. A pure move keeps an object's
 * footprint SHAPE, so the placement-warning recompute can shift the cached cells (O(cells)) instead
 * of re-rasterizing every triangle (O(triangles)): the difference between a smooth and a frozen
 * drop for a high-poly / many-part object. The shift rounds to the 2mm grid, which is the
 * collision resolution anyway, so no accuracy is lost.
 */
export function shiftFootprintCells(cells: Set<number>, dCellX: number, dCellY: number): Set<number> {
  if (dCellX === 0 && dCellY === 0) return cells
  const shifted = new Set<number>()
  for (const key of cells) {
    const [cx, cy] = decodeFootprintCellKey(key)
    shifted.add(footprintCellKey(cx + dCellX, cy + dCellY))
  }
  return shifted
}

export interface ArrangeItemInput {
  key: string
  /** Footprint cell keys at the item's CURRENT position. */
  cells: ReadonlyArray<number>
  /** The footprints to try when it does not fit as it stands. Only measured when needed. */
  turned?: () => readonly TurnedFootprint[]
}

export interface ArrangeOptions {
  /** Plate rectangle in mm (bed-local coords, same space the cells were built in). */
  bed: { minX: number; maxX: number; minY: number; maxY: number }
  /** Cell keys that must stay empty (exclude zones, prime tower). */
  blockedCells?: ReadonlySet<number>
  /** Minimum clearance kept between items (mm). Bambu's default object gap. */
  spacingMm?: number
}

/** A footprint the item would have after turning it on the bed. */
export interface TurnedFootprint {
  /** Counter-clockwise, in radians. */
  angle: number
  cells: readonly number[]
}

export interface ArrangeMove {
  dx: number
  dy: number
  /** Set when the item only fits turned: the turn to make before moving it, and what it then covers. */
  angle?: number
  cells?: readonly number[]
}

export interface ArrangeResult {
  /** XY translation (mm) per item key. Items that could not fit are absent. */
  moves: Map<string, ArrangeMove>
  /** Keys that did not fit anywhere on the plate (left where they were). */
  unplaced: string[]
}

/** A footprint's grid-cell bounding box, used to anchor it by its centre. */
function cellBounds(cells: ReadonlyArray<[number, number]>): { minCX: number; maxCX: number; minCY: number; maxCY: number } {
  let minCX = Infinity, maxCX = -Infinity, minCY = Infinity, maxCY = -Infinity
  for (const [cx, cy] of cells) {
    minCX = Math.min(minCX, cx); maxCX = Math.max(maxCX, cx)
    minCY = Math.min(minCY, cy); maxCY = Math.max(maxCY, cy)
  }
  return { minCX, maxCX, minCY, maxCY }
}

/**
 * The plate's occupancy raster, shared by both packers so they cannot disagree about what
 * "occupied" means. Cells hold stamp COUNTS rather than flags, so overlapping clearance rings
 * are removed independently and a footprint can be lifted off without erasing a neighbour's ring.
 * Out-of-grid is implicitly blocked.
 */
function createOccupancyGrid(options: ArrangeOptions) {
  const minCX = Math.floor(options.bed.minX / FOOTPRINT_CELL_MM)
  const maxCX = Math.ceil(options.bed.maxX / FOOTPRINT_CELL_MM) - 1
  const minCY = Math.floor(options.bed.minY / FOOTPRINT_CELL_MM)
  const maxCY = Math.ceil(options.bed.maxY / FOOTPRINT_CELL_MM) - 1
  const width = maxCX - minCX + 1
  const height = maxCY - minCY + 1
  if (width <= 0 || height <= 0) return null

  const occupied = new Uint16Array(width * height)
  const gridIndex = (cx: number, cy: number): number => (cy - minCY) * width + (cx - minCX)
  const inGrid = (cx: number, cy: number): boolean => cx >= minCX && cx <= maxCX && cy >= minCY && cy <= maxCY
  for (const key of options.blockedCells ?? []) {
    const [cx, cy] = decodeFootprintCellKey(key)
    if (inGrid(cx, cy)) {
      const index = gridIndex(cx, cy)
      occupied[index] = (occupied[index] ?? 0) + 1
    }
  }

  const spacingCells = Math.max(1, Math.ceil((options.spacingMm ?? 5) / FOOTPRINT_CELL_MM))

  // How many free cells lie left of and below each grid corner (a summed-area table), rebuilt
  // after the occupancy changes. It answers "how many free cells does this rectangle hold" in four
  // reads, which lets the spot search skip an anchor whose bounding box cannot hold the footprint
  // without testing its cells: on a nearly full plate that is almost every anchor.
  const freeBefore = new Int32Array((width + 1) * (height + 1))
  let freeCountsAreStale = true
  const refreshFreeCounts = (): void => {
    for (let row = 0; row < height; row += 1) {
      let freeInRow = 0
      for (let column = 0; column < width; column += 1) {
        if (!occupied[row * width + column]) freeInRow += 1
        freeBefore[(row + 1) * (width + 1) + column + 1] = (freeBefore[row * (width + 1) + column + 1] ?? 0) + freeInRow
      }
    }
    freeCountsAreStale = false
  }

  /** How many free cells the rectangle of cells holds, corners included. Off the grid counts as taken. */
  const freeCellsIn = (fromCX: number, fromCY: number, toCX: number, toCY: number): number => {
    if (freeCountsAreStale) refreshFreeCounts()
    const left = Math.max(fromCX, minCX) - minCX
    const right = Math.min(toCX, maxCX) - minCX + 1
    const bottom = Math.max(fromCY, minCY) - minCY
    const top = Math.min(toCY, maxCY) - minCY + 1
    if (right <= left || top <= bottom) return 0
    const stride = width + 1
    return (freeBefore[top * stride + right] ?? 0) - (freeBefore[top * stride + left] ?? 0)
      - (freeBefore[bottom * stride + right] ?? 0) + (freeBefore[bottom * stride + left] ?? 0)
  }

  /**
   * The most free cells any rectangle of this size holds, wherever on the plate it lies. Null for
   * a rectangle larger than the plate, which lies nowhere on it.
   */
  const mostFreeCellsInAny = (columns: number, rows: number): number | null => {
    if (columns > width || rows > height) return null
    if (freeCountsAreStale) refreshFreeCounts()
    const stride = width + 1
    let most = 0
    for (let bottom = 0; bottom + rows <= height; bottom += 1) {
      const top = bottom + rows
      for (let left = 0; left + columns <= width; left += 1) {
        const right = left + columns
        const free = (freeBefore[top * stride + right] ?? 0) - (freeBefore[top * stride + left] ?? 0)
          - (freeBefore[bottom * stride + right] ?? 0) + (freeBefore[bottom * stride + left] ?? 0)
        if (free > most) most = free
      }
    }
    return most
  }

  /**
   * Stamp (+1) or unstamp (-1) a footprint dilated by the clearance ring. Only the outline is widened:
   * an inner cell's ring lies inside the footprint and its neighbours' rings, and by-object plates
   * need rings of nearly 100 mm.
   */
  const stamp = (cells: ReadonlyArray<[number, number]>, dx: number, dy: number, delta: 1 | -1): void => {
    freeCountsAreStale = true
    const own = new Set(cells.map(([cx, cy]) => footprintCellKey(cx, cy)))
    const isInner = (cx: number, cy: number): boolean =>
      own.has(footprintCellKey(cx - 1, cy)) && own.has(footprintCellKey(cx + 1, cy))
      && own.has(footprintCellKey(cx, cy - 1)) && own.has(footprintCellKey(cx, cy + 1))
    for (const [cx, cy] of cells) {
      if (isInner(cx, cy)) {
        if (inGrid(cx + dx, cy + dy)) {
          const index = gridIndex(cx + dx, cy + dy)
          occupied[index] = (occupied[index] ?? 0) + delta
        }
        continue
      }
      for (let ox = -spacingCells; ox <= spacingCells; ox += 1) {
        for (let oy = -spacingCells; oy <= spacingCells; oy += 1) {
          const nx = cx + dx + ox
          const ny = cy + dy + oy
          if (inGrid(nx, ny)) {
            const index = gridIndex(nx, ny)
            occupied[index] = (occupied[index] ?? 0) + delta
          }
        }
      }
    }
  }

  /** Does the footprint, shifted by (dx, dy) cells, land entirely on free in-grid cells? */
  const fits = (cells: ReadonlyArray<[number, number]>, dx: number, dy: number): boolean => {
    for (const [cx, cy] of cells) {
      const nx = cx + dx
      const ny = cy + dy
      if (!inGrid(nx, ny) || occupied[gridIndex(nx, ny)]) return false
    }
    return true
  }

  /**
   * Every in-grid cell as a candidate anchor for a footprint's bounding-box CENTRE, nearest the
   * plate centre first: Bambu packs centre-out so plates fill from the middle.
   */
  const candidatesFromCentre = (): Array<[number, number]> => {
    const centerCX = (minCX + maxCX) / 2
    const centerCY = (minCY + maxCY) / 2
    const candidates: Array<[number, number]> = []
    for (let cy = minCY; cy <= maxCY; cy += 1) {
      for (let cx = minCX; cx <= maxCX; cx += 1) candidates.push([cx, cy])
    }
    candidates.sort((a, b) => {
      const da = (a[0] - centerCX) ** 2 + (a[1] - centerCY) ** 2
      const db = (b[0] - centerCX) ** 2 + (b[1] - centerCY) ** 2
      return da - db
    })
    return candidates
  }

  return { minCX, maxCX, minCY, maxCY, stamp, fits, freeCellsIn, mostFreeCellsInAny, candidatesFromCentre }
}

type OccupancyGrid = NonNullable<ReturnType<typeof createOccupancyGrid>>
type Footprint = { cells: ReadonlyArray<[number, number]> } & ReturnType<typeof cellBounds>

/**
 * A footprint size that found no spot, with the most free cells any rectangle of that size held.
 *
 * While a plate only fills up, that number can only fall, and a smaller rectangle never holds more
 * than a larger one around it. So a later footprint no larger in either direction that needs more
 * cells cannot fit either, and is refused without a search. A caller that frees room (lifts a
 * footprint) must forget its misses.
 */
interface SpotMiss {
  columns: number
  rows: number
  mostFree: number
}

/**
 * The shift, in cells, to the free spot nearest the plate's centre, or null when there is none.
 *
 * @param misses earlier failures on this plate to learn from and add to; see {@link SpotMiss}
 */
function findSpot(
  grid: OccupancyGrid,
  candidates: ReadonlyArray<[number, number]>,
  footprint: Footprint,
  misses?: SpotMiss[]
): { dx: number; dy: number } | null {
  const centerCX = (footprint.minCX + footprint.maxCX) / 2
  const centerCY = (footprint.minCY + footprint.maxCY) / 2
  const halfW = Math.ceil((footprint.maxCX - footprint.minCX) / 2)
  const halfH = Math.ceil((footprint.maxCY - footprint.minCY) / 2)
  const needed = footprint.cells.length
  // Not enough free room on the whole plate: no anchor can work.
  if (grid.freeCellsIn(grid.minCX, grid.minCY, grid.maxCX, grid.maxCY) < needed) return null
  const columns = footprint.maxCX - footprint.minCX + 1
  const rows = footprint.maxCY - footprint.minCY + 1
  if (misses?.some((miss) => columns <= miss.columns && rows <= miss.rows && needed > miss.mostFree)) return null
  for (const [tx, ty] of candidates) {
    // Quick reject: the bounding box must fit inside the plate at this anchor.
    if (tx - halfW < grid.minCX || tx + halfW > grid.maxCX || ty - halfH < grid.minCY || ty + halfH > grid.maxCY) continue
    const dx = Math.round(tx - centerCX)
    const dy = Math.round(ty - centerCY)
    // Quick reject: the bounding box here holds fewer free cells than the footprint has.
    if (grid.freeCellsIn(footprint.minCX + dx, footprint.minCY + dy, footprint.maxCX + dx, footprint.maxCY + dy) < needed) continue
    if (grid.fits(footprint.cells, dx, dy)) return { dx, dy }
  }
  if (misses) {
    const mostFree = grid.mostFreeCellsInAny(columns, rows)
    if (mostFree !== null) misses.push({ columns, rows, mostFree })
  }
  return null
}

/** Place the first turned footprint that fits, marking its room as taken. */
function placeTurned(
  grid: OccupancyGrid,
  candidates: ReadonlyArray<[number, number]>,
  options: readonly TurnedFootprint[],
  misses?: SpotMiss[]
): ArrangeMove | null {
  for (const option of options) {
    const cells = option.cells.map(decodeFootprintCellKey)
    const spot = cells.length > 0 ? findSpot(grid, candidates, { cells, ...cellBounds(cells) }, misses) : null
    if (!spot) continue
    grid.stamp(cells, spot.dx, spot.dy, 1)
    return { dx: spot.dx * FOOTPRINT_CELL_MM, dy: spot.dy * FOOTPRINT_CELL_MM, angle: option.angle, cells: option.cells }
  }
  return null
}

/**
 * Pack the items onto the plate. Returns mm translations relative to each item's
 * current position; callers apply them and re-rest objects on the bed unchanged.
 *
 * Every item's CURRENT footprint stays stamped in the occupancy grid until that
 * item is actually moved (and is re-stamped if it cannot fit), so placements
 * never land on top of an item that ends up staying put, a partial arrange
 * leaves no overlaps, only unplaced items.
 */
export function arrangePlateItems(items: ReadonlyArray<ArrangeItemInput>, options: ArrangeOptions): ArrangeResult {
  const grid = createOccupancyGrid(options)
  if (!grid) return { moves: new Map(), unplaced: items.map((item) => item.key) }

  // Items normalized to their bounding-box min corner, biggest first.
  const prepared = items
    .map((item) => {
      const cells = item.cells.map(decodeFootprintCellKey)
      return { key: item.key, turned: item.turned, cells, ...cellBounds(cells) }
    })
    .filter((item) => item.cells.length > 0)
    .sort((a, b) => b.cells.length - a.cells.length)

  // Stamp every item where it currently stands: items are only unstamped when
  // it is their turn to move, so nothing is placed over an item that may stay.
  for (const item of prepared) grid.stamp(item.cells, 0, 0, 1)

  const candidates = grid.candidatesFromCentre()
  const moves = new Map<string, ArrangeMove>()
  const unplaced: string[] = []

  for (const item of prepared) {
    // Lift the item off the grid while we look for its spot (it vacates its
    // current position, so that space is fair game for itself and later items).
    grid.stamp(item.cells, 0, 0, -1)
    const spot = findSpot(grid, candidates, item)
    if (spot) {
      // Stamp the placed footprint dilated by the clearance ring so the NEXT item
      // keeps its distance; the plate edge gets no ring (objects may touch the rim).
      grid.stamp(item.cells, spot.dx, spot.dy, 1)
      moves.set(item.key, { dx: spot.dx * FOOTPRINT_CELL_MM, dy: spot.dy * FOOTPRINT_CELL_MM })
      continue
    }
    const turned = placeTurned(grid, candidates, item.turned?.() ?? [])
    if (turned) {
      moves.set(item.key, turned)
    } else {
      // It stays where it is: put its footprint back so later items avoid it.
      grid.stamp(item.cells, 0, 0, 1)
      unplaced.push(item.key)
    }
  }

  return { moves, unplaced }
}

/**
 * One plate packed a model at a time, for a caller that decides which models are offered to it and
 * in what order (`lib/arrangeAllPlates.ts`). The same raster, spot search and turning as
 * {@link arrangePlateItems}, so a plate packed through these steps comes out the same.
 */
export interface PlatePacker {
  /** Mark a footprint as standing where it is, so nothing is placed over it. */
  stand: (cells: ReadonlyArray<number>) => void
  /** Take a standing footprint off the plate while a new spot is looked for. */
  lift: (cells: ReadonlyArray<number>) => void
  /**
   * Put a footprint at the free spot nearest the plate's centre and mark its room as taken. Tried
   * as it stands first, then turned. Null when it fits nowhere; nothing is marked then.
   */
  place: (cells: ReadonlyArray<number>, turned?: () => readonly TurnedFootprint[]) => ArrangeMove | null
}

/** Open a plate for step-by-step packing, or null when the plate has no usable area. */
export function createPlatePacker(options: ArrangeOptions): PlatePacker | null {
  const grid = createOccupancyGrid(options)
  if (!grid) return null
  const candidates = grid.candidatesFromCentre()
  // A caller offers a plate many models that do not fit; see `SpotMiss` for what is learned from each.
  let misses: SpotMiss[] = []

  return {
    stand: (cells) => grid.stamp(cells.map(decodeFootprintCellKey), 0, 0, 1),
    lift: (cells) => {
      grid.stamp(cells.map(decodeFootprintCellKey), 0, 0, -1)
      misses = []
    },
    place: (cells, turned) => {
      const decoded = cells.map(decodeFootprintCellKey)
      const spot = findSpot(grid, candidates, { cells: decoded, ...cellBounds(decoded) }, misses)
      if (!spot) return placeTurned(grid, candidates, turned?.() ?? [], misses)
      grid.stamp(decoded, spot.dx, spot.dy, 1)
      return { dx: spot.dx * FOOTPRINT_CELL_MM, dy: spot.dy * FOOTPRINT_CELL_MM }
    }
  }
}

/** Runaway guard for {@link planFillBedCopies}; the plate normally runs out long before this. */
export const MAX_FILL_BED_COPIES = 1000

export interface FillBedOptions extends ArrangeOptions {
  /**
   * The footprint to replicate, at the template instance's CURRENT position. Offsets come back
   * relative to that position, so the caller never has to know where the grid's origin is.
   */
  templateFootprint: ReadonlyArray<number>
  /**
   * Every footprint already standing on the plate, INCLUDING the template's own instance(s).
   * Fill bed adds to a layout rather than redoing it, so all of these hold their ground.
   */
  occupiedFootprints: ReadonlyArray<ReadonlyArray<number>>
  /** Stop after this many copies (default {@link MAX_FILL_BED_COPIES}). */
  maxCopies?: number
}

/**
 * Plan BambuStudio's "Fill bed with copies": how many copies of one object still fit around what
 * is already on the plate, and where. Returns mm offsets from the template's current position,
 * centre-out; an empty array means nothing more fits.
 *
 * Nothing already placed is moved. That is the whole difference from {@link arrangePlateItems},
 * and it matches Studio, whose `FillBedJob` leaves existing instances alone (`priority > 0`) and
 * only positions the new copies.
 *
 * One pass over the candidate anchors places every copy, rather than the general packer's search
 * per item: the copies are CONGRUENT, so a spot rejected for one is rejected for all, and re-testing
 * from the plate centre per copy is what made Studio's own NFP path too slow to use here
 * (its STUDIO-18064 grid fast path exists for the same reason).
 */
export function planFillBedCopies(options: FillBedOptions): Array<{ dx: number; dy: number }> {
  const template = options.templateFootprint.map(decodeFootprintCellKey)
  if (template.length === 0) return []
  const grid = createOccupancyGrid(options)
  if (!grid) return []

  for (const footprint of options.occupiedFootprints) {
    grid.stamp(footprint.map(decodeFootprintCellKey), 0, 0, 1)
  }

  const bounds = cellBounds(template)
  const templateCenterCX = (bounds.minCX + bounds.maxCX) / 2
  const templateCenterCY = (bounds.minCY + bounds.maxCY) / 2
  const halfW = Math.ceil((bounds.maxCX - bounds.minCX) / 2)
  const halfH = Math.ceil((bounds.maxCY - bounds.minCY) / 2)
  const maxCopies = Math.min(options.maxCopies ?? MAX_FILL_BED_COPIES, MAX_FILL_BED_COPIES)

  const offsets: Array<{ dx: number; dy: number }> = []
  for (const [tx, ty] of grid.candidatesFromCentre()) {
    if (offsets.length >= maxCopies) break
    if (tx - halfW < grid.minCX || tx + halfW > grid.maxCX || ty - halfH < grid.minCY || ty + halfH > grid.maxCY) continue
    const dx = Math.round(tx - templateCenterCX)
    const dy = Math.round(ty - templateCenterCY)
    if (!grid.fits(template, dx, dy)) continue
    grid.stamp(template, dx, dy, 1)
    offsets.push({ dx: dx * FOOTPRINT_CELL_MM, dy: dy * FOOTPRINT_CELL_MM })
  }
  return offsets
}

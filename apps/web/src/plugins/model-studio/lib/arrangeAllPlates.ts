/**
 * Arrange all plates: which models go to which plate, and when a plate is opened or left empty.
 *
 * Follows BambuStudio 2.9.2.65's "Arrange all objects" (`ArrangeJob::prepare_all`, `process` and
 * `finalize`): every model on a plate that takes part is packed again from the first such plate
 * onwards, a new plate is opened when the ones there are full, and a plate left with nothing on it
 * is given up. The caller decides which plates and models take part (locked plates and plates with
 * their own print sequence do not), measures the footprints and applies the result.
 *
 * Pure (no Three.js, no editor state), so the distribution is unit-testable. Each plate is packed
 * through `createPlatePacker`, the same raster and spot search as Auto-arrange, and a plate whose
 * own models all fit back onto it comes out exactly as Auto-arrange leaves it. A model that fits
 * nowhere, or takes no part, holds its place, and nothing is put on top of it.
 *
 * Where it differs from BambuStudio, on purpose:
 * - A plate's own models are offered first, then the others, each group largest first as
 *   Auto-arrange does. Studio sorts every model by colour count, bed temperature and height
 *   before size, and packs every plate from empty.
 * - A model that fits nowhere stays where it is. Studio parks it beside the plates, and the editor
 *   has no place off a plate.
 */
import {
  createPlatePacker,
  decodeFootprintCellKey,
  FOOTPRINT_CELL_MM,
  type ArrangeMove,
  type ArrangeOptions,
  type TurnedFootprint
} from './arrange'
import type { TowerCorner } from './primeTowerPlacement'

/** The most plates a project may have after arranging (`MAX_PLATE_COUNT` in BambuStudio). */
export const MAX_ARRANGED_PLATES = 36

/** One filament a model prints with. */
export interface PlateItemMaterial {
  /** The project filament slot. Two slots of one type are two filaments. */
  id: number
  /** The filament type as the project names it, for example "PLA" or "ABS-GF". */
  type: string
}

/** A model taking part in the arrangement. */
export interface PlateArrangeItem {
  key: string
  /** The plate it stands on now: a {@link PlateArrangeSlot.id}. */
  home: number
  /** Footprint cell keys at its current position, in its home plate's coordinates. */
  cells: readonly number[]
  /** The footprints to try when it does not fit as it stands. Asked for at most once. */
  turned?: () => readonly TurnedFootprint[]
  /** What it prints with, for {@link materialsMayShare}. Left out, it may share with anything. */
  materials?: readonly PlateItemMaterial[]
}

/** A plate taking part in the arrangement. */
export interface PlateArrangeSlot {
  /** Stable identity (the editor's `plateId`), since positions change when plates are removed. */
  id: number
  /** How many of its models take no part and stay on it whatever happens. */
  staying: number
  /** The footprint cells of those models. They hold their place, and nothing is put on top of them. */
  stayingCells?: ReadonlyArray<readonly number[]>
  /** Never given up, even empty: BambuStudio always keeps the project's first plate. */
  permanent?: boolean
}

/** A model with the spot it was given. */
export interface PlacedPlateItem {
  item: PlateArrangeItem
  move: ArrangeMove
}

/** What the caller knows about the plates: their room, and where their prime towers may go. */
export interface PlateArrangeRules {
  /** The gap to keep between models, in mm. */
  spacingMm: number
  /**
   * The usable area and blocked cells of a plate for these models. With `towerStays` the plate's
   * prime tower blocks the room it stands on; without, it will be moved to suit the result. An id
   * that is none of the existing plates' is a new, empty plate: here and in the two rules below.
   */
  room: (plateId: number, items: readonly PlateArrangeItem[], towerStays: boolean) => Pick<ArrangeOptions, 'bed' | 'blockedCells'>
  /** Whether the plate has a prime tower that may be moved beside its models. */
  hasMovableTower: (plateId: number) => boolean
  /**
   * Where the tower goes beside these models, or null when there is no room for it there. `standing`
   * are models of the plate that hold their old place; the caller adds the ones that take no part.
   */
  towerSpot: (plateId: number, placed: readonly PlacedPlateItem[], standing: readonly PlateArrangeItem[]) => TowerCorner | null
}

export interface PlateArrangeInput {
  /** The plates taking part, in project order. */
  plates: readonly PlateArrangeSlot[]
  /** The models taking part, in project order. */
  items: readonly PlateArrangeItem[]
  /** Identities for plates that may be opened, in order. Its length caps how many are. */
  newPlateIds: readonly number[]
}

export interface PlateArrangement {
  /** Where each model that found a spot goes. One absent from here stays where it is. */
  placements: Map<string, { plate: number; move: ArrangeMove }>
  /** The plates whose prime tower moves beside the models, and where to. */
  towers: Map<number, TowerCorner>
  /** The new plates that were needed: the first of `newPlateIds`. */
  opened: number[]
  /** Plates taking part that end with nothing on them and are given up. */
  emptied: number[]
  /** Models that fit on no plate and stay where they are. */
  unplaced: string[]
}

// `filament_info.json` 1.0.0.4 in BambuStudio's resources. A type in neither list mixes with both.
const HIGH_TEMPERATURE_TYPES = new Set([
  'ABS', 'ASA', 'ASA-CF', 'PC', 'PA', 'PA-CF', 'PA-GF', 'PA6-CF', 'PET-CF', 'PPS', 'PPS-CF',
  'PPA-CF', 'PPA-GF', 'ABS-GF', 'ASA-AERO'
])
const LOW_TEMPERATURE_TYPES = new Set([
  'PLA', 'TPU', 'TPU-AMS', 'PLA-CF', 'PLA-AERO', 'PVA', 'BVOH', 'PCTG', 'PETG', 'PETG-CF'
])
/** The types the same file lists as going with both. No rule needs them; they are only recognised. */
const EITHER_TEMPERATURE_TYPES = new Set(['HIPS', 'PE', 'PP', 'EVA', 'PE-CF', 'PP-CF', 'PP-GF', 'PHA'])

/**
 * Whether a name is a filament type BambuStudio classifies, rather than a product name. Lets a
 * caller holding two names for a filament tell which one is the type.
 */
export function isClassifiedFilamentType(name: string): boolean {
  return HIGH_TEMPERATURE_TYPES.has(name) || LOW_TEMPERATURE_TYPES.has(name) || EITHER_TEMPERATURE_TYPES.has(name)
}

/** Whether a filament type needs a hot chamber and bed, such as ABS or PC. */
export function isHighTemperatureFilamentType(type: string): boolean {
  return HIGH_TEMPERATURE_TYPES.has(type)
}

type TemperatureClass = 'high' | 'low' | 'either'

/**
 * A model's bed-temperature class, as `Print::get_compatible_filament_type` works it out: a model
 * that itself mixes both classes counts as going with either.
 */
function temperatureClass(materials: readonly PlateItemMaterial[]): TemperatureClass {
  const needsHigh = materials.some((material) => HIGH_TEMPERATURE_TYPES.has(material.type))
  const needsLow = materials.some((material) => LOW_TEMPERATURE_TYPES.has(material.type))
  if (needsHigh === needsLow) return 'either'
  return needsHigh ? 'high' : 'low'
}

/**
 * Whether a model may join the ones already given a spot on a plate, by BambuStudio's two fixed
 * rules (`Arrange.cpp`): high-temperature and low-temperature filaments never share a plate, and
 * a plate takes at most one TPU filament. Any other mix is allowed, which is Studio's default
 * ("Allow multiple materials on same plate" is on).
 */
export function materialsMayShare(
  onPlate: ReadonlyArray<readonly PlateItemMaterial[]>,
  joining: readonly PlateItemMaterial[]
): boolean {
  const joiningClass = temperatureClass(joining)
  const clashes = onPlate.some((materials) => {
    const placedClass = temperatureClass(materials)
    return placedClass !== 'either' && joiningClass !== 'either' && placedClass !== joiningClass
  })
  if (clashes) return false

  const tpuFilaments = new Set<number>()
  for (const material of [...onPlate.flat(), ...joining]) {
    if (material.type === 'TPU') tpuFilaments.add(material.id)
  }
  return tpuFilaments.size <= 1
}

/** The corners of every footprint cell of a model, where a move puts it. */
export function placedFootprintCorners(cells: readonly number[], move: ArrangeMove): Array<{ x: number; y: number }> {
  return (move.cells ?? cells).flatMap((cell) => {
    const [cx, cy] = decodeFootprintCellKey(cell)
    const x = cx * FOOTPRINT_CELL_MM + move.dx
    const y = cy * FOOTPRINT_CELL_MM + move.dy
    return [
      { x, y },
      { x: x + FOOTPRINT_CELL_MM, y: y + FOOTPRINT_CELL_MM },
      { x: x + FOOTPRINT_CELL_MM, y },
      { x, y: y + FOOTPRINT_CELL_MM }
    ]
  })
}

/**
 * Pack a plate that has a prime tower: the models get the middle and the tower goes beside them,
 * as in BambuStudio. When there is no room for it there, it holds its place and the models are
 * packed around it instead. One rule for Auto-arrange and Arrange all plates.
 *
 * @param pack packs the plate with the tower blocking its place (`towerStays`) or out of the way
 * @param spot where the tower goes beside a packing, or null when it cannot go there
 */
export function packBesideTower<Packing>(
  hasMovableTower: boolean,
  pack: (towerStays: boolean) => Packing,
  spot: (packing: Packing) => TowerCorner | null
): { packing: Packing; towerCorner: TowerCorner | null } {
  const withTowerMoved = hasMovableTower ? pack(false) : null
  const towerCorner = withTowerMoved ? spot(withTowerMoved) : null
  if (withTowerMoved && towerCorner) return { packing: withTowerMoved, towerCorner }
  return { packing: pack(true), towerCorner: null }
}

/** Largest first, and otherwise in the order given: the order `arrangePlateItems` packs in. */
function largestFirst(items: readonly PlateArrangeItem[]): PlateArrangeItem[] {
  return [...items].sort((a, b) => b.cells.length - a.cells.length)
}

/** How one plate is offered its models. */
interface PlateOffer {
  plateId: number
  /** The models still looking for a spot, from every plate. */
  waiting: readonly PlateArrangeItem[]
  /** Models of this plate known to fit nowhere. They hold their place and are never offered. */
  fixedHere: readonly PlateArrangeItem[]
  /** The footprints of models on this plate that take no part. They are not printed, or not moved. */
  stayingCells: ReadonlyArray<readonly number[]>
  /** Whether a plate its own models do not fit back onto may be packed again from empty. */
  fromScratch: boolean
}

type PlateRoom = ReturnType<PlateArrangeRules['room']>

/** How many grid cells of a plate are open to models at all. */
function roomCells(room: PlateRoom): number {
  const columns = Math.ceil(room.bed.maxX / FOOTPRINT_CELL_MM) - Math.floor(room.bed.minX / FOOTPRINT_CELL_MM)
  const rows = Math.ceil(room.bed.maxY / FOOTPRINT_CELL_MM) - Math.floor(room.bed.minY / FOOTPRINT_CELL_MM)
  return Math.max(0, columns) * Math.max(0, rows) - (room.blockedCells?.size ?? 0)
}

/** Whether these models cover more cells than the plate has, so that some cannot be on it. */
function exceedsRoom(items: readonly PlateArrangeItem[], room: PlateRoom): boolean {
  const cells = items.reduce((sum, item) => sum + item.cells.length, 0)
  return cells > roomCells(room)
}

/**
 * Offer the waiting models to one plate and give a spot to each one that fits.
 *
 * The plate's own models go first, exactly as Auto-arrange packs them: each stays marked where it
 * stands until its turn, so nothing lands on one that ends up staying. A plate on which they all
 * find a spot therefore comes out as its own Auto-arrange leaves it, and models from other plates
 * then take the room that is left.
 *
 * When some of its own models find no spot, the plate holds too much, or models standing in each
 * other's way. It is then packed again from empty with everything that is waiting, as BambuStudio
 * packs every plate: what does not fit moves on to the next plate.
 */
function packPlate(offer: PlateOffer, room: PlateRoom, rules: PlateArrangeRules): PlacedPlateItem[] {
  const { plateId, waiting, fixedHere, stayingCells } = offer
  const residents = largestFirst(waiting.filter((item) => item.home === plateId))
  const visitors = largestFirst(waiting.filter((item) => item.home !== plateId))

  /**
   * Open the plate with `standing` models holding their place, and return the way to offer it a
   * model: lifted first when it is one of those standing, and stood back when it finds no spot.
   */
  const open = (standing: readonly PlateArrangeItem[]) => {
    const packer = createPlatePacker({ ...room, spacingMm: rules.spacingMm })
    const placed: PlacedPlateItem[] = []
    for (const cells of [...stayingCells, ...fixedHere.map((item) => item.cells), ...standing.map((item) => item.cells)]) {
      packer?.stand(cells)
    }
    const stillStanding = new Set(standing)

    const offerTo = (item: PlateArrangeItem): void => {
      if (!packer) return
      const isStanding = stillStanding.has(item)
      // A model that came from another plate must also go with those that have not been given a new
      // spot: they may end up staying. One of the plate's own is there already, with them.
      const neighbours = [...fixedHere, ...placed.map((entry) => entry.item), ...(isStanding ? [] : stillStanding)]
      if (!materialsMayShare(neighbours.map((other) => other.materials ?? []), item.materials ?? [])) return

      if (isStanding) packer.lift(item.cells)
      const move = packer.place(item.cells, item.turned)
      if (move) {
        placed.push({ item, move })
        stillStanding.delete(item)
      } else if (isStanding) {
        packer.stand(item.cells)
      }
    }
    return { placed, offerTo }
  }

  // More than the plate can hold needs no attempt to show that some of its models do not fit back.
  const mayAllFitBack = !offer.fromScratch || !exceedsRoom([...fixedHere, ...residents], room)
  if (mayAllFitBack) {
    const inPlace = open(residents)
    residents.forEach(inPlace.offerTo)
    if (inPlace.placed.length === residents.length || !offer.fromScratch) {
      visitors.forEach(inPlace.offerTo)
      return inPlace.placed
    }
  }

  const fromEmpty = open([])
  largestFirst(waiting).forEach(fromEmpty.offerTo)
  return fromEmpty.placed
}

/** Ask for a model's turned footprints once, however many plates and attempts it is offered to. */
function withTurnsRemembered(item: PlateArrangeItem): PlateArrangeItem {
  const measure = item.turned
  if (!measure) return item
  let remembered: readonly TurnedFootprint[] | null = null
  return { ...item, turned: () => (remembered ??= measure()) }
}

/** One pass over the plates. */
interface Distribution {
  arrangement: PlateArrangement
  /** False when the new plates ran out before the last models had been tried on an empty one. */
  leftoversFitNowhere: boolean
}

/**
 * Fill the plates in order: each is offered every model not yet placed, so models move towards
 * the first plates and the last ones empty. What is left after the existing plates goes onto new
 * ones, until a new plate takes nothing. Pauses after every plate.
 *
 * @param fixed keys of models known to fit nowhere, which hold their place
 */
function* distribute(
  input: PlateArrangeInput,
  items: readonly PlateArrangeItem[],
  fixed: ReadonlySet<string>,
  fromScratch: boolean,
  rules: PlateArrangeRules
): Generator<void, Distribution, void> {
  const placements: PlateArrangement['placements'] = new Map()
  const towers: PlateArrangement['towers'] = new Map()
  const opened: number[] = []
  let waiting = items.filter((item) => !fixed.has(item.key))

  /** Pack one plate with what is waiting and record the result. Returns how many models it took. */
  const fill = (plateId: number, stayingCells: ReadonlyArray<readonly number[]> = []): number => {
    const offer: PlateOffer = {
      plateId,
      waiting,
      fixedHere: items.filter((item) => fixed.has(item.key) && item.home === plateId),
      stayingCells,
      fromScratch
    }
    const onPlate = [...offer.fixedHere, ...waiting]
    // The tower only moves beside the models on a plate that takes everything offered, as in
    // Auto-arrange. More models than the plate has room for cannot all be taken, so that packing
    // is not even tried.
    const roomWithoutTower = rules.room(plateId, onPlate, false)
    const { packing, towerCorner } = packBesideTower(
      rules.hasMovableTower(plateId) && !exceedsRoom(onPlate, roomWithoutTower),
      (towerStays) => packPlate(offer, towerStays ? rules.room(plateId, onPlate, true) : roomWithoutTower, rules),
      (placed) => (placed.length === waiting.length ? rules.towerSpot(plateId, placed, offer.fixedHere) : null)
    )
    for (const { item, move } of packing) placements.set(item.key, { plate: plateId, move })
    if (towerCorner) towers.set(plateId, towerCorner)
    waiting = waiting.filter((item) => !placements.has(item.key))
    return packing.length
  }

  for (const plate of input.plates) {
    if (waiting.length === 0) break
    fill(plate.id, plate.stayingCells)
    yield
  }

  // A new plate that takes nothing proves the rest fits nowhere: every new plate is alike.
  let leftoversFitNowhere = waiting.length === 0
  for (const plateId of input.newPlateIds) {
    if (waiting.length === 0) break
    const taken = fill(plateId)
    yield
    if (taken === 0) {
      leftoversFitNowhere = true
      break
    }
    opened.push(plateId)
    leftoversFitNowhere = waiting.length === 0
  }

  const occupied = new Set<number>()
  for (const item of input.items) occupied.add(placements.get(item.key)?.plate ?? item.home)
  const emptied = input.plates
    .filter((plate) => !plate.permanent && plate.staying === 0 && !occupied.has(plate.id))
    .map((plate) => plate.id)

  const unplaced = items.filter((item) => !placements.has(item.key)).map((item) => item.key)
  return { arrangement: { placements, towers, opened, emptied, unplaced }, leftoversFitNowhere }
}

/**
 * Spread the models over the plates, pausing after every plate packed so that a caller with a page
 * to keep alive can let it paint ({@link arrangeAllPlates} runs straight through).
 *
 * A model that does not even fit an empty plate stays where it is, and nothing is put on top of
 * it. Which models those are is only known once they have been tried on an empty plate, so a pass
 * that leaves some over is run again with them holding their place. If the new plates run out
 * first, no plate is packed from empty at all: every model then keeps its place until it is given
 * a new one, which can never leave two models on one spot.
 */
export function* arrangeAllPlatesSteps(
  input: PlateArrangeInput,
  rules: PlateArrangeRules
): Generator<void, PlateArrangement, void> {
  const items = input.items.filter((item) => item.cells.length > 0).map(withTurnsRemembered)
  const fixed = new Set<string>()

  for (;;) {
    const { arrangement, leftoversFitNowhere } = yield* distribute(input, items, fixed, true, rules)
    const newlyLeftOver = arrangement.unplaced.filter((key) => !fixed.has(key))
    if (newlyLeftOver.length === 0) return arrangement
    if (!leftoversFitNowhere) break
    for (const key of newlyLeftOver) fixed.add(key)
  }

  return (yield* distribute(input, items, new Set(), false, rules)).arrangement
}

/** Spread the models over the plates in one go. See {@link arrangeAllPlatesSteps}. */
export function arrangeAllPlates(input: PlateArrangeInput, rules: PlateArrangeRules): PlateArrangement {
  const steps = arrangeAllPlatesSteps(input, rules)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

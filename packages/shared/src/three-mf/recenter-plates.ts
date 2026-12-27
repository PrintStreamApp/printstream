/**
 * Move a project's layout onto another printer's bed, without opening it in the editor.
 *
 * BambuStudio lays plates out in a grid whose stride is the BED size, and a printer change keeps
 * each plate's arrangement centred. Left alone, a P1S project sliced for an H2D prints in the front
 * left corner, its second plate lands outside the plate ("no object fully inside the plate", exit
 * 206), and its purge tower can sit where one of the two nozzles cannot reach. BambuStudio's command
 * line only does this move for a load it treats as a forced machine switch, which ours is not.
 *
 * The editor makes the same move while reading and writing a scene (`buildSceneManifest`,
 * `arrangeEditedInstances`), so this must never run on a project it already arranged for the target.
 *
 * Consumers: the API, which authors the printer into a library project before slicing, and the slicer
 * service, for a project that reached it unconverted. The object shift reproduces the CLI's own output
 * for a P1S to H2D plate-2 case (446.8 to 606.6, 114.6 to 146.6).
 */
import { canonicalBambuModelKey } from '../bambu-model-keys.js'
import { LOGICAL_PART_PLATE_GAP, parseModelSettingsScene, PRIME_TOWER_EDGE_MARGIN } from './scene-parser.js'

/** Bed dimensions (mm), width x depth. */
export interface BedSize { width: number; depth: number }

/** The move from one printer's bed to another's. */
export interface BedMove { source: BedSize; target: BedSize }

/** BambuStudio's plate-grid column count for `count` plates: `ceil`-ish of `sqrt(count)`. */
export function plateColumnCount(count: number): number {
  const value = Math.sqrt(count)
  const rounded = Math.round(value)
  return value > rounded ? rounded + 1 : rounded
}

/**
 * The move a printer change asks for, from the project settings before and after it.
 *
 * @returns null when the project keeps its printer, or either side states no bed. Two printers with
 *   the same bed size still give a move: the objects stay, but their nozzles may reach differently.
 */
export function bedMoveForPrinterChange(before: Record<string, unknown>, after: Record<string, unknown>): BedMove | null {
  const source = bedSizeFromPrintableArea(before.printable_area)
  const target = bedSizeFromPrintableArea(after.printable_area)
  if (!source || !target) return null
  const changesPrinter = canonicalBambuModelKey(before.printer_model) !== canonicalBambuModelKey(after.printer_model)
  return changesPrinter || !isSameBed({ source, target }) ? { source, target } : null
}

function isSameBed({ source, target }: BedMove): boolean {
  return source.width === target.width && source.depth === target.depth
}

/**
 * The (dx, dy) to add to every object on plate `plateIndex` (0-based), given the project's total
 * `plateCount`. Zero when the beds match.
 */
export function plateRecenterOffset(plateIndex: number, plateCount: number, { source, target }: BedMove): [number, number] {
  const cols = plateColumnCount(plateCount)
  const col = plateIndex % cols
  const row = Math.floor(plateIndex / cols)
  const stride = 1 + LOGICAL_PART_PLATE_GAP
  const dx = (target.width - source.width) * (col * stride + 0.5)
  // BambuStudio lays rows out in -Y, so the row term is subtracted.
  const dy = (target.depth - source.depth) * (0.5 - row * stride)
  return [dx, dy]
}

/**
 * Shift every build `<item>` in a `3D/3dmodel.model` document along with its plate. Items on no known
 * plate, and the rest of the document, are left as they are.
 *
 * @param modelSettingsXml `Metadata/model_settings.config`, which says what is on which plate
 */
export function recenterBuildItemsXml(modelXml: string, modelSettingsXml: string, move: BedMove): string {
  if (isSameBed(move)) return modelXml
  const { plateIndexByInstance, plateCount } = indexPlatesByInstance(modelSettingsXml)
  const seenInstances = new Map<number, number>()

  return modelXml.replace(/<build\b[^>]*>[\s\S]*?<\/build>/g, (build) =>
    build.replace(/<item\b[^>]*\/>/g, (item) => {
      // An object's copies are its build items in order, and each can be on a plate of its own.
      const objectId = Number(/\bobjectid="(\d+)"/.exec(item)?.[1])
      const instanceId = seenInstances.get(objectId) ?? 0
      seenInstances.set(objectId, instanceId + 1)
      const plateIndex = plateIndexByInstance.get(`${objectId}:${instanceId}`)
      return plateIndex === undefined ? item : shiftBuildItem(item, plateRecenterOffset(plateIndex, plateCount, move))
    })
  )
}

function shiftBuildItem(item: string, [dx, dy]: [number, number]): string {
  return item.replace(/\btransform="([^"]*)"/, (original, transform: string) => {
    const values = transform.trim().split(/\s+/).map(Number)
    const [tx, ty] = [values[9], values[10]]
    if (tx === undefined || ty === undefined || !values.every(Number.isFinite)) return original
    values[9] = tx + dx
    values[10] = ty + dy
    return `transform="${values.join(' ')}"`
  })
}

/** Each `objectId:instanceId` with its 0-based plate, plus how many plates the project has. */
function indexPlatesByInstance(modelSettingsXml: string): { plateIndexByInstance: Map<string, number>; plateCount: number } {
  const plateIndexByInstance = new Map<string, number>()
  let plateCount = 0
  for (const plate of parseModelSettingsScene(modelSettingsXml).plates) {
    plateCount = Math.max(plateCount, plate.index)
    for (const { objectId, instanceId } of plate.instances) {
      const key = `${objectId}:${instanceId}`
      // Some files repeat a plate's objects on the plates after it; the first one is where they are.
      if (!plateIndexByInstance.has(key)) plateIndexByInstance.set(key, plate.index - 1)
    }
  }
  return { plateIndexByInstance, plateCount }
}

/**
 * Move every plate's purge tower along with its objects, then pull it into the area every nozzle
 * reaches: all of them purge into it. Its real size is only known once the plate is sliced, so its
 * width setting stands in for both sides. Positions that are not numbers are kept.
 *
 * @param settings the project settings after the printer change
 */
export function recenterPrimeTowers(settings: Record<string, unknown>, move: BedMove): Record<string, unknown> {
  const reach = sharedReach(settings, move.target)
  const size = Number.parseFloat(String(settings.prime_tower_width)) || 0
  const place = (value: unknown, shift: number, min: number, max: number): unknown => {
    const lowest = min + PRIME_TOWER_EDGE_MARGIN
    const highest = Math.max(lowest, max - PRIME_TOWER_EDGE_MARGIN - size)
    const placeOne = (entry: unknown): unknown => {
      const position = Number.parseFloat(String(entry))
      return Number.isFinite(position) ? String(Math.min(highest, Math.max(lowest, position + shift))) : entry
    }
    return Array.isArray(value) ? value.map(placeOne) : placeOne(value)
  }

  const next = { ...settings }
  const { source, target } = move
  if (next.wipe_tower_x !== undefined) next.wipe_tower_x = place(next.wipe_tower_x, (target.width - source.width) / 2, reach.minX, reach.maxX)
  if (next.wipe_tower_y !== undefined) next.wipe_tower_y = place(next.wipe_tower_y, (target.depth - source.depth) / 2, reach.minY, reach.maxY)
  return next
}

/** The part of the bed every nozzle reaches, from `extruder_printable_area` (one polygon per nozzle). */
function sharedReach(settings: Record<string, unknown>, bed: BedSize): { minX: number; maxX: number; minY: number; maxY: number } {
  const reach = { minX: 0, maxX: bed.width, minY: 0, maxY: bed.depth }
  for (const polygon of [settings.extruder_printable_area ?? []].flat()) {
    const points = String(polygon).split(',').map(parsePoint).filter((point) => point !== null)
    if (points.length < 3) continue
    const xs = points.map(([x]) => x)
    const ys = points.map(([, y]) => y)
    reach.minX = Math.max(reach.minX, Math.min(...xs))
    reach.maxX = Math.min(reach.maxX, Math.max(...xs))
    reach.minY = Math.max(reach.minY, Math.min(...ys))
    reach.maxY = Math.min(reach.maxY, Math.max(...ys))
  }
  return reach
}

/** Parse a Bambu `printable_area` (such as `["0x0","350x0","350x320","0x320"]`) into a {@link BedSize}. */
export function bedSizeFromPrintableArea(printableArea: unknown): BedSize | null {
  if (!Array.isArray(printableArea) || printableArea.length < 4) return null
  const min = parsePoint(printableArea[0])
  const max = parsePoint(printableArea[2])
  if (!min || !max) return null
  return { width: max[0] - min[0], depth: max[1] - min[1] }
}

/** One `XxY` coordinate pair. */
function parsePoint(value: unknown): [number, number] | null {
  if (typeof value !== 'string') return null
  const [x = Number.NaN, y = Number.NaN] = value.split('x').map(Number)
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null
}

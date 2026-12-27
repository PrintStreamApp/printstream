/**
 * The space "Scale to print volume" fits a selection into, after BambuStudio's
 * `Selection::scale_to_fit_print_volume`.
 *
 * Two things make it smaller than the plate. An area the printer cannot print in leaves the largest
 * rectangle beside it. And on a printer with two nozzles a model has to stay within reach of every
 * nozzle it prints with. Studio looks at the whole plate there and gives a model that needs both
 * nozzles the left one's reach; we look at the selected models and keep to what both can reach,
 * so the result is one that prints.
 */
import { zoneRequiredNozzle } from '../editorGeometry'
import type { EditorPlate } from './editorModel'
import { platePackingRoom } from './platePackingRoom'

export interface PrintRectangle {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

/** Right and left, as runtime nozzle ids. */
const BOTH_NOZZLES: ReadonlySet<number> = new Set([0, 1])

const areaOf = (rect: PrintRectangle): number =>
  Math.max(0, rect.maxX - rect.minX) * Math.max(0, rect.maxY - rect.minY)

/** The largest of the four rectangles beside an area (`find_largest_remaining_volume`). */
function largestBeside(room: PrintRectangle, polygon: ReadonlyArray<{ x: number; y: number }>): PrintRectangle {
  const xs = polygon.map((point) => point.x)
  const ys = polygon.map((point) => point.y)
  const taken = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
  const isOutside = taken.minX >= room.maxX || taken.maxX <= room.minX || taken.minY >= room.maxY || taken.maxY <= room.minY
  if (polygon.length === 0 || isOutside) return room

  const sides: PrintRectangle[] = [
    { ...room, minX: Math.max(room.minX, taken.maxX) },
    { ...room, maxX: Math.min(room.maxX, taken.minX) },
    { ...room, maxY: Math.min(room.maxY, taken.minY) },
    { ...room, minY: Math.max(room.minY, taken.maxY) }
  ]
  return sides.reduce((best, side) => (areaOf(side) > areaOf(best) ? side : best))
}

/**
 * The rectangle of the plate these models can be printed in.
 *
 * @param nozzleDemands the nozzles each model prints with; a model whose nozzles are not known yet
 *   keeps to what both can reach
 */
export function printableRectangle(
  plate: Pick<EditorPlate, 'bed'>,
  nozzleDemands: ReadonlyArray<ReadonlySet<number>>
): PrintRectangle {
  const demands = nozzleDemands.map((nozzles) => (nozzles.size > 0 ? nozzles : BOTH_NOZZLES))
  const { safeArea } = platePackingRoom(plate, demands, null)
  return plate.bed.excludeAreas
    .filter((zone) => zoneRequiredNozzle(zone.label) == null)
    .reduce<PrintRectangle>((room, zone) => largestBeside(room, zone.polygon), safeArea)
}

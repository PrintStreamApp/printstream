/**
 * Turns an Arrange all plates result (`lib/arrangeAllPlates.ts`) into the project's new plates.
 *
 * A model changes plate as the SAME instance record: its key, object id, parts, materials and
 * printable flag travel with it, so everything keyed on the object (process overrides, paint, brim
 * ears, height ranges) and its linked copies are untouched. A plate keeps its own name, settings,
 * layer changes and prime tower; only the tower's corner moves, and only when the result says so.
 *
 * Pure with respect to its input: it returns new plate and instance records and mutates none, so it
 * is safe inside a state updater that React may run twice.
 */
import type { ArrangeMove } from './arrange'
import type { PlateArrangement } from './arrangeAllPlates'
import { appendEmptyPlate, instancePlacedAt, reindexPlates, type EditorInstance, type EditorPlate } from './editorModel'
import { turnedRotation } from './turnedFootprints'

/**
 * The instance where the arrangement puts it.
 *
 * Placed through `instancePlacedAt`, so an exact (shearing) matrix is carried along rather than
 * dropped: the model keeps its shape on whichever plate it lands. A turned model has no such
 * matrix, since only one without is ever offered a turn (`turnedFootprints`). Auto-arrange places
 * its models through this too, so one model comes out the same from both.
 */
export function arrangedInstance(instance: EditorInstance, move: ArrangeMove): EditorInstance {
  const moved = instancePlacedAt(instance, instance.position.x + move.dx, instance.position.y + move.dy)
  if (move.angle === undefined) return moved
  return { ...moved, rotation: turnedRotation(instance.rotation, move.angle) }
}

/**
 * Apply the arrangement: open the new plates, move every placed model, move the towers that have
 * a new corner, and give up the plates left empty.
 *
 * Models leaving a plate are appended to their new one in the order the plates and instances had,
 * and models that stay keep their place in their plate's list.
 */
export function applyPlateArrangement(plates: EditorPlate[], arrangement: PlateArrangement): EditorPlate[] {
  const withNewPlates = arrangement.opened.reduce(appendEmptyPlate, plates)

  // Every arriving model, by the plate it arrives on.
  const arrivals = new Map<number, EditorInstance[]>()
  for (const plate of plates) {
    for (const instance of plate.instances) {
      const placement = arrangement.placements.get(instance.key)
      if (!placement || placement.plate === plate.plateId) continue
      const arriving = arrivals.get(placement.plate) ?? []
      arriving.push(arrangedInstance(instance, placement.move))
      arrivals.set(placement.plate, arriving)
    }
  }

  const emptied = new Set(arrangement.emptied)
  const arranged = withNewPlates.map((plate) => {
    // A plate the arrangement does not touch (a locked one, above all) is returned as it is.
    const isTouched = arrivals.has(plate.plateId) || arrangement.towers.has(plate.plateId)
      || plate.instances.some((instance) => arrangement.placements.has(instance.key))
    if (!isTouched) return plate

    const remaining = plate.instances.flatMap((instance) => {
      const placement = arrangement.placements.get(instance.key)
      if (!placement) return [instance]
      return placement.plate === plate.plateId ? [arrangedInstance(instance, placement.move)] : []
    })
    const corner = arrangement.towers.get(plate.plateId)
    return {
      ...plate,
      instances: [...remaining, ...(arrivals.get(plate.plateId) ?? [])],
      primeTower: plate.primeTower && corner ? { ...plate.primeTower, ...corner } : plate.primeTower
    }
  })

  // Checked against the instances as well as the plan, so a plate is never dropped with a model on it.
  const kept = arranged.filter((plate) => !emptied.has(plate.plateId) || plate.instances.length > 0)
  return reindexPlates(kept.length > 0 ? kept : arranged.slice(0, 1))
}

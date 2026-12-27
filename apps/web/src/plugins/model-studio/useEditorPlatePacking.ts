/**
 * Owns the editor's automatic plate-packing gestures on the viewed plate, and hands out the
 * project-wide one (`useEditorAllPlatesArrange.ts`) beside them so the editor wires one hook.
 *
 * Reads live scene footprints and nozzle constraints at invocation time. `updatePlates` remains the
 * session's history and viewport-sync owner: arranging is a transform edit, while adding linked
 * copies is a structure edit. No scene objects or listeners are owned here.
 */
import { useCallback, type MutableRefObject } from 'react'
import type * as THREE from 'three'
import { arrangePlateItems, planFillBedCopies, type ArrangeItemInput, type ArrangeResult } from './lib/arrange'
import { packBesideTower, placedFootprintCorners } from './lib/arrangeAllPlates'
import { arrangedInstance } from './lib/arrangeAllPlatesApply'
import { arrangeGap } from './lib/arrangeGap'
import { platePackingRoom, renderedTowerFootprint } from './lib/platePackingRoom'
import { towerBesideModels, type TowerCorner, type TowerSize } from './lib/primeTowerPlacement'
import { duplicateInstance, placeInstanceAt, type EditorInstance, type EditorPlate } from './lib/editorModel'
import { computeFootprintCells, printableMeshBox } from './editorGeometry'
import { byObjectGap } from './lib/printHeadClearance'
import { turnedFootprints } from './lib/turnedFootprints'
import { toast } from '../../lib/toast'
import { tr } from '../../localization/i18n'
import { useEditorAllPlatesArrange, type EditorAllPlatesArrangeOptions } from './useEditorAllPlatesArrange'

/**
 * What both hooks read is declared once, on the project-wide one. `printerModel` is the printer
 * being arranged for (the size of its print head, and where it wants the prime tower), `spacing`
 * the user's own gap in mm, and `turnsModels` whether a model that does not fit may be turned.
 */
interface EditorPlatePackingOptions extends EditorAllPlatesArrangeOptions {
  /** The nozzles a model on the VIEWED plate needs. */
  instanceNozzlesRef: MutableRefObject<(instance: EditorInstance) => Set<number>>
  /** The active plate prints one model at a time, so the print head has to fit between them. */
  printsByObject: boolean
}

/** The drawn tower's size, which depends on the plate's materials and height, or null without one. */
function renderedTowerSize(tower: THREE.Object3D | null): TowerSize | null {
  const { towerWidth: width, towerDepth: depth, towerBrim: brim } = tower?.userData ?? {}
  return typeof width === 'number' && typeof depth === 'number' ? { width, depth, ...(typeof brim === 'number' ? { brim } : {}) } : null
}

/** The corners of every footprint cell, where the arrangement puts it. */
function arrangedCorners(items: readonly ArrangeItemInput[], result: ArrangeResult) {
  return items.flatMap((item) => placedFootprintCorners(item.cells, result.moves.get(item.key) ?? { dx: 0, dy: 0 }))
}

function movedTower(plate: EditorPlate, corner: TowerCorner | null): EditorPlate['primeTower'] {
  return plate.primeTower && corner ? { ...plate.primeTower, ...corner } : plate.primeTower
}

/** Return the history-aware plate gestures while keeping scene refs at their existing owner. */
export function useEditorPlatePacking(options: EditorPlatePackingOptions) {
  const {
    activePlateIndex,
    stateRef,
    groupByKeyRef,
    primeTowerObjRef,
    instanceNozzlesRef,
    printerModel,
    printsByObject,
    processSettings,
    spacing,
    turnsModels,
    updatePlates
  } = options
  const { handleArrangeAllPlates } = useEditorAllPlatesArrange(options)

  /** The gap to keep between models, for both gestures so they agree about what fits. */
  const gapFor = useCallback((plate: EditorPlate): number => {
    const wanted = arrangeGap(plate.instances, processSettings, spacing)
    if (!printsByObject) return wanted
    const heights = plate.instances.map((instance) => {
      const group = groupByKeyRef.current.get(instance.key)
      return group ? Math.max(0, printableMeshBox(group).max.z) : 0
    })
    return Math.max(wanted, byObjectGap(printerModel, Math.max(0, ...heights)))
  }, [groupByKeyRef, printerModel, printsByObject, processSettings, spacing])

  /**
   * Read the plate's packing constraints out of the LIVE scene: which zones bar which nozzle, and
   * where the prime tower currently stands (its size depends on the plate's filament count and
   * tallest object, so it is measured off the rendered object rather than the plate record).
   *
   * `demandingInstances` are the objects whose nozzle reach must be honoured: every instance for
   * Auto-arrange, which moves them all, but only the copied object for Fill bed, since nothing
   * already placed moves and a neighbour's reach is therefore not this operation's problem.
   *
   * `towerStays` is false when the tower will be moved to suit the result, so it blocks nothing.
   */
  const plateObstaclesFor = useCallback((
    plate: EditorPlate,
    demandingInstances: ReadonlyArray<EditorInstance>,
    towerStays = true
  ) => {
    return platePackingRoom(
      plate,
      demandingInstances.map((instance) => instanceNozzlesRef.current(instance)),
      towerStays ? renderedTowerFootprint(primeTowerObjRef.current) : null
    )
  }, [instanceNozzlesRef, primeTowerObjRef])

  /**
   * Auto-arrange: pack the active plate's models centre-out by their TRUE rasterized
   * footprints (the placement-warning grid), so concave parts nest instead of
   * reserving their whole bounding box. The usable area shrinks to what every
   * object's nozzle can reach; unprintable zones and the prime tower are blocked
   * cells. Items that cannot fit stay where they are and are reported.
   */
  const handleArrangeActivePlate = useCallback(() => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    if (!plate || plate.instances.length === 0) return
    // A locked plate keeps its layout. Mirrors BambuStudio, whose arrange skips every object on a
    // locked plate (`PartPlate.cpp:6046`). The toolbar button is disabled too, so this guard is
    // belt-and-braces rather than the only stop: it keeps the rule with the operation, where a
    // future caller (a shortcut, a context-menu item, a batch action) will find it.
    if (plate.locked) return
    const items: ArrangeItemInput[] = []
    for (const instance of plate.instances) {
      const group = groupByKeyRef.current.get(instance.key)
      if (!group) continue
      const cells = computeFootprintCells(group)
      if (cells.size === 0) continue
      items.push({
        key: instance.key,
        cells: [...cells],
        ...(turnsModels ? { turned: () => turnedFootprints(instance, group) } : {})
      })
    }
    if (items.length === 0) return

    // Every object on the plate moves, so every object's nozzle reach constrains the usable area.
    const spacingMm = gapFor(plate)
    const arrange = (towerStays: boolean): ArrangeResult => {
      const obstacles = plateObstaclesFor(plate, plate.instances, towerStays)
      return arrangePlateItems(items, {
        bed: obstacles.safeArea,
        blockedCells: obstacles.blockedCells,
        spacingMm
      })
    }
    // Models get the middle of the bed and the tower goes beside them, as in Bambu Studio. When it
    // does not fit there, or a model is left over, it holds its place and the models pack around it.
    const tower = renderedTowerSize(primeTowerObjRef.current)
    const { packing: result, towerCorner } = packBesideTower(
      tower != null && plate.primeTower != null,
      arrange,
      (packed) => (packed.unplaced.length === 0
        ? towerBesideModels(arrangedCorners(items, packed), tower!, plate.bed, printerModel)
        : null)
    )
    if (result.moves.size === 0) {
      toast.error(tr('editor.arrange.no-room'))
      return
    }
    updatePlates((plates) => plates.map((entry) => entry.index !== activePlateIndex ? entry : {
      ...entry,
      primeTower: movedTower(entry, towerCorner),
      instances: entry.instances.map((instance) => {
        const move = result.moves.get(instance.key)
        return move ? arrangedInstance(instance, move) : instance
      })
    }), 'transform')
    if (result.unplaced.length > 0) {
      toast.error(tr('editor.arrange.unplaced', { count: result.unplaced.length }))
    }
  }, [activePlateIndex, gapFor, groupByKeyRef, plateObstaclesFor, primeTowerObjRef, printerModel, stateRef, turnsModels, updatePlates])

  /**
   * BambuStudio's "Fill bed with copies" (`FillBedJob`): fill the plate's remaining space with
   * copies of the selected object, packing centre-out around whatever is already there. Nothing
   * already placed moves: this ADDS to a layout rather than redoing it, which is what separates
   * it from Auto-arrange.
   *
   * We deliberately diverge from Studio on ONE point: its `ap.setter` calls `Model::add_object`,
   * so every copy is a whole new object and each one carries its own duplicate of the source's
   * per-object process overrides; edit the original afterwards and the copies do not follow.
   * Ours adds linked INSTANCES against the same `objectId` (the `Duplicate` path), so all copies
   * share one object's parts, materials, paint and overrides, and the sidebar's `xN` badge makes
   * the linkage visible. That is issue #89's "add instances" note, and it is also why the copies
   * cost nothing extra in the saved 3MF: they are extra build items, not extra meshes.
   */
  const handleFillBedWithCopies = useCallback((key: string) => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    const template = plate?.instances.find((entry) => entry.key === key)
    if (!plate || !template) return
    // A locked plate keeps its layout, and that has to mean every AUTOMATIC placement, not just
    // Auto-arrange: filling the bed drops new copies onto it, which is the same promise broken.
    if (plate.locked) {
      toast.error(tr('editor.arrange.plate-locked'))
      return
    }
    const templateGroup = groupByKeyRef.current.get(template.key)
    const templateFootprint = templateGroup ? computeFootprintCells(templateGroup) : null
    if (!templateFootprint || templateFootprint.size === 0) {
      toast.error(tr('editor.arrange.no-footprint'))
      return
    }

    // Everything on the plate holds its ground, so every footprint is an obstacle: the template's
    // own instance included, or the first copy would be planned on top of it.
    const occupiedFootprints: number[][] = []
    for (const instance of plate.instances) {
      const group = groupByKeyRef.current.get(instance.key)
      if (!group) continue
      const cells = computeFootprintCells(group)
      if (cells.size > 0) occupiedFootprints.push([...cells])
    }

    // Only the copied object's reach constrains the area: the objects already down are staying put
    // whatever their materials need.
    const obstacles = plateObstaclesFor(plate, [template])
    const offsets = planFillBedCopies({
      bed: obstacles.safeArea,
      blockedCells: obstacles.blockedCells,
      spacingMm: gapFor(plate),
      templateFootprint: [...templateFootprint],
      occupiedFootprints
    })
    if (offsets.length === 0) {
      toast.error(tr('editor.arrange.no-room-copy'))
      return
    }

    // The copies are new instances with no live group. A structure sync rebuilds them; a
    // transform sync would leave them invisible until a later rebuild.
    updatePlates((plates) => plates.map((entry) => {
      if (entry.index !== activePlateIndex) return entry
      const source = entry.instances.find((instance) => instance.key === template.key)
      if (!source) return entry
      const copies = offsets.map((offset) => {
        const clone = duplicateInstance(source)
        // `duplicateInstance` nudges its copy clear of the source; the planner already decided
        // where this one goes, so place it outright rather than composing with that nudge.
        // Through `placeInstanceAt`, because a copy KEEPS a sheared object's exact matrix (that
        // matrix is what renders and saves, so dropping it would reshape the copy) and the matrix
        // carries the translation `position` only mirrors.
        placeInstanceAt(clone, source.position.x + offset.dx, source.position.y + offset.dy)
        return clone
      })
      return { ...entry, instances: [...entry.instances, ...copies] }
    }), 'structure')
    toast.success(tr('editor.arrange.filled', { count: offsets.length }))
  }, [activePlateIndex, gapFor, groupByKeyRef, plateObstaclesFor, stateRef, updatePlates])

  return { handleArrangeActivePlate, handleArrangeAllPlates, handleFillBedWithCopies }
}

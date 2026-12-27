/**
 * Measures the footprints of models on ANY plate, for Arrange all plates.
 *
 * Only the plate being viewed has its models in the scene (a plate switch disposes the previous
 * plate's groups), so a model on another plate is built off screen with the editor's own instance
 * builder, measured, and disposed again: one model's geometry is held at a time. The mesh parsing
 * behind the builder already runs in the parse workers and its geometry cache.
 *
 * Every footprint comes from `footprintCellSteps`, the one rasterizer `computeFootprintCells` also
 * drains, so a model measures the same here as it does for Auto-arrange on its own plate. The work
 * pauses for a paint at frame cadence, so a project with many or heavy models does not freeze the
 * page, and at every pause the caller can stop it.
 */
import * as THREE from 'three'
import { footprintCellSteps, printableMeshBox } from '../editorGeometry'
import type { TurnedFootprint } from './arrange'
import { settleBuiltObject } from './bedRest'
import type { InstanceGroupBuilder } from './editorInstanceGroup'
import type { EditorInstance } from './editorModel'
import { holdsExactShape } from './editorObjectPose'
import { createPaintPacer } from './paintPacer'
import { disposeObject3D } from './threeMfScene'
import { turnedFootprints, turnedFootprintsPaced } from './turnedFootprints'

export interface MeasuredFootprint {
  /** Footprint cell keys where the model stands, in its plate's coordinates. */
  cells: number[]
  /** The footprints it would have turned, when turning is allowed. Lazy for a model in the scene. */
  turned?: () => readonly TurnedFootprint[]
  /** How far its printed geometry rises above the bed, in mm. */
  height: number
}

interface MeasureOptions {
  /** The groups in the scene, by instance key: the viewed plate's models. Used as they are. */
  liveGroups: ReadonlyMap<string, THREE.Object3D>
  /**
   * Builds a model that is not in the scene, bare: only its printed meshes count here. The built
   * group is disposed here.
   */
  buildInstanceGroup: InstanceGroupBuilder
  /** Whether turned footprints are wanted (the user's "turn models that do not fit" preference). */
  turnsModels: boolean
  /** Called after every model, with how many have been measured. */
  onMeasured?: (count: number) => void
  /** Asked at every pause. Once it answers true, measuring stops there. */
  isStopped?: () => boolean
  /** Waits for a paint. Injectable so a test does not wait for animation frames. */
  paint?: () => Promise<void>
}

/** Thrown out of a pause to leave the rasterizing, however deep it is. Never leaves this module. */
class MeasuringStopped extends Error {}

/** Rasterize a group's footprint, pausing between steps when a paint is due. */
async function pacedFootprintCells(group: THREE.Object3D, pace: () => Promise<void>): Promise<Set<number>> {
  const steps = footprintCellSteps(group)
  let step = steps.next()
  while (!step.done) {
    await pace()
    step = steps.next()
  }
  return step.value
}

/** How far the printed geometry rises above the bed. */
function printedHeight(group: THREE.Object3D): number {
  const box = printableMeshBox(group)
  return box.isEmpty() ? 0 : Math.max(0, box.max.z)
}

/**
 * Measure the given models, in order. A model that cannot be built (its geometry failed to load)
 * is left out of the result, and the caller leaves it where it is. Null when it was stopped.
 */
export async function measurePlateFootprints(
  instances: readonly EditorInstance[],
  options: MeasureOptions
): Promise<Map<string, MeasuredFootprint> | null> {
  try {
    return await measureEach(instances, options)
  } catch (error) {
    if (error instanceof MeasuringStopped) return null
    throw error
  }
}

/** The measuring itself, left by {@link MeasuringStopped} at the first pause after a stop. */
async function measureEach(
  instances: readonly EditorInstance[],
  options: MeasureOptions
): Promise<Map<string, MeasuredFootprint>> {
  const paintPause = createPaintPacer(options.paint)
  const pace = async (): Promise<void> => {
    await paintPause()
    if (options.isStopped?.()) throw new MeasuringStopped()
  }
  const measured = new Map<string, MeasuredFootprint>()

  for (const [index, instance] of instances.entries()) {
    options.onMeasured?.(index)
    await pace()
    const live = options.liveGroups.get(instance.key)
    if (live) {
      measured.set(instance.key, {
        cells: [...await pacedFootprintCells(live, pace)],
        // Measured only if the packer needs it, exactly as Auto-arrange does for the viewed plate.
        ...(options.turnsModels ? { turned: () => turnedFootprints(instance, live) } : {}),
        height: printedHeight(live)
      })
      continue
    }

    let built: THREE.Group | null = null
    try {
      built = await options.buildInstanceGroup(instance, { measureOnly: true })
      await pace()
      if (!built) continue
      // As the scene does when it builds a model, so a height is what stands above the bed.
      if (!holdsExactShape(built)) settleBuiltObject(built, instance.source.kind === 'object')
      const cells = [...await pacedFootprintCells(built, pace)]
      // Measured now, because the group is gone by the time the packer runs.
      const turned = options.turnsModels
        ? await turnedFootprintsPaced(instance, built, (group) => pacedFootprintCells(group, pace))
        : null
      measured.set(instance.key, {
        cells,
        ...(turned ? { turned: () => turned } : {}),
        height: printedHeight(built)
      })
    } catch (error) {
      if (error instanceof MeasuringStopped) throw error
      console.warn('[editor] could not measure a model for arranging', { key: instance.key, error })
    } finally {
      if (built) disposeObject3D(built)
    }
  }
  return measured
}

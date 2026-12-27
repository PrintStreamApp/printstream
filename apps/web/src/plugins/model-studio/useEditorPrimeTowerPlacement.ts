/**
 * Puts each plate's prime tower somewhere it can print, without being asked.
 *
 * A project states a corner for its tower long before it has one: the tower only appears with the
 * second material, and nothing has checked that corner against its size by then. As in BambuStudio
 * (`GLCanvas3D::reload_scene`), a tower that first appears goes beside the models, and one that
 * changes size comes back onto the bed. A tower the project opened with, or one the user dragged,
 * keeps its place until its size changes. None of this is an undo step.
 */
import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type * as THREE from 'three'
import { printableMeshBox } from './editorGeometry'
import type { EditorPlate, EditorState } from './lib/editorModel'
import { computeEditorPrimeTowerHeight, shouldShowEditorPrimeTower } from './lib/editorPrimeTowerHeight'
import { estimatedTowerSize } from './lib/primeTower'
import { nextTowerPlacement, type TowerCorner, type TowerRecord } from './lib/primeTowerPlacement'

interface PrimeTowerPlacementOptions {
  state: EditorState | null
  activePlateIndex: number
  projectFilamentCount: number
  bakedPlates?: ReadonlyArray<{ index: number; filaments: ReadonlyArray<{ id: number }> }>
  /** Materials painted on in the saved file, once they have been read. */
  sourcePaintByMesh?: ReadonlyMap<string, ReadonlySet<number>>
  printerModel: string | null
  /** Whether the viewed plate's models are all in the scene and can be measured. */
  isActivePlateBuilt: boolean
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  /** Plates whose models are still loading, which only look empty. */
  pendingScenePlatesRef: MutableRefObject<Set<number>>
  setState: Dispatch<SetStateAction<EditorState | null>>
  /** Tell background work that the plates changed. */
  noteProjectChange: () => void
}

/** The corners of every model's box, or null while one of them is not in the scene yet. */
function modelCorners(plate: EditorPlate, groups: ReadonlyMap<string, THREE.Group>): TowerCorner[] | null {
  const corners: TowerCorner[] = []
  for (const instance of plate.instances) {
    const group = groups.get(instance.key)
    if (!group) return null
    const box = printableMeshBox(group, false)
    if (box.isEmpty()) continue
    const { min, max } = box
    corners.push({ x: min.x, y: min.y }, { x: max.x, y: min.y }, { x: max.x, y: max.y }, { x: min.x, y: max.y })
  }
  return corners
}

/** Keep every plate's prime tower on the bed as materials, models and settings change. */
export function useEditorPrimeTowerPlacement(options: PrimeTowerPlacementOptions): void {
  const {
    state,
    activePlateIndex,
    projectFilamentCount,
    bakedPlates,
    sourcePaintByMesh,
    printerModel,
    isActivePlateBuilt,
    groupByKeyRef,
    pendingScenePlatesRef,
    setState,
    noteProjectChange
  } = options
  const recordsRef = useRef(new Map<number, TowerRecord>())

  useEffect(() => {
    // No materials means they are not known yet, not that the tower is gone.
    if (!state || projectFilamentCount === 0) return

    const corners = new Map<number, TowerCorner>()
    for (const plate of state.plates) {
      const tower = plate.primeTower
      if (!tower || pendingScenePlatesRef.current.has(plate.plateId)) continue

      const isViewed = plate.index === activePlateIndex
      const models = isViewed && isActivePlateBuilt ? modelCorners(plate, groupByKeyRef.current) : null
      // The viewed plate gets its answer once it is built, when its models can be measured.
      if (isViewed && !models) continue

      const height = models ? computeEditorPrimeTowerHeight(state, groupByKeyRef.current, plate.index, bakedPlates, sourcePaintByMesh) : 0
      const { record, corner } = nextTowerPlacement({
        previous: recordsRef.current.get(plate.plateId),
        isShown: plate.instances.length > 0 && shouldShowEditorPrimeTower(tower, projectFilamentCount),
        materialCount: projectFilamentCount,
        corner: { x: tower.x, y: tower.y },
        size: estimatedTowerSize(tower, projectFilamentCount, height || undefined),
        // Saved paint decides how tall a tower is, and it can arrive after the models do.
        isMeasured: models !== null && (sourcePaintByMesh !== undefined || !plate.instances.some((instance) => instance.source.kind === 'object')),
        models,
        bed: plate.bed,
        printerModel
      })
      recordsRef.current.set(plate.plateId, record)
      if (corner) corners.set(plate.plateId, corner)
    }
    if (corners.size === 0) return

    noteProjectChange()
    setState((current) => current && {
      ...current,
      plates: current.plates.map((plate) => {
        const corner = corners.get(plate.plateId)
        return plate.primeTower && corner ? { ...plate, primeTower: { ...plate.primeTower, ...corner } } : plate
      })
    })
  }, [state, activePlateIndex, projectFilamentCount, bakedPlates, sourcePaintByMesh, printerModel, isActivePlateBuilt,
    groupByKeyRef, pendingScenePlatesRef, setState, noteProjectChange])
}

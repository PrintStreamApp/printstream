/**
 * Owns the editor's Arrange all plates gesture: BambuStudio's "Arrange all objects".
 *
 * Decides which plates and models take part, measures the footprints (`plateFootprintMeasure.ts`
 * builds the plates that are not being viewed off screen), asks `lib/arrangeAllPlates.ts` how to
 * spread the models, and hands ONE structure edit to `updatePlates`, so the whole operation is one
 * undo step. It takes a while, and the page stays live: if the project or the viewed plate changes
 * meanwhile, or the user cancels, the work stops at its next pause and nothing is moved. The
 * project's revision counter says whether it changed, because a drag, a turn and most other edits
 * write into the records in place and leave every object identity as it was.
 *
 * What takes part, as in BambuStudio's `ArrangeJob::prepare_all`:
 * - Locked plates do not, and are left exactly as they are.
 * - A plate whose own print sequence differs from the project's does not, and is named to the user.
 * - A model that is not printable does not. Studio parks it beside the plates; the editor has no
 *   place off a plate, so it stays where it is, nothing is put on top of it, and it keeps its plate
 *   from being removed.
 *
 * No scene objects or listeners are owned here.
 */
import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import * as THREE from 'three'
import {
  arrangeAllPlatesSteps,
  MAX_ARRANGED_PLATES,
  placedFootprintCorners,
  type PlateArrangeItem,
  type PlateArrangeRules,
  type PlateArrangement
} from './lib/arrangeAllPlates'
import { applyPlateArrangement } from './lib/arrangeAllPlatesApply'
import { arrangeItemMaterials, type ArrangeMaterialSources } from './lib/arrangeItemMaterials'
import type { InstanceGroupBuilder } from './lib/editorInstanceGroup'
import { appendEmptyPlate, mintPlateId, type EditorInstance, type EditorPlate, type EditorState } from './lib/editorModel'
import { editorFilamentNozzleMap, editorInstanceNozzles } from './lib/editorNozzleReach'
import { createPaintPacer } from './lib/paintPacer'
import { measurePlateFootprints, type MeasuredFootprint } from './lib/plateFootprintMeasure'
import type { PlateObstacleTower } from './lib/plateObstacles'
import { platesWithChangedContent } from './lib/plateContentChange'
import { arrangeGap } from './lib/arrangeGap'
import { platePackingRoom } from './lib/platePackingRoom'
import { shouldShowEditorPrimeTower } from './lib/editorPrimeTowerHeight'
import { estimateWipeTowerFootprint, wipeTowerBrim } from './lib/primeTower'
import { showRunProgressToast, type RunProgressToast } from './lib/runProgressToast'
import { towerBesideModels, type TowerSize } from './lib/primeTowerPlacement'
import { byObjectGap } from './lib/printHeadClearance'
import { toast } from '../../lib/toast'
import { formatList, tr } from '../../localization/i18n'

/**
 * The print height the scene sizes a tower for when nothing on the plate changes material, however
 * low the models are (`useEditorPrimeTowerSync`). A tower is never planned for less.
 */
const LEAST_TOWER_HEIGHT_MM = 30

export interface EditorAllPlatesArrangeOptions {
  activePlateIndex: number
  stateRef: MutableRefObject<EditorState | null>
  /** Moves with every change to the project (`useEditorHistory`). A result is dropped once it has. */
  projectRevisionRef: MutableRefObject<number>
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  primeTowerObjRef: MutableRefObject<THREE.Object3D | null>
  /**
   * The opened file's index. A plate's filament-to-nozzle assignments are baked per source plate,
   * so the nozzle reach of a model is read for the plate it may land on, not for the viewed one.
   * Its filament types also back the project materials where those only carry a product name.
   */
  sourceIndex: {
    plates: ReadonlyArray<{ index: number; filaments: ReadonlyArray<{ id: number; nozzleId?: number | null }> }>
    projectFilaments: ReadonlyArray<{ id: number; filamentType: string | null }>
  } | null | undefined
  printerModel: string | null
  /** The user's own gap between models in mm; 0 leaves it to the editor. */
  spacing: number
  turnsModels: boolean
  updatePlates: (updater: (plates: EditorPlate[]) => EditorPlate[], kind?: 'structure' | 'transform') => void
  /** Builds a model that is not in the scene, to measure it. */
  buildInstanceGroup: InstanceGroupBuilder
  /** Plates whose models have not loaded yet. Nothing is arranged while there are any. */
  pendingScenePlatesRef: MutableRefObject<ReadonlySet<number>>
  projectFilamentCountRef: MutableRefObject<number>
  /** The project's own print sequence, which a plate may override. */
  projectPrintsByObject: boolean
  /** What the rules about sharing a plate need to know about the project's materials. */
  projectMaterials: ArrangeMaterialSources['projectMaterials']
  sourcePaintByMesh: ArrangeMaterialSources['sourcePaintByMesh']
  processSettings: ArrangeMaterialSources['processSettings']
  setActivePlateIndex: Dispatch<SetStateAction<number>>
  setSelectedKey: Dispatch<SetStateAction<string | null>>
  /**
   * The strip's queue of plates whose thumbnail no longer shows what is on them. Only the viewed
   * plate redraws its own, so every other plate the arrangement changes is queued here.
   */
  setStaleEmbeddedPlates: Dispatch<SetStateAction<ReadonlySet<number>>>
}

/** Whether a plate prints in another sequence than the project, which is why Studio skips it. */
function hasOwnPrintSequence(plate: EditorPlate, projectPrintsByObject: boolean): boolean {
  return plate.printSequence != null && (plate.printSequence === 'by object') !== projectPrintsByObject
}

/** Tell the user what the arrangement could not do. Silence means everything was arranged. */
function reportOutcome(arrangement: PlateArrangement, skippedPlates: readonly EditorPlate[]): void {
  if (skippedPlates.length > 0) {
    toast.show({
      tone: 'warning',
      message: tr('editor.arrange.all-plates-skipped', {
        count: skippedPlates.length,
        plates: formatList(skippedPlates.map((plate) => String(plate.index)))
      })
    })
  }
  if (arrangement.unplaced.length > 0) {
    toast.error(tr('editor.arrange.all-plates-unplaced', { count: arrangement.unplaced.length }))
  } else if (arrangement.placements.size > 0) {
    toast.success(tr('editor.arrange.all-plates-done'))
  }
}

/** One run of the gesture, from the click to its outcome. */
interface ArrangeRun {
  /** The project and the viewed plate it was started on. */
  revision: number
  viewedIndex: number
  isCancelled: boolean
  progress: RunProgressToast
}

/** Return the history-aware Arrange all plates gesture. */
export function useEditorAllPlatesArrange(options: EditorAllPlatesArrangeOptions) {
  // Read through a ref: the gesture awaits, and must see the values of the moment it resumes.
  const optionsRef = useRef(options)
  optionsRef.current = options
  const runRef = useRef<ArrangeRun | null>(null)
  useEffect(() => () => {
    // Closing the editor is no outcome to report, so the run ends without a word.
    runRef.current?.progress.close()
    runRef.current = null
  }, [])

  /**
   * Set up the arrangement of measured footprints, as steps the caller runs with pauses between
   * the plates. The steps read the live groups behind lazily turned footprints, so their result
   * only stands if the viewed plate was the same throughout.
   */
  const planArrangement = useCallback((
    state: EditorState,
    takingPart: readonly EditorPlate[],
    measured: ReadonlyMap<string, MeasuredFootprint>,
    newPlateIds: readonly number[]
  ): Generator<void, PlateArrangement, void> => {
    const current = optionsRef.current
    const { plates } = state
    const materialSources: ArrangeMaterialSources = {
      state,
      projectMaterials: current.projectMaterials,
      sourceFilaments: current.sourceIndex?.projectFilaments ?? [],
      sourcePaintByMesh: current.sourcePaintByMesh,
      processSettings: current.processSettings
    }

    // The models with a footprint, and the plate records to pack them onto. Every new plate is
    // alike, so one record stands for all of them.
    const instanceByKey = new Map<string, EditorInstance>()
    const items: PlateArrangeItem[] = []
    for (const plate of takingPart) {
      for (const instance of plate.instances) {
        const footprint = instance.printable ? measured.get(instance.key) : undefined
        if (!footprint || footprint.cells.length === 0) continue
        instanceByKey.set(instance.key, instance)
        items.push({
          key: instance.key,
          home: plate.plateId,
          cells: footprint.cells,
          ...(footprint.turned ? { turned: footprint.turned } : {}),
          materials: arrangeItemMaterials(instance, materialSources)
        })
      }
    }
    const existingById = new Map(plates.map((plate) => [plate.plateId, plate]))
    const newPlate = appendEmptyPlate(plates, 0)[plates.length]!
    const plateFor = (plateId: number): EditorPlate => existingById.get(plateId) ?? newPlate

    /** The models that take no part: they stay on their plate and hold their place there. */
    const stayingOn = (plateId: number): EditorInstance[] =>
      (existingById.get(plateId)?.instances ?? []).filter((instance) => !instanceByKey.has(instance.key))
    const stayingCells = (plateId: number): number[][] =>
      stayingOn(plateId).map((instance) => measured.get(instance.key)?.cells ?? [])

    const tallest = (keys: Iterable<string>): number =>
      Math.max(0, ...[...keys].map((key) => measured.get(key)?.height ?? 0))

    /**
     * A tower's size and brim on a plate that ends up with these models and the ones staying on it,
     * estimated the way the scene sizes one. From the tallest model, which never comes out smaller
     * than the tower drawn later. The viewed plate's drawn tower is no guide: it was sized for the
     * models there now.
     */
    const towerSizeFor = (plateId: number, keys: readonly string[]): TowerSize | null => {
      const tower = plateFor(plateId).primeTower
      const filamentCount = current.projectFilamentCountRef.current
      if (!tower || !shouldShowEditorPrimeTower(tower, filamentCount)) return null
      const height = Math.max(LEAST_TOWER_HEIGHT_MM, tallest([...keys, ...stayingOn(plateId).map((instance) => instance.key)]))
      return {
        ...estimateWipeTowerFootprint(tower.sizing, tower.width, filamentCount, height),
        brim: wipeTowerBrim(tower.sizing, height)
      }
    }

    /** Where a plate's tower stands now, at the size these models need, for packing around it. */
    const standingTower = (plateId: number, keys: readonly string[]): PlateObstacleTower | null => {
      const tower = plateFor(plateId).primeTower
      const size = towerSizeFor(plateId, keys)
      if (!tower || !size) return null
      return { centerX: tower.x + size.width / 2, centerY: tower.y + size.depth / 2, ...size }
    }

    const wantedGap = arrangeGap([...instanceByKey.values()], current.processSettings, current.spacing)
    const rules: PlateArrangeRules = {
      // A project that prints one model at a time needs room for the print head between them.
      spacingMm: current.projectPrintsByObject
        ? Math.max(wantedGap, byObjectGap(current.printerModel, tallest(instanceByKey.keys())))
        : wantedGap,
      room: (plateId, offered, towerStays) => {
        const keys = offered.map((item) => item.key)
        // Every model that may end up here must be able to print here, and so must what stays.
        const demanding = [...keys.map((key) => instanceByKey.get(key)!), ...stayingOn(plateId)]
        // Read for THIS plate: the same filament may be on another nozzle on another plate, and a
        // plate added this session has no assignments, so nothing limits its reach.
        const filamentNozzles = editorFilamentNozzleMap(plateFor(plateId), current.sourceIndex?.plates)
        const { safeArea, blockedCells } = platePackingRoom(
          plateFor(plateId),
          demanding.map((instance) => editorInstanceNozzles(instance, filamentNozzles)),
          towerStays ? standingTower(plateId, keys) : null
        )
        return { bed: safeArea, blockedCells }
      },
      hasMovableTower: (plateId) => towerSizeFor(plateId, []) != null,
      towerSpot: (plateId, placed, standing) => {
        const size = towerSizeFor(plateId, [...placed.map((entry) => entry.item.key), ...standing.map((item) => item.key)])
        if (!size) return null
        // The tower keeps clear of what holds its place as well as of what was placed.
        const heldCells = [...standing.map((item) => item.cells), ...stayingCells(plateId)]
        const corners = [
          ...placed.flatMap((entry) => placedFootprintCorners(entry.item.cells, entry.move)),
          ...heldCells.flatMap((cells) => placedFootprintCorners(cells, { dx: 0, dy: 0 }))
        ]
        return towerBesideModels(corners, size, plateFor(plateId).bed, current.printerModel)
      }
    }

    return arrangeAllPlatesSteps({
      plates: takingPart.map((plate) => ({
        id: plate.plateId,
        staying: stayingOn(plate.plateId).length,
        stayingCells: stayingCells(plate.plateId),
        permanent: plate.index === 1
      })),
      items,
      newPlateIds
    }, rules)
  }, [])

  /** Put a finished arrangement into the project as one undo step, and show the plate the user was on. */
  const applyArrangement = useCallback((state: EditorState, arrangement: PlateArrangement): void => {
    const now = optionsRef.current
    if (arrangement.placements.size === 0 && arrangement.emptied.length === 0) return

    // If the viewed plate was given up, the one now in its position is shown.
    const arranged = applyPlateArrangement(state.plates, arrangement)
    const viewedPlateId = state.plates.find((plate) => plate.index === now.activePlateIndex)?.plateId
    const viewedIndex = arranged.find((plate) => plate.plateId === viewedPlateId)?.index
      ?? Math.min(now.activePlateIndex, arranged.length)
    now.updatePlates((latest) => applyPlateArrangement(latest, arrangement), 'structure')
    // A selected model may have left the viewed plate.
    now.setSelectedKey(null)
    now.setActivePlateIndex(viewedIndex)
    const outOfView = platesWithChangedContent(state, { ...state, plates: arranged })
      .filter((plateId) => plateId !== viewedPlateId)
    now.setStaleEmbeddedPlates((pending) => new Set([...pending, ...outOfView]))
  }, [])

  /**
   * Measure, plan and apply one run. Returns without moving anything as soon as the run is stopped,
   * which `isStopped` reports at every pause.
   */
  const arrangePlates = useCallback(async (run: ArrangeRun, isStopped: () => boolean, work: {
    takingPart: readonly EditorPlate[]
    skippedPlates: readonly EditorPlate[]
  }): Promise<void> => {
    const start = optionsRef.current
    const state = start.stateRef.current!
    // A model that is not printed stays, and is measured so that nothing is put on top of it.
    const models = work.takingPart.flatMap((plate) => plate.instances)
    const measured = await measurePlateFootprints(models, {
      liveGroups: start.groupByKeyRef.current,
      buildInstanceGroup: start.buildInstanceGroup,
      turnsModels: start.turnsModels,
      onMeasured: (count) => run.progress.report({ fraction: count / models.length }),
      isStopped
    })
    if (!measured || isStopped()) return

    // A model that could not be measured cannot be kept clear of, so nothing is moved at all
    // rather than risk another model landing on it.
    if (models.some((model) => !measured.has(model.key))) {
      toast.error(tr('editor.viewport.geometry-load-failed'))
      return
    }

    // Minted before the updater runs, so a replayed update cannot mint a plate a second identity.
    const newPlateIds = Array.from({ length: Math.max(0, MAX_ARRANGED_PLATES - state.plates.length) }, mintPlateId)
    // Packing a plate is quick, but a big project has many, so the page paints between them. How
    // many plates it takes is not known beforehand, so this part has no bar.
    run.progress.report({ fraction: null })
    const steps = planArrangement(state, work.takingPart, measured, newPlateIds)
    const pace = createPaintPacer()
    let step = steps.next()
    while (!step.done) {
      await pace()
      if (isStopped()) return
      step = steps.next()
    }

    applyArrangement(state, step.value)
    reportOutcome(step.value, work.skippedPlates)
  }, [applyArrangement, planArrangement])

  /**
   * Arrange every plate that takes part, opening and removing plates as needed. Models that fit
   * nowhere stay where they are and are reported.
   */
  const arrangeEveryPlate = useCallback(async () => {
    const start = optionsRef.current
    const plates = start.stateRef.current?.plates
    if (!plates) return
    if (runRef.current) {
      runRef.current.progress.reveal()
      toast.info(tr('editor.arrange.all-plates-running'))
      return
    }

    // A plate still loading looks empty. Arranging onto it would keep its own models from ever
    // being filled in, so nothing is arranged until every plate is there.
    if (start.pendingScenePlatesRef.current.size > 0) {
      toast.error(tr('editor.arrange.all-plates-loading'))
      return
    }

    const unlocked = plates.filter((plate) => !plate.locked)
    const takingPart = unlocked.filter((plate) => !hasOwnPrintSequence(plate, start.projectPrintsByObject))
    const skippedPlates = unlocked.filter((plate) => hasOwnPrintSequence(plate, start.projectPrintsByObject))
    if (!takingPart.some((plate) => plate.instances.some((instance) => instance.printable))) {
      toast.error(tr('editor.arrange.all-plates-nothing'))
      return
    }

    const run: ArrangeRun = {
      revision: start.projectRevisionRef.current,
      viewedIndex: start.activePlateIndex,
      isCancelled: false,
      progress: showRunProgressToast(tr('editor.arrange.all-plates-working'), () => {
        // A new run may start at once, while this one is still on its way to its next pause.
        run.isCancelled = true
        if (runRef.current === run) runRef.current = null
        toast.info(tr('editor.arrange.all-plates-cancelled'))
      })
    }
    runRef.current = run

    // The footprints describe the project as it was. Any change to it makes them the wrong ones, and
    // so does a plate switch, because the live groups belong to the plate that was viewed.
    const isOutdated = (): boolean => {
      const latest = optionsRef.current
      return latest.projectRevisionRef.current !== run.revision || latest.activePlateIndex !== run.viewedIndex
    }
    let wasInterrupted = false
    const isStopped = (): boolean => {
      const isCurrent = runRef.current === run && !run.isCancelled
      if (isCurrent && isOutdated()) wasInterrupted = true
      return !isCurrent || wasInterrupted
    }

    try {
      await arrangePlates(run, isStopped, { takingPart, skippedPlates })
      if (wasInterrupted) toast.error(tr('editor.arrange.all-plates-interrupted'))
    } finally {
      run.progress.close()
      if (runRef.current === run) runRef.current = null
    }
  }, [arrangePlates])

  /** The gesture for a click handler: it reports its own outcome, so nothing awaits it. */
  const handleArrangeAllPlates = useCallback(() => { void arrangeEveryPlate() }, [arrangeEveryPlate])

  return { handleArrangeAllPlates }
}

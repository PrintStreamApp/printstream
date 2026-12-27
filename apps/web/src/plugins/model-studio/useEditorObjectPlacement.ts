/**
 * Owns the editor's object placement actions over the live Three.js scene.
 *
 * The editor session still owns history, scene persistence, thumbnail capture, and selected refs.
 * Every multi-object gesture records one checkpoint and writes each member back in selection order.
 * Alignment may deliberately lift an object; resting remains an explicit caller choice.
 */
import { tr } from '../../localization/i18n'
import { useCallback, type MutableRefObject } from 'react'
import * as THREE from 'three'
import { MODEL_UNIT_MILLIMETRES, type ConvertibleModelUnit } from '@printstream/shared/three-mf'
import {
  alignOffsets,
  distributeOffsets,
  minimumMembersFor,
  type AlignDistributeOperation,
  type AlignMember
} from './lib/alignDistribute'
import {
  printableMeshBox,
  restObjectOnBed,
  scaleGroupAboutPoint
} from './editorGeometry'
import type { AutoOrientOptions } from './lib/autoOrient'
import { isSunken, settleMovedObject, settleReshapedObject } from './lib/bedRest'
import type { EditorInstance, EditorState } from './lib/editorModel'
import { printableRectangle } from './lib/printVolumeFit'
import { useEditorAutoOrient } from './useEditorAutoOrient'
import { toast } from '../../lib/toast'

interface ObjectPlacementOptions {
  selectedKey: string | null
  selectedKeyRef: MutableRefObject<string | null>
  allSelectedKeysRef: MutableRefObject<() => string[]>
  activePlateIndex: number
  stateRef: MutableRefObject<EditorState | null>
  /** Moves with every change to the project, for Auto-orient to drop an outdated answer. */
  projectRevisionRef: MutableRefObject<number>
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  recordHistory: () => void
  writeBackGroupTransform: (group: THREE.Object3D) => void
  syncSelectedTransform: (group: THREE.Object3D) => void
  regenerateActivePlateThumbnail: () => void
  /**
   * The Auto-orient settings for one object (its overhang threshold, the printer's fan side).
   * Omitted, BambuStudio's defaults apply. Must be stable.
   */
  autoOrientOptionsFor?: (key: string) => AutoOrientOptions
  /** The nozzles a model prints with, for how far Scale to print volume may go. Must be stable. */
  instanceNozzlesRef?: MutableRefObject<(instance: EditorInstance) => Set<number>>
  /** How high every nozzle of the printer can print, where that is lower than the plate's height. */
  nozzlePrintHeight?: number | null
}

/** Return the selected object and selection placement gestures for this mounted editor session. */
export function useEditorObjectPlacement({
  selectedKey,
  selectedKeyRef,
  allSelectedKeysRef,
  activePlateIndex,
  stateRef,
  projectRevisionRef,
  groupByKeyRef,
  recordHistory,
  writeBackGroupTransform,
  syncSelectedTransform,
  regenerateActivePlateThumbnail,
  autoOrientOptionsFor,
  instanceNozzlesRef,
  nozzlePrintHeight = null
}: ObjectPlacementOptions) {
  const handleDropToBed = useCallback(() => {
    if (!selectedKey) return
    const group = groupByKeyRef.current.get(selectedKey)
    if (!group) return
    // Measured with `printableMeshBox`, like every other resting path (the gizmo drop, lay-flat,
    // align), NOT a raw `Box3.setFromObject`: that counted the viewport aids.
    // A brim-ear marker sits at world z=0, so its box floor was already 0 and Drop to bed did
    // nothing at all on any object carrying an ear; a helper volume hanging below the body made it
    // LIFT the object off the plate instead.
    if (printableMeshBox(group).isEmpty()) return
    recordHistory()
    restObjectOnBed(group)
    writeBackGroupTransform(group)
    syncSelectedTransform(group)
    regenerateActivePlateThumbnail()
  }, [selectedKey, groupByKeyRef, recordHistory, writeBackGroupTransform, syncSelectedTransform, regenerateActivePlateThumbnail])


  /**
   * Apply a mutation to the objects with these keys as ONE undo step, in the order given.
   *
   * The keyed form of {@link mutateSelection}, for an action that decided its objects earlier than
   * it applies to them (Auto-orient scores in a worker, and the selection may have moved on).
   */
  const mutateGroups = useCallback((
    keys: ReadonlyArray<string>,
    mutate: (group: THREE.Group, key: string) => void,
    options: { restOnBed?: boolean } = {}
  ) => {
    if (keys.length === 0) return
    recordHistory()
    for (const key of keys) {
      const group = groupByKeyRef.current.get(key)
      if (!group) continue
      mutate(group, key)
      if (options.restOnBed) restObjectOnBed(group)
      writeBackGroupTransform(group)
    }
    const primary = selectedKeyRef.current ? groupByKeyRef.current.get(selectedKeyRef.current) : null
    if (primary) syncSelectedTransform(primary)
    regenerateActivePlateThumbnail()
  }, [selectedKeyRef, groupByKeyRef, recordHistory, writeBackGroupTransform, syncSelectedTransform, regenerateActivePlateThumbnail])

  /**
   * Apply a mutation to EVERY selected object as ONE undo step.
   *
   * For an action that treats each object by itself; {@link changeSelection} changes them as one
   * body. Resting on the bed is the CALLER's choice here rather than automatic: an action that
   * moves a body in Z deliberately (Align top, Align front-back centre) would be undone on the
   * spot by a re-floor, which is exactly what routing it through `changeSelection` would do.
   *
   * `mutate` receives each group as the scene holds it, and runs in selection order with
   * the primary first. It must not add or remove instances: structural edits belong in
   * `updatePlates`, which records its own history.
   */
  const mutateSelection = useCallback((
    mutate: (group: THREE.Group, key: string) => void,
    options: { restOnBed?: boolean } = {}
  ) => {
    mutateGroups(allSelectedKeysRef.current(), mutate, options)
  }, [allSelectedKeysRef, mutateGroups])

  /**
   * Change the whole selection as one body and one undo step: `change` gets every selected group at
   * once, the primary first. Afterwards each is put back on the bed where it has to be, which
   * depends on what was done to it (`lib/bedRest.ts`).
   */
  const changeSelection = useCallback((kind: 'move' | 'reshape', change: (groups: THREE.Group[]) => void) => {
    const groups = allSelectedKeysRef.current().flatMap((key) => groupByKeyRef.current.get(key) ?? [])
    if (groups.length === 0) return
    recordHistory()
    const sunken = groups.map(isSunken)
    change(groups)
    for (const [index, group] of groups.entries()) {
      if (kind === 'move') settleMovedObject(group)
      else settleReshapedObject(group, sunken[index]!)
      writeBackGroupTransform(group)
    }
    syncSelectedTransform(groups[0]!)
    regenerateActivePlateThumbnail()
  }, [allSelectedKeysRef, groupByKeyRef, recordHistory, writeBackGroupTransform, syncSelectedTransform, regenerateActivePlateThumbnail])

  const handleAutoOrient = useEditorAutoOrient({
    allSelectedKeysRef,
    activePlateIndex,
    stateRef,
    projectRevisionRef,
    groupByKeyRef,
    mutateGroups,
    autoOrientOptionsFor
  })

  /**
   * BambuStudio's "Convert from inch" / "Convert from meter" (`ModelObject::convert_units`,
   * `Model.cpp:1868`): a CAD export whose author worked in another unit arrives 25.4x or 1000x too
   * small, which is not an error anywhere, just a model the user has to notice. Applied to every
   * selected object, as Studio's does (it iterates the whole selection's object indexes).
   *
   * TWO DELIBERATE DIVERGENCES.
   *
   * We scale the instance's TRANSFORM where Studio rewrites the mesh's vertices
   * (`scale_geometry_after_creation`). The rendered result and the baked file agree either way, and
   * a transform edit is undoable and keeps paint on the facets it was painted on; rewriting the
   * geometry would have to stage a replacement import and lose them.
   *
   * We also grow each object IN PLACE rather than multiplying its offset by the same factor as
   * Studio does. Studio can afford to fling the object away because `convert_unit` immediately
   * removes and re-loads it through `load_model_objects`, which places it again; we have no such
   * reload, so the equivalent behaviour is to keep it where the user can see it.
   *
   * Studio's inverse items ("Restore to inch"/"Restore to meter") are deliberately not offered: it
   * gates them on each volume's `source.is_converted_from_inches`, a provenance flag we do not
   * carry, and an always-available inverse would let a user shrink an unconverted model 25.4x with
   * nothing to warn them. Undo is our exact inverse.
   */
  const handleConvertUnits = useCallback((unit: ConvertibleModelUnit) => {
    const factor = MODEL_UNIT_MILLIMETRES[unit]
    if (!factor || factor === 1) return
    mutateSelection((group) => { scaleGroupAboutPoint(group, factor) })
  }, [mutateSelection])

  /**
   * BambuStudio's Align/Distribute (`GLGizmoAlignment.cpp`), applied to the object selection.
   *
   * The arithmetic lives in `lib/alignDistribute.ts`; this only measures each member and applies
   * what comes back. Measurement is the world PRINTABLE box, the same one resting and the
   * placement warnings use, so an object lines up by the geometry that actually prints rather than
   * by its local origin (which is wherever the file's exporter left it) or by a helper volume
   * hanging off its side.
   *
   * Deliberately NOT routed through `changeSelection`: that drops every floating object back on
   * the bed, which would silently undo Align top and Align top-bottom
   * centre the instant they ran. Z alignment lifts bodies off the plate on purpose here, exactly
   * as Studio's does; `Drop to bed` is how a user puts them back.
   */
  const applyAlignDistribute = useCallback((operation: AlignDistributeOperation) => {
    const keys = allSelectedKeysRef.current()
    const members: AlignMember[] = []
    for (const key of keys) {
      const group = groupByKeyRef.current.get(key)
      if (!group) continue
      const box = printableMeshBox(group)
      if (box.isEmpty()) continue
      members.push({ key, min: box.min[operation.axis], max: box.max[operation.axis] })
    }
    if (members.length < minimumMembersFor(operation)) return
    const offsets = operation.mode ? alignOffsets(members, operation.mode) : distributeOffsets(members)
    if (offsets.size === 0) return
    mutateSelection((group, key) => {
      const delta = offsets.get(key)
      if (delta) group.position[operation.axis] += delta
    })
  }, [allSelectedKeysRef, groupByKeyRef, mutateSelection])

  /**
   * BambuStudio's "Scale to print volume" (`Selection::scale_to_fit_print_volume`,
   * `Selection.cpp:1576`): grow or shrink the selection by ONE uniform factor so it fits the
   * machine, then land it on the plate.
   *
   * The factor is Studio's: `min(sx, sy, sz)` over the print volume divided by the selection's
   * combined box, with its 0.02mm pad on X and Y only (`:1659-1667`). HEIGHT IS PART OF IT --
   * dropping `sz` is what makes a "scale to print volume" that produces a model taller than the
   * printer, which is why the bed's `maxZ` had to be plumbed through the scene before this could
   * be written honestly. A bed that states no height REFUSES rather than fitting XY and calling it
   * done: the answer would be wrong in exactly the direction the user cannot see.
   *
   * The plate is not all usable: `lib/printVolumeFit.ts` leaves out an area the printer cannot
   * print in and what the models' nozzles cannot reach. The selection is centred in what is left,
   * matching Studio's re-centre after the scale, and every member moves by the same factor about
   * that one point so a multi-selection keeps its relative layout.
   */
  const handleScaleToPrintVolume = useCallback(() => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    if (!plate) return
    if (plate.bed.maxZ == null) {
      toast.error(tr('editor.arrange.no-printer-height'))
      return
    }
    const keys = allSelectedKeysRef.current()
    const box = new THREE.Box3()
    for (const key of keys) {
      const group = groupByKeyRef.current.get(key)
      if (!group) continue
      const groupBox = printableMeshBox(group)
      if (!groupBox.isEmpty()) box.union(groupBox)
    }
    if (box.isEmpty()) return

    const room = printableRectangle(plate, plate.instances
      .filter((instance) => keys.includes(instance.key))
      .map((instance) => instanceNozzlesRef?.current(instance) ?? new Set<number>()))
    const size = box.getSize(new THREE.Vector3())
    // Studio's pad, and its axes: 1/100th of a mm on both XY sides, nothing on Z.
    const factor = Math.min(
      (room.maxX - room.minX) / (size.x + 0.02),
      (room.maxY - room.minY) / (size.y + 0.02),
      Math.min(plate.bed.maxZ, nozzlePrintHeight ?? Infinity) / size.z
    )
    // Studio aborts on `s <= 0.0 || s == 1.0` rather than writing a no-op transform.
    if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return

    // Studio scales the selection JOINTLY about its own centre and then translates the whole thing
    // onto the print volume's centre. So each member's new centre is that centre plus its own
    // offset from the selection centre, scaled: pinning every member to one point instead would
    // stack a multi-selection into a single pile.
    const selectionCentre = box.getCenter(new THREE.Vector3())
    const roomCentre = { x: (room.minX + room.maxX) / 2, y: (room.minY + room.maxY) / 2 }
    mutateSelection((group) => {
      const centre = printableMeshBox(group).getCenter(new THREE.Vector3())
      scaleGroupAboutPoint(group, factor, {
        x: roomCentre.x + (centre.x - selectionCentre.x) * factor,
        y: roomCentre.y + (centre.y - selectionCentre.y) * factor
      })
    })
  }, [activePlateIndex, stateRef, allSelectedKeysRef, groupByKeyRef, instanceNozzlesRef, mutateSelection, nozzlePrintHeight])

  /** Nudge every selected instance together on the bed (multi-select aware). */
  const nudgeSelection = useCallback((dx: number, dy: number) => {
    mutateSelection((group) => {
      group.position.x += dx
      group.position.y += dy
    })
  }, [mutateSelection])

  /**
   * Centre the selection on the active plate: BambuStudio's "Center" (`Selection::center`), which
   * moves the WHOLE selection by one delta computed from its combined bounding box, so the objects
   * keep their relative layout. Centring each object on its own would stack them all on one spot,
   * which is why this is a selection-level action rather than a per-object one repeated N times.
   *
   * The delta is measured from the rendered FOOTPRINT, never by assigning the plate centre to
   * `position`: that field is the transform's translation (the object's local origin) and a Bambu
   * mesh routinely carries plate coordinates in its vertices, so assigning there displaces the
   * model by its whole origin-to-centroid offset, the same trap the single-object 3MF export hit.
   * Z is untouched: centring is a bed-plane operation, and resting is `Drop to bed`'s job.
   */
  const centerSelectionOnPlate = useCallback(() => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    if (!plate) return
    const box = new THREE.Box3()
    for (const key of allSelectedKeysRef.current()) {
      const group = groupByKeyRef.current.get(key)
      if (!group) continue
      const groupBox = printableMeshBox(group)
      if (!groupBox.isEmpty()) box.union(groupBox)
    }
    if (box.isEmpty()) return
    const center = box.getCenter(new THREE.Vector3())
    nudgeSelection(
      (plate.bed.minX + plate.bed.maxX) / 2 - center.x,
      (plate.bed.minY + plate.bed.maxY) / 2 - center.y
    )
  }, [activePlateIndex, stateRef, allSelectedKeysRef, groupByKeyRef, nudgeSelection])

  return {
    handleDropToBed,
    changeSelection,
    handleAutoOrient,
    handleConvertUnits,
    applyAlignDistribute,
    handleScaleToPrintVolume,
    nudgeSelection,
    centerSelectionOnPlate
  }
}

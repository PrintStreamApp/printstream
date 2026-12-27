/**
 * Owns the editor's manual object and part transforms: the number fields and the keys.
 *
 * A selected part is moved along the bed's axes and turned and scaled along its object's, like
 * BambuStudio's fields, and its placement goes through the shared part callback; a body
 * or whole-object selection falls through to the instance transform. Objects are turned, scaled and
 * mirrored about the middle of the selection, like the gizmo does, through
 * `lib/editorObjectPose.ts`, which keeps their shape. History, scene persistence, and thumbnail
 * ownership stay with the editor session.
 *
 * WHAT A FIELD MEANS follows BambuStudio. For one object it is the value the object gets. For
 * several there is no one value, so the fields act on all of them as one body: a position is where
 * the middle of the selection goes, a size how big the selection gets, and a rotation or scale is
 * applied on top of what each object has (the fields then show 0 and 100 again).
 */
import { useCallback, type MutableRefObject } from 'react'
import * as THREE from 'three'
import { plateDeltaToPartLocal } from './editorGeometry'
import {
  holdsExactShape,
  mirrorObjects,
  resetObjectScale,
  scaleAlong,
  scaleObjects,
  selectionBox,
  setObjectRotation,
  setObjectScale,
  shownRotation,
  sizeAlong,
  turnObjects,
  type ScaleCoordinates
} from './lib/editorObjectPose'
import { findPartNode, partCentreOnPlate, partPose, partSizeMm, placePart, withPartCentreKept, type PartPose } from './lib/partNodes'
import type { PartChange } from './lib/partHostRest'
import type { PartRef } from './lib/selectionModel'

const BED_UP = new THREE.Vector3(0, 0, 1)
const NO_SCALE = new THREE.Vector3(1, 1, 1)

type Axis = 'x' | 'y' | 'z'
const ALL_AXES: readonly Axis[] = ['x', 'y', 'z']

/**
 * Whether a typed number is the one the field already shows, at the two decimals it shows. Typing it
 * again, or a decimal point after it, is not an edit, and the hidden digits must survive it.
 */
function isAsShown(typed: number, current: number): boolean {
  return Math.round(typed * 100) === Math.round(current * 100)
}

interface ManualTransformOptions {
  selectedKeyRef: MutableRefObject<string | null>
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  gizmoPartRef: MutableRefObject<PartRef | null>
  uniformScale: boolean
  /** Along which axes one whole object is scaled. Several always scale along the bed's. */
  scaleCoordinates: ScaleCoordinates
  recordHistory: () => void
  writeBackPart: (part: THREE.Object3D) => void
  /** Called before a part changes; what it returns puts the part's object back on the bed. */
  watchPartHost: (part: THREE.Object3D, change: PartChange) => () => void
  syncSelectedTransform: (part: THREE.Object3D) => void
  regenerateActivePlateThumbnail: () => void
  /** The selected objects' groups, the primary one first. */
  selectedGroups: () => THREE.Group[]
  /** Change the whole selection as one undo step and settle it on the bed (`useEditorObjectPlacement`). */
  changeSelection: (kind: 'move' | 'reshape', change: (groups: THREE.Group[]) => void) => void
  nudgeSelection: (dx: number, dy: number) => void
}

/** Return manual-field and keyboard callbacks while reading the live selected scene object. */
export function useEditorManualTransforms({
  selectedKeyRef,
  groupByKeyRef,
  gizmoPartRef,
  uniformScale,
  scaleCoordinates,
  recordHistory,
  writeBackPart,
  watchPartHost,
  syncSelectedTransform,
  regenerateActivePlateThumbnail,
  selectedGroups,
  changeSelection,
  nudgeSelection
}: ManualTransformOptions) {
  /** Find the currently selected part without confusing an added part with a baked volume. */
  const selectedPartObject = useCallback((): THREE.Object3D | null => {
    const key = selectedKeyRef.current
    const group = key ? groupByKeyRef.current.get(key) : null
    if (!group) return null
    const gizmo = gizmoPartRef.current
    if (!gizmo) return null
    const member = gizmo.member
    // The body is the object's geometry, so its placement belongs to the instance.
    if (member.kind === 'body') return group
    return findPartNode(group, member)
  }, [gizmoPartRef, groupByKeyRef, selectedKeyRef])

  /**
   * Persist one part placement; return false when the object transform must handle it.
   *
   * @param change whether the part is moved, or turned and scaled, which decides how its object settles
   * @param isUnchanged whether the part already shows what was typed, which is no edit
   * @param keepsCentre whether the change is made about the middle of the part
   */
  const mutateSelectedPart = useCallback((
    change: PartChange,
    mutate: (trs: PartPose) => void,
    { isUnchanged, keepsCentre = false }: { isUnchanged?: (trs: PartPose) => boolean; keepsCentre?: boolean } = {}
  ): boolean => {
    if (gizmoPartRef.current?.member.kind === 'body') return false
    const part = selectedPartObject()
    if (!part) return false
    const pose = partPose(part)
    const before = partPose(part)
    if (!pose || !before) return true
    if (isUnchanged?.(pose)) return true

    recordHistory()
    const settleHost = watchPartHost(part, change)
    mutate(pose)
    placePart(part, keepsCentre ? withPartCentreKept(part, before, pose) : pose)
    writeBackPart(part)
    settleHost()
    syncSelectedTransform(part)
    regenerateActivePlateThumbnail()
    return true
  }, [gizmoPartRef, recordHistory, regenerateActivePlateThumbnail, selectedPartObject,
    syncSelectedTransform, watchPartHost, writeBackPart])

  /** Move the selected part by a distance along the bed's axes. Returns false without one. */
  const movePartOnPlate = useCallback((delta: THREE.Vector3): boolean => {
    const rotor = selectedPartObject()?.parent
    rotor?.updateWorldMatrix(true, false)
    // A part's placement is inside its object, which may be turned and scaled.
    const local = rotor ? plateDeltaToPartLocal(rotor.matrixWorld, delta.x, delta.y, delta.z) : delta
    return mutateSelectedPart('move', ({ position }) => { position.add(local) })
  }, [mutateSelectedPart, selectedPartObject])

  /** Move the one selected object, or the middle of several, to this coordinate. */
  const applyManualPosition = useCallback((axis: Axis, value: number) => {
    if (!Number.isFinite(value)) return
    const isBody = gizmoPartRef.current?.member.kind === 'body'
    const part = isBody ? null : selectedPartObject()
    if (part) {
      // A part shows where its middle is on the plate, as in BambuStudio.
      const current = partCentreOnPlate(part)?.[axis]
      if (current === undefined || isAsShown(value, current)) return
      const delta = new THREE.Vector3()
      delta[axis] = value - current
      movePartOnPlate(delta)
      return
    }

    const groups = selectedGroups()
    const [only] = groups
    if (!only) return
    const current = groups.length === 1 ? only.position[axis] : selectionBox(groups).getCenter(new THREE.Vector3())[axis]
    if (isAsShown(value, current)) return
    changeSelection('move', (selected) => {
      for (const group of selected) {
        // Set outright for one object, so that the field shows what was typed and no rounding of it.
        group.position[axis] = groups.length === 1 ? value : group.position[axis] + value - current
      }
    })
  }, [changeSelection, gizmoPartRef, movePartOnPlate, selectedGroups, selectedPartObject])

  /** Turn the one selected object to this angle, or several by it. */
  const applyManualRotation = useCallback((axis: Axis, degrees: number) => {
    if (!Number.isFinite(degrees)) return
    const angle = THREE.MathUtils.degToRad(degrees)
    if (mutateSelectedPart('reshape', ({ rotation }) => { rotation[axis] = angle }, {
      isUnchanged: ({ rotation }) => isAsShown(degrees, THREE.MathUtils.radToDeg(rotation[axis])),
      keepsCentre: true
    })) return

    const groups = selectedGroups()
    const [only] = groups
    if (!only) return
    if (groups.length > 1) {
      if (isAsShown(degrees, 0)) return
      const about = new THREE.Vector3()
      about[axis] = 1
      changeSelection('reshape', (selected) => turnObjects(selected, new THREE.Quaternion().setFromAxisAngle(about, angle)))
      return
    }
    const rotation = shownRotation(only)
    if (isAsShown(degrees, THREE.MathUtils.radToDeg(rotation[axis]))) return
    rotation[axis] = angle
    changeSelection('reshape', () => setObjectRotation(only, rotation))
  }, [changeSelection, mutateSelectedPart, selectedGroups])

  /**
   * Scale the selected objects until the typed axis shows this factor. With the uniform lock every
   * axis gets the same one, which evens out an earlier uneven scale, as in BambuStudio.
   */
  const scaleSelectionTo = useCallback((axis: Axis, factor: number) => {
    const groups = selectedGroups()
    const [only] = groups
    if (!only) return
    const axes = uniformScale ? ALL_AXES : [axis]
    // Several objects have no scale in common, so the factor goes on top of what each has.
    const wanted = groups.length === 1 ? scaleAlong(only, scaleCoordinates) : new THREE.Vector3(1, 1, 1)
    if (axes.every((each) => isAsShown(factor * 100, wanted[each] * 100))) return
    for (const each of axes) wanted[each] = factor
    changeSelection('reshape', (selected) => {
      if (groups.length === 1) setObjectScale(only, wanted, scaleCoordinates)
      else scaleObjects(selected, wanted)
    })
  }, [changeSelection, scaleCoordinates, selectedGroups, uniformScale])

  /** Scale to this percentage along one axis, or along all of them with the uniform lock on. */
  const applyManualScale = useCallback((axis: Axis, percent: number) => {
    if (!Number.isFinite(percent) || percent <= 0) return
    const factor = percent / 100
    const axes = uniformScale ? ALL_AXES : [axis]
    if (mutateSelectedPart('reshape', ({ scale }) => { for (const each of axes) scale[each] = factor }, {
      isUnchanged: ({ scale }) => axes.every((each) => isAsShown(percent, scale[each] * 100)),
      keepsCentre: true
    })) return
    scaleSelectionTo(axis, factor)
  }, [mutateSelectedPart, scaleSelectionTo, uniformScale])

  /** Scale until the selection measures this many mm along one axis. */
  const applyManualSize = useCallback((axis: Axis, millimetres: number) => {
    if (!Number.isFinite(millimetres) || millimetres <= 0) return
    const part = gizmoPartRef.current?.member.kind === 'body' ? null : selectedPartObject()
    if (part) {
      const current = partSizeMm(part)?.[axis] ?? 0
      if (!(current > 0) || isAsShown(millimetres, current)) return
      const axes = uniformScale ? ALL_AXES : [axis]
      mutateSelectedPart('reshape', ({ scale }) => {
        const factor = Math.abs(scale[axis]) * millimetres / current
        // A mirrored part stays mirrored.
        for (const each of axes) scale[each] = Math.sign(scale[each]) * factor
      }, { keepsCentre: true })
      return
    }

    const groups = selectedGroups()
    const [only] = groups
    if (!only) return
    const isSingle = groups.length === 1
    const size = isSingle ? sizeAlong(only, scaleCoordinates) : selectionBox(groups).getSize(new THREE.Vector3())
    if (!(size[axis] > 0) || isAsShown(millimetres, size[axis])) return
    const shown = isSingle ? scaleAlong(only, scaleCoordinates)[axis] : 1
    scaleSelectionTo(axis, shown * millimetres / size[axis])
  }, [gizmoPartRef, mutateSelectedPart, scaleCoordinates, scaleSelectionTo, selectedGroups, selectedPartObject, uniformScale])

  /** Arrow keys move parts in their object-local frame, but whole objects in plate coordinates. */
  const nudgeTransform = useCallback((dx: number, dy: number) => {
    if (gizmoPartRef.current?.member.kind !== 'body' && selectedPartObject() && movePartOnPlate(new THREE.Vector3(dx, dy, 0))) return
    nudgeSelection(dx, dy)
  }, [gizmoPartRef, movePartOnPlate, nudgeSelection, selectedPartObject])

  /** Rotate the selected part when present, otherwise turn the selected objects on the bed. */
  const rotateTransformZ = useCallback((radians: number) => {
    if (mutateSelectedPart('reshape', ({ rotation }) => { rotation.z += radians }, { keepsCentre: true })) return
    changeSelection('reshape', (groups) => turnObjects(groups, new THREE.Quaternion().setFromAxisAngle(BED_UP, radians)))
  }, [changeSelection, mutateSelectedPart])

  /** Mirror the selected objects as one body along one of the bed's axes. */
  const mirrorSelection = useCallback((axis: Axis) => {
    changeSelection('reshape', (groups) => mirrorObjects(groups, axis))
  }, [changeSelection])

  /** Put the selected object upright again, its middle where it was. */
  const resetRotation = useCallback(() => {
    changeSelection('reshape', (groups) => { for (const group of groups) setObjectRotation(group, new THREE.Euler()) })
  }, [changeSelection])

  /** Take the scale off the selected object, its middle where it was. */
  const resetScale = useCallback(() => {
    changeSelection('reshape', (groups) => { for (const group of groups) resetObjectScale(group) })
  }, [changeSelection])

  /** The scale panel's reset: the part the gizmo holds, or else the whole selected objects. */
  const resetShownScale = useCallback(() => {
    if (mutateSelectedPart('reshape', ({ scale }) => { scale.copy(NO_SCALE) }, {
      isUnchanged: ({ scale }) => scale.equals(NO_SCALE),
      keepsCentre: true
    })) return
    const isOriginal = (group: THREE.Group): boolean => !holdsExactShape(group) && group.scale.equals(NO_SCALE)
    if (!selectedGroups().every(isOriginal)) resetScale()
  }, [mutateSelectedPart, resetScale, selectedGroups])

  return {
    applyManualPosition,
    applyManualRotation,
    applyManualScale,
    applyManualSize,
    nudgeTransform,
    rotateTransformZ,
    mirrorSelection,
    resetRotation,
    resetScale,
    resetShownScale
  }
}

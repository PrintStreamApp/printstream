/**
 * Owns one viewport multi-selection transform from gizmo press to release.
 * Every frame derives member poses from the press snapshot, and release rests and writes back
 * each member before reseating the pivot for the next gesture. `editorTransformInteraction`
 * owns the history checkpoint and guide/readout updates; `useEditorScene` owns scene disposal.
 */
import * as THREE from 'three'
import { isSunken, settleMovedObject, settleReshapedObject } from './bedRest'
import {
  limitScaleFactors,
  poseObjectFrom,
  readObjectPose,
  scaleChange,
  selectionBox,
  sizeAlong,
  type ObjectPose,
  type ScaleCoordinates
} from './editorObjectPose'
import { ownBox } from './objectExtents'
import { seatSelectionPivot } from './selectionPivot'
import {
  isUnchangedDelta,
  selectionDeltaFromProxy,
  selectionDeltaMatrix,
  type MultiTransformMode,
  type SelectionDelta,
  type SelectionProxyPose
} from './multiSelectionTransform'

interface DragMember {
  group: THREE.Group
  start: ObjectPose
  /** Sunk into the bed at the press, so a turn or a scale leaves it sunk. */
  wasSunken: boolean
}

interface DragSnapshot {
  pivot: THREE.Vector3
  proxyStart: SelectionProxyPose
  members: DragMember[]
  /** What a scale needs to know about the selection as it was pressed. */
  scale: ScaleStart
}

interface ScaleStart {
  coordinates: ScaleCoordinates
  size: THREE.Vector3
  /** The middle of the side opposite each axis handle, which stays put while scaling one side. */
  oppositeSides: Record<'x' | 'y' | 'z', THREE.Vector3>
}

interface MultiSelectionDragContext {
  proxy: THREE.Group
  selectedKeys: () => readonly string[]
  groupFor: (key: string) => THREE.Group | null
  writeBack: (group: THREE.Group) => void
  /** Along which axes one object is scaled. Several are always scaled along the bed's. */
  scaleCoordinates?: () => ScaleCoordinates
  /** Whether the side opposite the dragged handle stays where it is (Ctrl, as in Bambu Studio). */
  isSingleSided?: () => boolean
}

function proxyPose(proxy: THREE.Object3D): SelectionProxyPose {
  return { position: proxy.position.clone(), quaternion: proxy.quaternion.clone(), scale: proxy.scale.clone() }
}

/** Read what a scale of these objects starts from. */
function readScaleStart(groups: readonly THREE.Group[], wanted: ScaleCoordinates): ScaleStart {
  const [only] = groups
  const own = wanted === 'object' && groups.length === 1 ? only : undefined
  const box = own ? ownBox(own) : selectionBox(groups)
  const shape = own ? readObjectPose(own).shape : null

  const middle = box.getCenter(new THREE.Vector3())
  /** The middle of the box's low side along an axis. The gizmo's handles stand on the high sides. */
  const lowSide = (axis: 'x' | 'y' | 'z'): THREE.Vector3 => {
    const side = middle.clone()
    side[axis] = box.min[axis]
    return shape && own ? side.applyMatrix4(shape).add(own.position) : side
  }
  return {
    coordinates: own ? 'object' : 'world',
    size: own ? sizeAlong(own, 'object') : box.getSize(new THREE.Vector3()),
    oppositeSides: { x: lowSide('x'), y: lowSide('y'), z: lowSide('z') }
  }
}

/** The axis a scale changes when it changes only one: the dragged handle's. */
function onlyScaledAxis(factors: THREE.Vector3): 'x' | 'y' | 'z' | null {
  const changed = (['x', 'y', 'z'] as const).filter((axis) => factors[axis] !== 1)
  return changed.length === 1 ? changed[0]! : null
}

/** Create the viewport's per-mount multi-selection drag controller. */
export function createEditorMultiSelectionDrag(context: MultiSelectionDragContext) {
  const { proxy, selectedKeys, groupFor, writeBack } = context
  let snapshot: DragSnapshot | null = null

  const selectedGroups = (): THREE.Group[] =>
    selectedKeys().flatMap((key) => groupFor(key) ?? [])

  /** Re-seat after either a gizmo drag or a body drag of the selected members. */
  function reseatPivot(mode: MultiTransformMode): void {
    seatSelectionPivot(proxy, selectedGroups(), mode, context.scaleCoordinates?.())
  }

  /** Scale every member from the press. Dragging a handle past the pivot changes nothing further. */
  function applyScale(from: DragSnapshot, factors: THREE.Vector3): void {
    if (Math.min(...factors.toArray()) <= 0) return
    const { coordinates, size, oppositeSides } = from.scale
    const limited = limitScaleFactors(factors, size)
    const axis = context.isSingleSided?.() ? onlyScaledAxis(limited) : null
    const pivot = axis ? oppositeSides[axis] : from.pivot
    for (const { group, start } of from.members) {
      if (coordinates === 'object') poseObjectFrom(group, start, scaleChange(limited, pivot, start.shape))
      else poseObjectFrom(group, start, scaleChange(limited, pivot), limited)
    }
  }

  return {
    /** Take one press snapshot. It only reads, so a press that never moves changes nothing. */
    begin(): void {
      snapshot = null
      const groups = selectedGroups()
      if (groups.length === 0) return
      snapshot = {
        pivot: proxy.position.clone(),
        proxyStart: proxyPose(proxy),
        members: groups.map((group) => ({ group, start: readObjectPose(group), wasSunken: isSunken(group) })),
        scale: readScaleStart(groups, context.scaleCoordinates?.() ?? 'world')
      }
    },

    /** Return the press pivot for guides, or null outside a multi-selection drag. */
    pivot(): THREE.Vector3 | null {
      return snapshot?.pivot ?? null
    },

    /** Whether a drag is going on that has not changed anything yet. */
    isUnmoved(): boolean {
      return snapshot !== null && isUnchangedDelta(selectionDeltaFromProxy(proxyPose(proxy), snapshot.proxyStart))
    },

    /** Apply the proxy's current delta to every member from its original pose. */
    apply(mode: MultiTransformMode): SelectionDelta | null {
      if (!snapshot) return null
      const delta = selectionDeltaFromProxy(proxyPose(proxy), snapshot.proxyStart)
      if (mode === 'scale') applyScale(snapshot, delta.scale)
      const change = selectionDeltaMatrix(mode, delta, snapshot.pivot)
      for (const { group, start, wasSunken } of snapshot.members) {
        if (mode === 'translate') group.position.copy(start.position).applyMatrix4(change)
        if (mode === 'rotate') poseObjectFrom(group, start, change)
        if (mode === 'scale') settleReshapedObject(group, wasSunken)
        writeBack(group)
      }
      return delta
    },

    /** Finish member writeback and prepare a clean proxy for the next drag. */
    finish(mode: MultiTransformMode): void {
      if (!snapshot) return
      for (const { group, wasSunken } of snapshot.members) {
        if (mode === 'translate') settleMovedObject(group)
        else settleReshapedObject(group, wasSunken)
        writeBack(group)
      }
      reseatPivot(mode)
      snapshot = null
    },

    reseatPivot,

    /** Release references during viewport teardown. */
    reset(): void {
      snapshot = null
    }
  }
}

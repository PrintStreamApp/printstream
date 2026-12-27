/**
 * Where the transform gizmo stands for a selection and which way its axes point.
 *
 * The gizmo is attached to a proxy, never to an object. Move and Scale stand at the middle of the
 * selection's box and Rotate at the middle of the sphere around it, as in BambuStudio. The proxy
 * faces like the bed, or like the model while one object is scaled along its own axes.
 */
import * as THREE from 'three'
import { objectAxes, selectionBox, turnPivot, type ScaleCoordinates } from './editorObjectPose'
import type { MultiTransformMode } from './multiSelectionTransform'

/** The point a selection is moved, scaled or turned about. Null without printed geometry. */
export function selectionPivot(groups: readonly THREE.Object3D[], mode: MultiTransformMode): THREE.Vector3 | null {
  if (mode === 'rotate') return turnPivot(groups)
  const box = selectionBox(groups)
  return box.isEmpty() ? null : box.getCenter(new THREE.Vector3())
}

/** Put the proxy at the selection's pivot, unscaled. Without geometry it stands at the first object's origin. */
export function seatSelectionPivot(
  proxy: THREE.Object3D,
  groups: readonly THREE.Object3D[],
  mode: MultiTransformMode,
  coordinates: ScaleCoordinates = 'world'
): void {
  const seat = selectionPivot(groups, mode) ?? groups[0]?.position
  if (seat) proxy.position.copy(seat)
  const own = mode === 'scale' && coordinates === 'object' && groups.length === 1 ? groups[0] : undefined
  if (own) proxy.quaternion.copy(objectAxes(own))
  else proxy.quaternion.identity()
  proxy.scale.set(1, 1, 1)
}

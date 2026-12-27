/** Where a rotate gesture should turn the view when something on the plate is selected. */
import * as THREE from 'three'

/**
 * The centre of the selected objects, as in BambuStudio (`_get_camera_orbit_target`), or null when
 * there is no selection to turn around.
 *
 * Also null when that centre is out of view. Someone zoomed in on another model is looking at that
 * one, and turning around a point off screen would swing it out of sight.
 */
export function selectionOrbitPivot(
  camera: THREE.Camera,
  selectedGroups: readonly THREE.Object3D[]
): THREE.Vector3 | null {
  const box = new THREE.Box3()
  for (const group of selectedGroups) box.expandByObject(group)
  if (box.isEmpty()) return null

  const center = box.getCenter(new THREE.Vector3())
  camera.updateMatrixWorld(true)
  const onScreen = center.clone().project(camera)
  const isInView = Math.abs(onScreen.x) <= 1 && Math.abs(onScreen.y) <= 1 && Math.abs(onScreen.z) <= 1
  return isInView ? center : null
}

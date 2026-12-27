/**
 * Owns the editor viewport's view-preset and default-framing policy.
 *
 * The camera rig in viewportCamera.ts owns animation and orbit pivot behavior. This adapter
 * supplies the editor's live bed centre, home direction, and reset semantics to that rig.
 */
import * as THREE from 'three'
import type { OrbitControls } from 'three-stdlib'
import type { ViewportCameraRig } from './viewportCamera'
import { VIEW_PRESET_CONFIG, type ViewPreset } from './viewCube'

export interface EditorViewFramingOptions {
  camera: THREE.PerspectiveCamera
  orbit: Pick<OrbitControls, 'target' | 'update'>
  rig: Pick<ViewportCameraRig, 'swingTo' | 'cancel'>
  getBedCenter: () => { x: number; y: number }
  getViewDistance: () => number
  planeZ: number
  homeDirection: THREE.Vector3
}

/**
 * Return stable callbacks for a mounted viewport. A preset click resets framing, while a
 * Shift click retains the exact current pivot and distance. Home framing cancels a swing first
 * so its next animation frame cannot overwrite a resize or plate-switch reframe.
 */
export function createEditorViewFraming(options: EditorViewFramingOptions) {
  const {
    camera, orbit, rig, getBedCenter, getViewDistance, planeZ, homeDirection
  } = options

  const applyViewDirection = (
    direction: { x: number; y: number; z: number },
    { reframe }: { reframe: boolean } = { reframe: true }
  ) => {
    // A Shift click preserves pan and zoom. Re-grounding its pivot would change the orbit radius.
    const center = getBedCenter()
    rig.swingTo({
      direction,
      ...(reframe
        ? { target: new THREE.Vector3(center.x, center.y, planeZ), distance: getViewDistance() }
        : {})
    })
  }

  const applyViewPreset = (preset: ViewPreset) => {
    // OrbitControls measures polar angle from camera.up, so keep world Z across every preset.
    applyViewDirection(VIEW_PRESET_CONFIG[preset].direction)
  }

  const frameDefaultView = () => {
    rig.cancel()
    const center = getBedCenter()
    const target = new THREE.Vector3(center.x, center.y, planeZ)
    const distance = getViewDistance()
    camera.up.set(0, 0, 1)
    camera.position.set(
      target.x + distance * homeDirection.x,
      target.y + distance * homeDirection.y,
      target.z + distance * homeDirection.z
    )
    camera.lookAt(target)
    orbit.target.copy(target)
    orbit.update()
  }

  /**
   * BambuStudio's Z key (`GLCanvas3D::zoom_to_fit`): swing to the home view, framing the selection
   * when there is one and the whole bed when there is none.
   *
   * @param box the selection's box in world coordinates; null or empty for the bed
   */
  const fitView = (box: THREE.Box3 | null) => {
    if (!box || box.isEmpty()) {
      const center = getBedCenter()
      rig.swingTo({ direction: homeDirection, target: new THREE.Vector3(center.x, center.y, planeZ), distance: getViewDistance() })
      return
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    rig.swingTo({ direction: homeDirection, target: sphere.center, distance: distanceToFit(camera, sphere.radius) })
  }

  return { applyViewDirection, applyViewPreset, frameDefaultView, fitView }
}

/** Room left around a framed selection, as a share of its size. */
const FIT_MARGIN = 1.15

/**
 * How far from its middle the camera must be for a ball of this radius to fill the view, along
 * the narrower of the two directions, with a margin. Never closer than the camera can draw.
 */
export function distanceToFit(camera: THREE.PerspectiveCamera, radius: number): number {
  const halfHeight = THREE.MathUtils.degToRad(camera.fov) / 2
  const halfWidth = Math.atan(Math.tan(halfHeight) * camera.aspect)
  const distance = radius * FIT_MARGIN / Math.sin(Math.min(halfHeight, halfWidth))
  return Math.max(distance, camera.near * 2)
}

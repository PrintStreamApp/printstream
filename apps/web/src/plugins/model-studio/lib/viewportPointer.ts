/**
 * Applies the device's pointer preferences to a 3D view, and pans it with Shift and the wheel, which
 * is how a touchpad moves the view without buttons. Follows BambuStudio's mouse settings and its
 * `GLCanvas3D::on_mouse_wheel`.
 *
 * Works in front of OrbitControls rather than replacing it: each gesture sets the controls' own
 * speeds just before they read them.
 */
import * as THREE from 'three'
import type { OrbitControls } from 'three-stdlib'
import type { RotationSpeed, ViewportPointerPreferences } from '../../../lib/viewportPointerPreferences'

/** BambuStudio turns 0.2, 0.4 and 0.8 degrees per pixel. Normal is the speed this editor always had. */
const ROTATE_SPEED: Readonly<Record<RotationSpeed, number>> = { slow: 0.5, normal: 1, fast: 2 }

/** What one line and one page of wheel travel count for, in pixels, when a browser reports those units. */
const WHEEL_LINE_PX = 16
const WHEEL_PAGE_PX = 400

/** The preview can switch to a flat view; the editor is always in perspective. */
type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera

type PannedControls = Pick<OrbitControls, 'enabled' | 'target' | 'rotateSpeed' | 'zoomSpeed' | 'zoomToCursor' | 'update' | 'dispatchEvent'>

/**
 * @param getPreferences read when a gesture starts, so a changed setting needs no new listeners
 * @returns removes the listeners
 */
export function installViewportPointer(
  element: HTMLElement,
  controls: PannedControls,
  camera: ViewCamera,
  getPreferences: () => ViewportPointerPreferences
): () => void {
  const zoomSpeed = Math.abs(controls.zoomSpeed)

  const onPointerDown = () => { controls.rotateSpeed = ROTATE_SPEED[getPreferences().rotationSpeed] }

  // Capture, so this runs before the controls zoom.
  const onWheel = (event: WheelEvent) => {
    if (!controls.enabled) return
    // Ctrl and the wheel is a touchpad pinch, which stays a zoom whatever else is held.
    if (event.shiftKey && !event.ctrlKey) {
      event.preventDefault()
      event.stopImmediatePropagation()
      panByWheel(event, element, controls, camera)
      return
    }
    const { reversesWheel, zoomsToPointer } = getPreferences()
    controls.zoomSpeed = reversesWheel ? -zoomSpeed : zoomSpeed
    controls.zoomToCursor = zoomsToPointer
  }

  // The sign is for the wheel alone: a pinch reads the same speed, and has to keep following the fingers.
  const afterWheel = () => { controls.zoomSpeed = zoomSpeed }

  element.addEventListener('pointerdown', onPointerDown, true)
  element.addEventListener('wheel', onWheel, { capture: true, passive: false })
  element.addEventListener('wheel', afterWheel)
  return () => {
    element.removeEventListener('pointerdown', onPointerDown, true)
    element.removeEventListener('wheel', onWheel, true)
    element.removeEventListener('wheel', afterWheel)
  }
}

/** How many mm of the scene the view shows from top to bottom, at the distance of `target`. */
function visibleHeight(camera: ViewCamera, target: THREE.Vector3): number {
  if (camera instanceof THREE.OrthographicCamera) return (camera.top - camera.bottom) / camera.zoom
  return 2 * camera.position.distanceTo(target) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
}

function panByWheel(event: WheelEvent, element: HTMLElement, controls: PannedControls, camera: ViewCamera): void {
  const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? WHEEL_PAGE_PX : 1
  const right = event.deltaX * unit
  const down = event.deltaY * unit
  if (right === 0 && down === 0) return

  // One pixel of wheel moves what lies at the view's target by one pixel on screen.
  const perPixel = visibleHeight(camera, controls.target) / Math.max(1, element.clientHeight)
  camera.updateMatrixWorld()
  const move = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(right * perPixel)
    .addScaledVector(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1), -down * perPixel)

  // The same events a drag sends, so the view counts as moved by the user.
  controls.dispatchEvent({ type: 'start', target: controls } as never)
  camera.position.add(move)
  controls.target.add(move)
  controls.update()
  controls.dispatchEvent({ type: 'end', target: controls } as never)
}

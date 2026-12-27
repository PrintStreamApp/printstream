/**
 * Resolves cut-connector clicks and hover from the viewport's live scene.
 * Existing markers take precedence over the section and infinite plane so a placed connector
 * remains removable even when its marker covers the surface where it was added.
 */
import * as THREE from 'three'
import { createRemovalHover } from './editorRemovalHover'

export interface CutConnectorTargets {
  plane: THREE.Object3D | null
  section: THREE.Object3D | null
  markers: THREE.Object3D[]
}

export type CutConnectorEdit =
  | { kind: 'add'; worldPoint: THREE.Vector3 }
  | { kind: 'remove'; id: string }

/** The placed connector a click would remove, which wins over the surface behind it. */
function connectorUnderPointer(raycaster: THREE.Raycaster, markers: THREE.Object3D[]): THREE.Object3D | null {
  let node: THREE.Object3D | null = raycaster.intersectObjects(markers, true)[0]?.object ?? null
  while (node && typeof node.userData.connectorId !== 'string') node = node.parent
  return node
}

/** Return true when a marker or cut surface accepted the click; a parallel ray has no target. */
export function pickCutConnectorEdit(raycaster: THREE.Raycaster, targets: CutConnectorTargets): CutConnectorEdit | null {
  const marker = connectorUnderPointer(raycaster, targets.markers)
  if (marker) return { kind: 'remove', id: marker.userData.connectorId as string }

  // A visible section hit is exact, without a separate containment test.
  if (targets.section) {
    const sectionHit = raycaster.intersectObject(targets.section, false)[0]
    if (sectionHit) return { kind: 'add', worldPoint: sectionHit.point.clone() }
  }

  if (!targets.plane) return null
  // The preview quad can be only a few pixels tall. BambuStudio projects onto its infinite
  // plane and lets the edit policy check whether that point lies inside the cut contour.
  targets.plane.updateMatrixWorld()
  const normal = new THREE.Vector3(0, 0, 1).transformDirection(targets.plane.matrixWorld).normalize()
  const origin = new THREE.Vector3().setFromMatrixPosition(targets.plane.matrixWorld)
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin)
  const hit = raycaster.ray.intersectPlane(plane, new THREE.Vector3())
  return hit ? { kind: 'add', worldPoint: hit } : null
}

interface CutConnectorHoverOptions {
  canvas: HTMLCanvasElement
  camera: THREE.Camera
  pointer: THREE.Vector2
  raycaster: THREE.Raycaster
  isActive: () => boolean
  getTargets: () => Pick<CutConnectorTargets, 'section' | 'markers'>
  showHover: (point: THREE.Vector3 | null) => void
  /** What the tip on a placed connector says a click does. */
  removeTip: () => string
}

/**
 * Show what a click would do: the ghost of a new connector on the cut section, or the placed one it
 * would remove. The cursor is cleared when the tool ends. The targets and mode are read on each move because this controller lives for one viewport mount.
 */
export function createCutConnectorHover({
  canvas,
  camera,
  pointer,
  raycaster,
  isActive,
  getTargets,
  showHover,
  removeTip
}: CutConnectorHoverOptions) {
  const removal = createRemovalHover({ canvas, removeTip })
  let cursorShown = false
  const clearCursor = () => {
    removal.clear()
    if (!cursorShown) return
    canvas.style.cursor = ''
    cursorShown = false
  }

  return {
    update: (event: PointerEvent) => {
      if (!isActive()) {
        clearCursor()
        return
      }
      const { section, markers } = getTargets()
      const rect = canvas.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)

      const placed = connectorUnderPointer(raycaster, markers)
      if (placed) {
        showHover(null)
        removal.show(placed)
        cursorShown = false
        return
      }

      removal.clear()
      const hit = section ? raycaster.intersectObject(section, false)[0] : undefined
      showHover(hit ? hit.point.clone() : null)
      canvas.style.cursor = hit ? 'copy' : ''
      cursorShown = hit != null
    },
    /** Forget the hover: an edit rebuilds the markers, the pointer leaves, or the viewport closes. */
    clear: () => {
      showHover(null)
      clearCursor()
    }
  }
}

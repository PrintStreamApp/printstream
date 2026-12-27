/**
 * Finds the brim ear a click would remove and marks it. It asks `pickBrimEarEdit`, the same rule
 * the click follows, so what lights up is always what goes.
 */
import * as THREE from 'three'
import { BRIM_EAR_MARKER_NAME } from '../editorGeometry'
import { pickBrimEarEdit } from './editorObjectPicking'
import { createRemovalHover } from './editorRemovalHover'

interface BrimEarHoverOptions {
  canvas: Pick<HTMLCanvasElement, 'style' | 'title'>
  /** Already aimed at the pointer when `update` runs. */
  raycaster: THREE.Raycaster
  isActive: () => boolean
  getSelectedGroup: () => THREE.Group | null
  removeTip: () => string
}

/** The ear a click would remove, or null when it would add one or do nothing. */
function earUnderPointer(
  raycaster: THREE.Raycaster, group: THREE.Group, meshHit: { point: THREE.Vector3 } | null
): THREE.Object3D | null {
  const edit = pickBrimEarEdit(raycaster, group, meshHit)
  if (edit?.kind !== 'remove') return null
  let found: THREE.Object3D | null = null
  group.traverse((node) => {
    if (node.name === BRIM_EAR_MARKER_NAME && node.userData.brimEarIndex === edit.index) found = node
  })
  return found
}

/** Track the ear under the pointer for one viewport mount. */
export function createBrimEarHover({ canvas, raycaster, isActive, getSelectedGroup, removeTip }: BrimEarHoverOptions) {
  const removal = createRemovalHover({ canvas, removeTip })
  return {
    get visible() { return removal.visible },
    clear: removal.clear,
    /** Returns whether the pointer is on an ear, so the caller hides the ring for a new one. */
    update(meshHit: { point: THREE.Vector3 } | null): boolean {
      const group = isActive() ? getSelectedGroup() : null
      removal.show(group ? earUnderPointer(raycaster, group, meshHit) : null)
      return removal.visible
    }
  }
}

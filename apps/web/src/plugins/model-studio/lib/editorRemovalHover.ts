/**
 * Shows that a click on a placed marker removes it: the marker under the pointer turns solid red,
 * the pointer becomes a hand, and a tip says what the click does. Shared by every tool whose
 * markers are removed by a click (brim ears, cut connectors), so they all say it the same way.
 * Touch has no hover, so those tools' panels say it in words too.
 */
import * as THREE from 'three'

/** A marker the next click removes. */
export const REMOVAL_HOVER_COLOR = 0xe5484d

interface RemovalHoverOptions {
  canvas: Pick<HTMLCanvasElement, 'style' | 'title'>
  /** Read on each hover, so it follows the language. */
  removeTip: () => string
}

/** One tool's removal hover. The tool finds the marker with the rule its click follows. */
export function createRemovalHover({ canvas, removeTip }: RemovalHoverOptions) {
  let hovered: THREE.Object3D | null = null
  let restore: (() => void) | null = null

  const highlight = (marker: THREE.Object3D) => {
    const material = (marker as THREE.Mesh).material as THREE.MeshStandardMaterial
    const before = { color: material.color.getHex(), emissive: material.emissive.getHex(), opacity: material.opacity }
    material.color.setHex(REMOVAL_HOVER_COLOR)
    // A marker can be red already (a connector that cannot be cut), so it is also made to glow.
    material.emissive.setHex(REMOVAL_HOVER_COLOR).multiplyScalar(0.4)
    material.opacity = 1
    return () => {
      material.color.setHex(before.color)
      material.emissive.setHex(before.emissive)
      material.opacity = before.opacity
    }
  }

  const clear = () => {
    if (!hovered) return
    restore?.()
    hovered = null
    restore = null
    canvas.style.cursor = ''
    canvas.title = ''
  }

  return {
    get visible() { return hovered !== null },
    clear,
    /** Mark the marker a click would remove, or none. */
    show(marker: THREE.Object3D | null) {
      if (marker === hovered) return
      clear()
      if (!marker) return
      hovered = marker
      restore = highlight(marker)
      canvas.style.cursor = 'pointer'
      canvas.title = removeTip()
    }
  }
}

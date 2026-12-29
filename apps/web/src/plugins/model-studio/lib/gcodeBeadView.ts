/**
 * What the preview needs from whichever method draws a plate's beads.
 *
 * Two views implement this: `gcodeBeadMeshView.ts` (plain triangles) and `gcodeBeadRecordsView.ts`
 * (compact records, with hidden beads left out). Everything a user can do to the toolpath goes
 * through here, so neither can support something the other does not.
 */
import type * as THREE from 'three'

/** Which beads are on screen: whole layers, except that the last one may stop part way. */
export interface BeadVisibility {
  firstLayer: number
  lastLayer: number
  /** One past the last segment to draw, in the last layer (counted over the whole plate). */
  segmentEnd: number
}

/**
 * Draws one frame of the scene the beads are in, to the canvas.
 *
 * @returns whether the picture is final. False asks for one more frame even if nothing changes: a
 *   heavy plate adds the beads that come into view late in the frame, and where two beads share
 *   exactly the same surface the one drawn later shows. The next frame draws them all in one pass.
 */
export type RenderPreviewFrame = (
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
) => boolean

export interface GcodeBeadView {
  /** The beads, in raw G-code millimetres. Its bounds follow what is visible. */
  object: THREE.Object3D
  /** False for a move too short to draw, which the move slider skips. */
  drawsSegment: (segment: number) => boolean
  setVisible: (visibility: BeadVisibility) => void
  /**
   * Take beads off the screen whatever the sliders show, replacing whatever was hidden before. A
   * hidden bead covers nothing: what is behind it shows. Costs one pass over the segments.
   */
  setHidden: (isHidden: (segment: number) => boolean) => void
  /** Recolour every bead. `colorOf` gives a segment's packed LINEAR 0xRRGGBB (`linearColor`). */
  paint: (colorOf: (segment: number) => number) => void
  /**
   * Put the beads on the graphics chip. Call before the first frame, where it could only fail
   * silently: throws when the plate is larger than the chip can hold.
   */
  attach: (renderer: THREE.WebGLRenderer) => void
  /** Draw one frame; see `RenderPreviewFrame`. */
  renderFrame: RenderPreviewFrame
  dispose: () => void
}

/**
 * Drop an attribute's CPU copy once it is on the graphics chip.
 *
 * Only for data nothing reads again. An attribute that is later rewritten must never be freed:
 * three would upload from a null array and take the render loop down.
 */
export function freeAfterUpload(attribute: THREE.BufferAttribute): void {
  attribute.onUpload(function (this: THREE.BufferAttribute) {
    ;(this as unknown as { array: unknown }).array = null
  } as unknown as () => void)
}

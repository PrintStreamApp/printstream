/**
 * Reading the frame BambuStudio gives a text part, so a text made there is rebuilt where it stood.
 *
 * Studio and this editor lay a text part out differently. Studio's part matrix IS the text's frame:
 * X runs along the reading direction, Y up the letters and Z out of the surface, the origin lies ON
 * the surface, and the mesh is regenerated upright inside that frame, so the angle lives in the
 * matrix (`GLGizmoText::generate_text_tran_in_world`, `GLGizmoText.cpp:1581`). Ours bakes the angle
 * into the vertices and centres the mesh on its own origin. Rebuilding Studio's text by our rule
 * under Studio's matrix therefore turned it twice and lifted it half a thickness.
 *
 * Nothing here changes a saved part by itself. On the first rebuild that is not a drag, the commit
 * (`editorHostedTextCommit.ts`) uses these helpers to express Studio's frame as a placement of our
 * kind, once; from then on the text is ours and every later rebuild follows the ordinary rule. A
 * record cannot carry the difference instead: the save contract refuses a negative `font_index`,
 * which is the only stamp that tells the two apart.
 */
import * as THREE from 'three'
import { suggestUp } from './textSurfaceProjection'

/** How close, in degrees, a recorded angle must be to the matrix's to be shown as recorded. */
const RECORDED_ANGLE_TOLERANCE = 0.01
/** Decimals kept when an angle has to be read from a matrix: enough to hide its arithmetic. */
const ANGLE_DECIMALS = 4

/** Unit Y and Z columns of a matrix: a text frame's up and its outward normal. */
function frameAxes(matrix: THREE.Matrix4): { up: THREE.Vector3; normal: THREE.Vector3 } {
  const x = new THREE.Vector3()
  const up = new THREE.Vector3()
  const normal = new THREE.Vector3()
  matrix.extractBasis(x, up, normal)
  return { up: up.normalize(), normal: normal.normalize() }
}

/**
 * The angle a Studio text frame is turned by about its own normal, in degrees.
 *
 * Studio's `Emboss::calc_up` (`Emboss.cpp:1942`): the angle from the up direction the surface
 * suggests to the frame's own Y, so a frame built as `frame(normal) x Rz(angle)` reads back
 * `angle`. `worldFrame` is the text's matrix on the plate, host included; its position is ignored.
 */
export function studioFrameAngle(worldFrame: THREE.Matrix4): number {
  const { up, normal } = frameAxes(worldFrame)
  const suggested = suggestUp(normal)
  const suggestedUp = new THREE.Vector3(suggested.x, suggested.y, suggested.z)
  const reading = new THREE.Vector3().crossVectors(suggestedUp, normal)
  return THREE.MathUtils.radToDeg(Math.atan2(-up.dot(reading), up.dot(suggestedUp)))
}

/**
 * The angle the panel shows for a Studio text, in degrees.
 *
 * Studio trusts the matrix over the record when it opens a text (`GLGizmoText.cpp:1783`), because
 * a part turned with the ordinary gizmo keeps its old record. The recorded number is kept when the
 * two agree, so an untouched text does not open at -179.99998 one day and 180 the next.
 */
export function studioTextAngle(recordedAngle: number, worldFrame: THREE.Matrix4): number {
  const fromMatrix = studioFrameAngle(worldFrame)
  const apart = Math.abs(((fromMatrix - recordedAngle + 540) % 360) - 180)
  if (apart < RECORDED_ANGLE_TOLERANCE) return recordedAngle
  const factor = 10 ** ANGLE_DECIMALS
  return Math.round(fromMatrix * factor) / factor
}

/** The outward normal of a Studio text frame on the plate. */
export function studioFrameNormal(worldFrame: THREE.Matrix4): THREE.Vector3 {
  return frameAxes(worldFrame).normal
}

/**
 * A flat Studio text's frame as the transform of a mesh built by OUR rule.
 *
 * Our flat mesh carries the panel's whole angle and is centred on its own origin. Studio's frame
 * already carries the angle the text had when it was opened and sits on the surface. So the
 * placement is Studio's frame, moved along its own normal by the seat depth and turned back by the
 * opened angle: an unchanged text then comes out upright in Studio's frame, and a changed angle
 * turns it by the difference only.
 *
 * `seatDepth` is in plate millimetres and `plateDepthScale` is how long the frame's Z axis is on
 * the plate, which converts it into the frame's own units. `pivotOffset` is the mesh's own
 * correction for a turn about its upright middle (`flatTextPivotOffset`), in the mesh's units; with
 * it an unchanged text comes out exactly on Studio's. A frame stretched along its width and
 * turned by other than a right angle slants, so the caller places the mesh with `placeSoupExactly`.
 */
export function studioFlatTransform(options: {
  frame: THREE.Matrix4
  openedAngle: number
  seatDepth: number
  plateDepthScale: number
  pivotOffset?: { x: number; y: number }
}): THREE.Matrix4 {
  const { frame, openedAngle, seatDepth, plateDepthScale, pivotOffset } = options
  const lift = plateDepthScale > 0 ? seatDepth / plateDepthScale : seatDepth
  return new THREE.Matrix4().copy(frame)
    .multiply(new THREE.Matrix4().makeTranslation(0, 0, lift))
    .multiply(new THREE.Matrix4().makeRotationZ(-THREE.MathUtils.degToRad(openedAngle)))
    .multiply(new THREE.Matrix4().makeTranslation(pivotOffset?.x ?? 0, pivotOffset?.y ?? 0, 0))
}

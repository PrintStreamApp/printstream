/**
 * Where text this editor made stays when its form is edited without a drag.
 *
 * The part keeps its own transform, so an edit never moves it along the surface. Two things about
 * the new mesh can still make that transform wrong, and both are settled here:
 *
 * - **Its seat changed.** Flat text is a block centred on its own origin, so the transform also
 *   holds how far that middle is from the surface. A Join switched to a Cut, or a thicker text, has
 *   its middle elsewhere, and is moved along its own normal by the difference. Kept as it was, a
 *   flat Cut stood on top of the model and removed nothing.
 * - **Its frame changed.** Flat text is upright on the plate and counters the host's turn and scale
 *   in its transform; wrapped text carries both in its vertices under a plain one. A transform of
 *   one kind under a mesh of the other gives text of the wrong size, turned with the host. Flat text
 *   on a host that was stretched and then turned is of the second kind too, because its transform
 *   cannot counter such a host (`buildTextPlacement`).
 */
import * as THREE from 'three'
import { textThicknessAboveSurface, type TextInfo } from '@printstream/shared/three-mf'
import { textSeatDepth, type TextSeat } from './textPlacement'
import type { TextToolValue } from './textToolValue'

/** How far a matrix entry may be from the identity's and still count as it. Files round. */
const IDENTITY_TOLERANCE = 1e-3
/** A shift this small, in mm, is arithmetic and is not applied, so an unchanged text is exact. */
const NO_SHIFT = 1e-6

/** A part's own transform under its host. */
export interface TextPose {
  position: THREE.Vector3
  rotation: THREE.Euler
  scale: THREE.Vector3
}

/** Does this matrix leave directions and sizes alone, whatever its position? */
function isPlainFrame(matrix: THREE.Matrix4): boolean {
  const plain = new THREE.Matrix4().elements
  return [0, 1, 2, 4, 5, 6, 8, 9, 10]
    .every((index) => Math.abs(matrix.elements[index]! - plain[index]!) < IDENTITY_TOLERANCE)
}

/** A text mesh built as one flat block, or lying on the surface letter by letter. */
type TextBuild = 'flat' | 'wrapped'

/**
 * How this text's mesh was built, or null when its transform does not say.
 *
 * The flat mode always builds a block. A surface mode does too when its run could not be seated, and
 * the record does not say so; the transform does, because such a block is upright at plate size on
 * the plate, where a wrapped mesh sits under a plain transform. A text turned with the gizmo since
 * is neither. On a host that is itself plain the two look the same, and are placed the same too.
 */
function buildOf(
  record: Pick<TextInfo, 'surfaceType'>,
  pose: THREE.Matrix4,
  rotorWorld: THREE.Matrix4
): TextBuild | null {
  if (record.surfaceType === 'horizontal') return 'flat'
  if (isPlainFrame(pose)) return 'wrapped'
  return isPlainFrame(new THREE.Matrix4().multiplyMatrices(rotorWorld, pose)) ? 'flat' : null
}

/**
 * The transform an existing text of ours takes with its newly built mesh, or null when the new
 * mesh needs the transform it was built with.
 *
 * `pose` is the part's transform with any absorbed gizmo scale already taken out, and `depthScale`
 * is that scale along the depth, which the record's own depths do not include. The seats are where
 * the text lay before the edit and where it lies after. `countersHost` is false when the new mesh is
 * a flat one that had to take the host's turn and scale into its vertices: a text that stands under
 * a plain transform there is built like that as well, or predates the host's stretch, and either way
 * takes the new placement, upright at its own size.
 */
export function keptTextPose(options: {
  record: TextInfo
  pose: TextPose
  rotorWorld: THREE.Matrix4
  depthScale: number
  seatBefore: TextSeat
  seatAfter: TextSeat
  value: TextToolValue
  wrapped: boolean
  countersHost: boolean
}): TextPose | null {
  const { record, pose, rotorWorld, depthScale, seatBefore, seatAfter, value, wrapped, countersHost } = options
  const matrix = new THREE.Matrix4().compose(
    pose.position, new THREE.Quaternion().setFromEuler(pose.rotation), pose.scale
  )
  if (!countersHost && isPlainFrame(matrix)) return null
  // With nothing to go by the text stays where it is, unless the edit itself changed the kind.
  const before = buildOf(record, matrix, rotorWorld) ?? (value.surfaceMode === 'horizontal' ? 'wrapped' : null)
  if (before && before !== (wrapped ? 'wrapped' : 'flat')) return null
  // A wrapped mesh carries its seat in its vertices, measured from the surface point it keeps.
  if (wrapped) return pose

  const depthBefore = textSeatDepth({
    thickness: textThicknessAboveSurface(record) * depthScale, embeddedDepth: record.embeddedDepth * depthScale
  }, seatBefore)
  const shift = textSeatDepth(value, seatAfter) - depthBefore
  if (Math.abs(shift) < NO_SHIFT) return pose

  // Along the block's own normal on the plate, whichever way it has been turned since.
  const outward = new THREE.Vector3()
    .setFromMatrixColumn(new THREE.Matrix4().multiplyMatrices(rotorWorld, matrix), 2).normalize()
  const toHost = new THREE.Matrix3().setFromMatrix4(rotorWorld).invert()
  return { ...pose, position: pose.position.clone().add(outward.multiplyScalar(shift).applyMatrix3(toHost)) }
}

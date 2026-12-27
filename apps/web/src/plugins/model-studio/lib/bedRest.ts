/**
 * When an editor object is put back on the bed, and when it stays below it.
 *
 * A model may be sunk into the bed on purpose, to print it without its base: the slicer prints what
 * is above. So only a model that floats is dropped after a move, and a model that was sunk when it
 * was turned, scaled or mirrored stays sunk. These are BambuStudio's rules (`GLCanvas3D::do_move`,
 * `do_rotate`, `do_scale`, `do_mirror`), and they hold for an object one of whose parts was changed
 * as well (`partHostRest.ts`). Place on face, Auto-orient, Scale to print volume, a unit
 * conversion and Drop to bed always put the model on the bed, as they do there.
 */
import type * as THREE from 'three'
import { isViewportAidMesh, printableMeshBox } from '../editorGeometry'

/** Below this the model counts as sunk; above it the difference is rounding. `SINKING_Z_THRESHOLD`. */
export const SUNKEN_BELOW_Z = -0.001

/** How much of a model stays above the bed however far down it is moved. `SINKING_MIN_Z_THRESHOLD`. */
const LEAST_ABOVE_BED_MM = 0.05

/** Whether printed geometry with these bounds is partly below the bed. */
export function isSunkenBox(box: THREE.Box3): boolean {
  return box.min.z < SUNKEN_BELOW_Z
}

/** Whether part of the printed model is below the bed. */
export function isSunken(object: THREE.Object3D): boolean {
  return isSunkenBox(printableMeshBox(object))
}

/**
 * How far up a model goes after a move, given the box of what it prints: down to the bed when it
 * floats, and back in reach when it was pushed all the way under.
 */
export function liftAfterMove(box: THREE.Box3): number {
  if (box.isEmpty()) return 0
  if (!isSunkenBox(box)) return -box.min.z
  return box.max.z < LEAST_ABOVE_BED_MM ? LEAST_ABOVE_BED_MM - box.max.z : 0
}

/** How far up a model goes after a turn, a scale or a mirror: to the bed, unless it was sunk before. */
export function liftAfterReshape(box: THREE.Box3, wasSunken: boolean): number {
  if (wasSunken) return liftAfterMove(box)
  return box.isEmpty() ? 0 : -box.min.z
}

/** After a move: drop a model that floats, and keep one that was pushed all the way under in reach. */
export function settleMovedObject(object: THREE.Object3D): void {
  object.position.z += liftAfterMove(printableMeshBox(object))
}

/** After a turn, a scale or a mirror: a model that stood on the bed stands on it again. */
export function settleReshapedObject(object: THREE.Object3D, wasSunken: boolean): void {
  object.position.z += liftAfterReshape(printableMeshBox(object), wasSunken)
}

/** How many parts of a drawn model are printed. Each is one mesh. */
function printedPartCount(object: THREE.Object3D): number {
  let count = 0
  object.traverse((node) => {
    const mesh = node as THREE.Mesh
    if (mesh.isMesh && !isViewportAidMesh(mesh)) count += 1
  })
  return count
}

/**
 * Rest a model the scene has just built from the project. One that is sunk was saved that way, and
 * stays; one that is entirely below the bed would not print at all, so it is put on it.
 *
 * @param isSaved The model comes from the project file. One of several parts may then float, as when
 *   the part it stood on was deleted, and stays where it was saved (`ModelObject::ensure_on_bed`).
 */
export function settleBuiltObject(object: THREE.Object3D, isSaved = false): void {
  const box = printableMeshBox(object)
  if (box.isEmpty()) return
  if (isSaved && printedPartCount(object) > 1) {
    object.position.z += Math.max(0, LEAST_ABOVE_BED_MM - box.max.z)
    return
  }
  if (box.min.z >= SUNKEN_BELOW_Z || box.max.z < 0) object.position.z -= box.min.z
}

/**
 * Where the printing of a model starts: the bed for a sunken model, its own lowest point otherwise.
 * Heights along a model (layer heights, height ranges) count from here.
 */
export function printedBottom(box: THREE.Box3): number {
  return Math.max(0, box.min.z)
}

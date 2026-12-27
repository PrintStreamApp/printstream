/**
 * The scene side of Auto-orient: what an object hands to the scoring, and how the answer is
 * applied to it.
 *
 * OWNS two things. Which geometry counts: an object is oriented by its PRINTED parts, as
 * BambuStudio builds its mesh from `is_model_part()` volumes only, so modifiers, negative parts,
 * support blockers and every viewport aid are left out by the plugin's one predicate
 * (`isViewportAidMesh`). And how the turn lands: in front of the object's scale, as Place on face
 * turns (`editorObjectPose.ts`), so the shape that was scored is the shape that is laid down.
 *
 * The scoring is {@link module:autoOrient}; nothing here decides an orientation.
 */
import * as THREE from 'three'
import { isViewportAidMesh } from '../editorGeometry'
import { FLIP_AXIS } from './autoOrient'
import type { AutoOrientAnswer } from './autoOrientJob'
import type { OrientPart } from './autoOrientMesh'
import { turnObjectOnBed } from './editorObjectPose'

const UP_AXIS = new THREE.Vector3(0, 0, 1)
const FLIP_AXIS_VECTOR = new THREE.Vector3(...FLIP_AXIS)

/** A copy of an attribute's xyz values that the caller owns outright. */
function copyPositions(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array {
  const plain = attribute as THREE.BufferAttribute
  if (!(attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
    && attribute.itemSize === 3 && plain.array instanceof Float32Array) {
    return plain.array.slice(0, attribute.count * 3)
  }
  const positions = new Float32Array(attribute.count * 3)
  for (let vertex = 0; vertex < attribute.count; vertex += 1) {
    positions[vertex * 3] = attribute.getX(vertex)
    positions[vertex * 3 + 1] = attribute.getY(vertex)
    positions[vertex * 3 + 2] = attribute.getZ(vertex)
  }
  return positions
}

/**
 * The object's printed parts, copied out of the scene so they can be moved to the worker.
 *
 * Copying is all that happens on the main thread (a few milliseconds per million triangles);
 * placing the parts in the world is left to the worker. Returns an empty list for an object with
 * nothing printed.
 */
export function collectPrintedParts(group: THREE.Object3D): OrientPart[] {
  group.updateMatrixWorld(true)
  const parts: OrientPart[] = []
  group.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!mesh.isMesh || isViewportAidMesh(mesh)) return
    const position = mesh.geometry.getAttribute('position')
    if (!position || position.count < 3) return
    const index = mesh.geometry.getIndex()
    parts.push({
      positions: copyPositions(position),
      index: index ? (index.array.slice() as Uint32Array | Uint16Array) : null,
      matrix: mesh.matrixWorld.elements.slice()
    })
  })
  return parts
}

/** The answer as one turn in the world: the chosen direction up, then the turn towards the fan. */
function turnFor(answer: AutoOrientAnswer): THREE.Quaternion {
  const isUpsideDown = answer.up[2] < -1 + 1e-9
  // Upside down, any horizontal axis turns the object over, and Studio's is X.
  const upright = isUpsideDown
    ? new THREE.Quaternion().setFromAxisAngle(FLIP_AXIS_VECTOR, Math.PI)
    : new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...answer.up).normalize(), UP_AXIS)
  return new THREE.Quaternion().setFromAxisAngle(UP_AXIS, answer.yaw).multiply(upright)
}

/**
 * Turn the object to the chosen orientation, resting on the bed with its footprint centred where it
 * was. BambuStudio keeps an instance's origin at the object's centre, so there the object stays put
 * by itself; our origin is wherever the file left it.
 */
export function applyAutoOrientation(group: THREE.Object3D, answer: AutoOrientAnswer): void {
  turnObjectOnBed(group, turnFor(answer))
}

/** Whether the answer changes nothing, so no undo step should be spent on it. */
export function keepsCurrentPose(answer: AutoOrientAnswer): boolean {
  return answer.yaw === 0 && answer.up[2] > 1 - 1e-9
}

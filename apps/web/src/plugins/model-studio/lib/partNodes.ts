/**
 * Finds an object's part in the scene and reads or changes its placement inside the object.
 *
 * A part is drawn in one of two ways. A volume added this session is a mesh with its own position,
 * rotation and scale. A part of the file, or a solid of an import, is a group around a mesh whose
 * matrix is the saved placement; the group holds what was changed since. Everything here works on
 * the placement the two make together, so callers need not know which one they have.
 */
import * as THREE from 'three'
import { partGroupRef } from '../editorGeometry'
import type { PartMember } from './selectionModel'

/** The part's node under an object's group, or null for the body, which has none of its own. */
export function findPartNode(group: THREE.Object3D, member: PartMember): THREE.Object3D | null {
  if (member.kind === 'body') return null
  let found: THREE.Object3D | null = null
  group.traverse((node) => {
    if (found) return
    const isMember = member.kind === 'added'
      ? node.userData.addedPartKey === member.key
      : partGroupRef(node)?.partIndex === member.partIndex
    if (isMember) found = node
  })
  return found
}

/** The mesh a part is drawn with: the added volume itself, or a baked part's child. */
export function partMesh(part: THREE.Object3D): THREE.Mesh | null {
  if ((part as THREE.Mesh).isMesh) return part as THREE.Mesh
  return (part.children.find((child) => (child as THREE.Mesh).isMesh === true) as THREE.Mesh | undefined) ?? null
}

/** The part's box along its own axes, or null until it has geometry. */
function partBox(part: THREE.Object3D): THREE.Box3 | null {
  const geometry = partMesh(part)?.geometry
  if (!geometry?.getAttribute('position')) return null
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  return geometry.boundingBox && !geometry.boundingBox.isEmpty() ? geometry.boundingBox : null
}

/** Where the middle of the part is on the plate: the position BambuStudio shows for a part. */
export function partCentreOnPlate(part: THREE.Object3D): THREE.Vector3 | null {
  const box = partBox(part)
  const mesh = partMesh(part)
  if (!box || !mesh) return null
  mesh.updateWorldMatrix(true, false)
  return box.getCenter(new THREE.Vector3()).applyMatrix4(mesh.matrixWorld)
}

/** How big a part is along its own axes, as it stands in the project. Null until it has geometry. */
export function partSizeMm(part: THREE.Object3D): THREE.Vector3 | null {
  const box = partBox(part)
  const mesh = partMesh(part)
  if (!box || !mesh) return null
  mesh.updateWorldMatrix(true, false)
  return box.getSize(new THREE.Vector3()).multiply(new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld))
}

/** A part's placement inside its object, taken apart. */
export interface PartPose {
  position: THREE.Vector3
  rotation: THREE.Euler
  scale: THREE.Vector3
}

/** Where a part is inside its object. Null for a baked part without its mesh. */
export function partPose(part: THREE.Object3D): PartPose | null {
  // An added volume has these values itself, and keeps the angles as they were typed.
  if (typeof part.userData.addedPartKey === 'string') {
    return { position: part.position.clone(), rotation: part.rotation.clone(), scale: part.scale.clone() }
  }
  const mesh = partMesh(part)
  if (!mesh) return null
  part.updateMatrix()
  if (mesh.matrixAutoUpdate) mesh.updateMatrix()
  return poseOf(new THREE.Matrix4().multiplyMatrices(part.matrix, mesh.matrix))
}

function poseOf(placement: THREE.Matrix4): PartPose {
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  const scale = new THREE.Vector3()
  placement.decompose(position, quaternion, scale)
  return { position, rotation: new THREE.Euler().setFromQuaternion(quaternion, 'XYZ'), scale }
}

function placementOf({ position, rotation, scale }: PartPose): THREE.Matrix4 {
  return new THREE.Matrix4().compose(position, new THREE.Quaternion().setFromEuler(rotation), scale)
}

/** Put a part here inside its object. */
export function placePart(part: THREE.Object3D, pose: PartPose): void {
  const mesh = partMesh(part)
  if (typeof part.userData.addedPartKey === 'string' || !mesh) {
    part.position.copy(pose.position)
    part.rotation.copy(pose.rotation)
    part.scale.copy(pose.scale)
    return
  }
  placementOf(pose).multiply(mesh.matrix.clone().invert()).decompose(part.position, part.quaternion, part.scale)
}

/** The second pose, moved so that the middle of the part is where the first has it. */
export function withPartCentreKept(part: THREE.Object3D, before: PartPose, after: PartPose): PartPose {
  const box = partBox(part)
  if (!box) return after
  const centre = box.getCenter(new THREE.Vector3())
  const shift = centre.clone().applyMatrix4(placementOf(before)).sub(centre.clone().applyMatrix4(placementOf(after)))
  return { ...after, position: after.position.clone().add(shift) }
}

/** The pose after a change of the object's whole inside, such as a mirroring. */
export function changedPartPose(pose: PartPose, change: THREE.Matrix4): PartPose {
  return poseOf(change.clone().multiply(placementOf(pose)))
}

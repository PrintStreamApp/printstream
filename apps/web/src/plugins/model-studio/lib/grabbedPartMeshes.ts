/**
 * Finds the drawn meshes of the parts a tool is editing, so they can be highlighted and grabbed.
 */
import * as THREE from 'three'
import { partMemberOfMesh } from './partSplitGeometry'
import { selectionHasMember, type PartMember } from './selectionModel'

/** The meshes `members` are drawn with on this model, without the paint drawn over them. */
export function meshesOfParts(group: THREE.Object3D, members: readonly PartMember[]): THREE.Mesh[] {
  const found: THREE.Mesh[] = []
  group.traverse((node) => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.isPaintOverlay) return
    if (selectionHasMember(members, partMemberOfMesh(mesh, group))) found.push(mesh)
  })
  return found
}

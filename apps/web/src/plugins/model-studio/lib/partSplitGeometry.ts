/**
 * Measures what splitting parts off an object needs from the viewport: how far the new object must
 * drop to rest on the bed, and which brim ears belong to the parts that move.
 */
import * as THREE from 'three'
import { isAddedPartMesh, isViewportAidMesh, rotorOf } from '../editorGeometry'
import type { EditorBrimEar } from './editorModel'
import { selectionHasMember, type PartMember } from './selectionModel'

export interface PartSplitGeometry {
  /** Height of the moving parts' lowest printed point above the bed, in mm. */
  dropBy: number
  /** Whether an ear is nearest to a part that moves. */
  earMoves: (ear: EditorBrimEar) => boolean
}

/** The part a mesh draws, read from the tags the scene builders put on it or on its part group. */
export function partMemberOfMesh(mesh: THREE.Object3D, root: THREE.Object3D): PartMember {
  for (let node: THREE.Object3D | null = mesh; node && node !== root; node = node.parent) {
    const addedKey = node.userData.addedPartKey as unknown
    if (typeof addedKey === 'string') return { kind: 'added', key: addedKey }
    const ref = (node.userData.partRef ?? node.userData.importPartRef) as { partIndex: number } | undefined
    if (ref) return { kind: 'baked', partIndex: ref.partIndex }
  }
  // Only an object without a part list has untagged geometry: its own body.
  return { kind: 'body' }
}

/** Exact bounds of a mesh in the space `toSpace` maps its own coordinates into. */
function meshBounds(mesh: THREE.Mesh, toSpace: THREE.Matrix4): THREE.Box3 {
  const box = new THREE.Box3()
  const position = mesh.geometry.getAttribute('position')
  const vertex = new THREE.Vector3()
  for (let index = 0; position && index < position.count; index += 1) {
    box.expandByPoint(vertex.fromBufferAttribute(position, index).applyMatrix4(toSpace))
  }
  return box
}

/** Squared distance across the bed from a point to a box; zero when the point is over it. */
function footprintDistanceSquared(box: THREE.Box3, point: { x: number; y: number }): number {
  const dx = Math.max(box.min.x - point.x, 0, point.x - box.max.x)
  const dy = Math.max(box.min.y - point.y, 0, point.y - box.max.y)
  return dx * dx + dy * dy
}

/** Measure the split of `members` from the object drawn by `group`. */
export function measurePartSplit(group: THREE.Object3D, members: readonly PartMember[]): PartSplitGeometry {
  group.updateMatrixWorld(true)
  const worldToObject = rotorOf(group).matrixWorld.clone().invert()
  const footprints: Array<{ box: THREE.Box3; moves: boolean }> = []
  let lowest = Infinity

  group.traverse((node) => {
    const mesh = node as THREE.Mesh
    // Helper volumes do not print, so they neither hold ears nor rest on the bed.
    if (!mesh.isMesh || (isViewportAidMesh(mesh) && !isPrintedAddedPart(mesh))) return

    const moves = selectionHasMember(members, partMemberOfMesh(mesh, group))
    footprints.push({ box: meshBounds(mesh, worldToObject.clone().multiply(mesh.matrixWorld)), moves })
    if (moves) lowest = Math.min(lowest, meshBounds(mesh, mesh.matrixWorld).min.z)
  })

  return {
    dropBy: Number.isFinite(lowest) ? lowest : 0,
    earMoves: (ear) => {
      let nearest: { distance: number; moves: boolean } | null = null
      for (const { box, moves } of footprints) {
        const distance = footprintDistanceSquared(box, ear)
        if (!nearest || distance < nearest.distance) nearest = { distance, moves }
      }
      return nearest?.moves ?? false
    }
  }
}

/** An added part that prints, as opposed to an added modifier, blocker or negative part. */
function isPrintedAddedPart(mesh: THREE.Mesh): boolean {
  return isAddedPartMesh(mesh) && mesh.userData.isHelperVolume !== true
}

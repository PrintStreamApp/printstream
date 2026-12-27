/**
 * Owns the viewport's place-on-face geometry change after the pointer has picked a face.
 *
 * The picked face is laid down as it is on screen: the object is turned in front of its scale
 * (`editorObjectPose.ts`), which keeps its shape, its footprint centre and its rest on the bed.
 */
import * as THREE from 'three'
import { DOWN_VECTOR, worldFaceNormal } from '../editorGeometry'
import { turnObjectOnBed } from './editorObjectPose'

export interface PlaceOnFaceOptions {
  group: THREE.Group
  hit: { object: THREE.Object3D; face?: { normal: THREE.Vector3 } | null }
  recordHistory: () => void
  writeBackGroupTransform: (group: THREE.Group) => void
}

/** Place a picked face on the bed. Returns false for a hit without a face. */
export function placeObjectOnFace(options: PlaceOnFaceOptions): boolean {
  const { group, hit, recordHistory, writeBackGroupTransform } = options
  if (!hit.face) return false

  recordHistory()
  const worldNormal = worldFaceNormal(hit.object, hit.face.normal)
  turnObjectOnBed(group, new THREE.Quaternion().setFromUnitVectors(worldNormal, DOWN_VECTOR))
  writeBackGroupTransform(group)
  return true
}

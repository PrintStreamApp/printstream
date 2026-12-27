/**
 * Decodes baked 3MF component transforms when a tool promotes a saved part for editing.
 *
 * Part transforms use Three.js T*R*S composition. Object instances use the editor's
 * T*S*R convention instead, so their decomposeInstanceTransform policy is not interchangeable.
 */
import * as THREE from 'three'
import { createThreeMfMatrix } from './threeMfScene'

/** A part's own placement under its host. */
export interface PartPlacement {
  position: THREE.Vector3
  rotation: THREE.Euler
  scale: THREE.Vector3
}

/** Split a matrix into move, turn and scale, or null when it also slants, which those cannot say. */
export function decomposeExactly(matrix: THREE.Matrix4): PartPlacement | null {
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  const scale = new THREE.Vector3()
  matrix.decompose(position, quaternion, scale)
  const rebuilt = new THREE.Matrix4().compose(position, quaternion, scale)
  const isExact = matrix.elements.every((value, index) => Math.abs(value - rebuilt.elements[index]!) < 1e-4)
  return isExact ? { position, rotation: new THREE.Euler().setFromQuaternion(quaternion), scale } : null
}

/**
 * A placement for `soup` that puts it exactly where `matrix` does. What a part's own transform cannot
 * say goes into the mesh: the part then has a plain transform and a soup of its own.
 */
export function placeSoupExactly(soup: Float32Array, matrix: THREE.Matrix4): PartPlacement & { soup: Float32Array } {
  const placement = decomposeExactly(matrix)
  if (placement) return { ...placement, soup }

  const position = new THREE.Vector3().setFromMatrixPosition(matrix)
  const slanted = soup.slice()
  new THREE.BufferAttribute(slanted, 3).applyMatrix4(matrix.clone().setPosition(0, 0, 0))
  return { position, rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1), soup: slanted }
}

/** Preserve a saved part's full position, rotation, and scale for text or SVG re-editing. */
export function decomposeThreeMfPartTransform(transform: number[]): PartPlacement {
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  const scale = new THREE.Vector3()
  createThreeMfMatrix(transform).decompose(position, quaternion, scale)
  return { position, rotation: new THREE.Euler().setFromQuaternion(quaternion), scale }
}

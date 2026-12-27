/** The footprints a model would have if it were turned on the bed, for packing one that does not fit. */
import * as THREE from 'three'
import { computeFootprintCells, rotorOf } from '../editorGeometry'
import type { TurnedFootprint } from './arrange'
import type { EditorInstance } from './editorModel'

/** The turns BambuStudio tries (`pcfg.rotations`), in radians. A half turn gives the same room needs. */
const TURNS = [Math.PI / 2, Math.PI / 4, (3 * Math.PI) / 4]
const UP = new THREE.Vector3(0, 0, 1)

/**
 * Only a model scaled alike in X and Y can be turned. Scale is applied after rotation here, so turning
 * one that is stretched along X would stretch it along another direction and change its shape.
 */
function canTurn(instance: EditorInstance): boolean {
  return !instance.exactMatrix && Math.abs(instance.scale.x - instance.scale.y) < 1e-6
}

/** Measured off the live group, which is left exactly as it was found. */
export function turnedFootprints(instance: EditorInstance, group: THREE.Object3D): TurnedFootprint[] {
  if (!canTurn(instance)) return []
  const rotor = rotorOf(group)
  const upright = rotor.quaternion.clone()
  try {
    return TURNS.map((angle) => {
      rotor.quaternion.copy(upright).premultiply(new THREE.Quaternion().setFromAxisAngle(UP, angle))
      return { angle, cells: [...computeFootprintCells(group)] }
    })
  } finally {
    rotor.quaternion.copy(upright)
    group.updateWorldMatrix(true, true)
  }
}

/**
 * {@link turnedFootprints} for a caller that measures in steps so the page can paint in between
 * (Arrange all plates, which measures every plate's models). Same turns, same result.
 *
 * @param measure the footprint of the group as it is turned at that moment
 */
export async function turnedFootprintsPaced(
  instance: EditorInstance,
  group: THREE.Object3D,
  measure: (group: THREE.Object3D) => Promise<Set<number>>
): Promise<TurnedFootprint[]> {
  if (!canTurn(instance)) return []
  const rotor = rotorOf(group)
  const upright = rotor.quaternion.clone()
  try {
    const footprints: TurnedFootprint[] = []
    for (const angle of TURNS) {
      rotor.quaternion.copy(upright).premultiply(new THREE.Quaternion().setFromAxisAngle(UP, angle))
      footprints.push({ angle, cells: [...await measure(group)] })
    }
    return footprints
  } finally {
    rotor.quaternion.copy(upright)
    group.updateWorldMatrix(true, true)
  }
}

/** A model's rotation after turning it on the bed. */
export function turnedRotation(rotation: THREE.Euler, angle: number): THREE.Euler {
  const turned = new THREE.Quaternion().setFromAxisAngle(UP, angle).multiply(new THREE.Quaternion().setFromEuler(rotation))
  return new THREE.Euler().setFromQuaternion(turned, rotation.order)
}

/**
 * Keeps artwork on its surface when it is extruded again at another depth or for another operation.
 *
 * A piece is a block centred on its own origin, so its transform also holds how far its middle is
 * from the surface. A Join grows away from the surface and everything else grows into it, so the
 * side on the surface stays and the middle moves.
 */
import * as THREE from 'three'
import type { SceneEditPartSubtype } from '@printstream/shared'
import { artworkSeatDepth } from './artworkPlacement'
import { textSeatFor } from './textPlacement'
import type { PartPlacement } from './threeMfPartTransform'

/** Where a piece's mesh lies in its own space: its depth, and its middle across and up. */
export interface PieceExtent {
  low: number
  high: number
  centerX: number
  centerY: number
}

/** The extent of a piece this tool made, which is centred on its own origin. */
export function centeredExtent(thickness: number): PieceExtent {
  return { low: -thickness / 2, high: thickness / 2, centerX: 0, centerY: 0 }
}

/** The extent of a mesh made elsewhere, such as BambuStudio's, which starts at its surface instead. */
export function measuredExtent(box: THREE.Box3): PieceExtent {
  const center = box.getCenter(new THREE.Vector3())
  return { low: box.min.z, high: box.max.z, centerX: center.x, centerY: center.y }
}

/** The transform for a newly centred piece that keeps the old one's side on the surface where it was. */
export function reseatedPlacement(options: {
  placement: PartPlacement
  before: PieceExtent
  operationBefore: SceneEditPartSubtype
  operation: SceneEditPartSubtype
  thickness: number
}): PartPlacement {
  const { placement, before, operationBefore, operation, thickness } = options
  const surface = textSeatFor(operationBefore, true) === 'raised' ? before.low : before.high
  const offset = new THREE.Vector3(before.centerX, before.centerY, surface + artworkSeatDepth(operation, thickness))
  return {
    position: placement.position.clone().add(offset.multiply(placement.scale).applyEuler(placement.rotation)),
    rotation: placement.rotation.clone(),
    scale: placement.scale.clone()
  }
}

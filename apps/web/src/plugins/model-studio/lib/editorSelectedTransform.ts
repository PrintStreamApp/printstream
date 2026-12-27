/**
 * Reads the manual transform panel's display values from the live gizmo target.
 * An object shows its placement on the plate. A part shows where its middle is on the plate,
 * and its rotation and scale inside the object, as in BambuStudio. An object
 * with an exact shape shows the numbers `editorObjectPose.ts` turns and scales it by.
 *
 * Several objects have no rotation or scale in common, so they show where the selection as a whole
 * stands and how big it is, beside a rotation of 0 and a scale of 100 to change it by
 * (`useEditorManualTransforms.ts`).
 */
import * as THREE from 'three'
import { partGroupRef, type SelectedTransform } from '../editorGeometry'
import { partCentreOnPlate, partPose, partSizeMm } from './partNodes'
import { scaleAlong, selectionBox, shownRotation, sizeAlong, type ScaleCoordinates } from './editorObjectPose'

interface TransformReadout {
  /** Along which axes one whole object shows its scale and size. The bed's when left out. */
  coordinates?: ScaleCoordinates
  /** Whether to read the size. Measuring a big model is only worth it where the size is shown. */
  withSize?: boolean
}

const components = ({ x, y, z }: THREE.Vector3) => ({ x, y, z })

function transformDisplayValues(
  position: THREE.Vector3,
  rotation: THREE.Euler,
  scale: THREE.Vector3
): SelectedTransform {
  return {
    position: components(position),
    rotationDeg: {
      x: THREE.MathUtils.radToDeg(rotation.x),
      y: THREE.MathUtils.radToDeg(rotation.y),
      z: THREE.MathUtils.radToDeg(rotation.z)
    },
    scalePct: { x: scale.x * 100, y: scale.y * 100, z: scale.z * 100 }
  }
}

/** The panel's values for one part: its middle on the plate, its turn and scale inside the object. */
function partTransform(part: THREE.Object3D): SelectedTransform | null {
  const pose = partPose(part)
  if (!pose) return null
  return transformDisplayValues(partCentreOnPlate(part) ?? pose.position, pose.rotation, pose.scale)
}

/** Return display units for one live selection, or null until its part mesh exists. */
export function computeEditorSelectedTransform(object: THREE.Object3D, readout: TransformReadout = {}): SelectedTransform | null {
  const isPart = typeof object.userData.addedPartKey === 'string' || partGroupRef(object) != null
  if (isPart) {
    const transform = partTransform(object)
    const size = readout.withSize ? partSizeMm(object) : null
    return transform && size ? { ...transform, sizeMm: components(size) } : transform
  }
  const coordinates = readout.coordinates ?? 'world'
  return {
    ...transformDisplayValues(object.position, shownRotation(object), scaleAlong(object, coordinates)),
    ...(readout.withSize ? { sizeMm: components(sizeAlong(object, coordinates)) } : {})
  }
}

/** Return the display values of several selected objects as one body. */
export function computeEditorSelectionTransform(groups: readonly THREE.Object3D[]): SelectedTransform {
  const box = selectionBox(groups)
  return {
    ...transformDisplayValues(box.getCenter(new THREE.Vector3()), new THREE.Euler(), new THREE.Vector3(1, 1, 1)),
    sizeMm: components(box.getSize(new THREE.Vector3()))
  }
}

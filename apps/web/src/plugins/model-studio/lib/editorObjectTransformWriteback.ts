/**
 * Writes live object transforms into the editor model. An object the scene holds exactly
 * (`editorObjectPose.ts`) keeps its exact matrix: moving, turning or scaling it changes
 * that matrix and never replaces it with an approximation.
 */
import type * as THREE from 'three'
import { rotorOf } from '../editorGeometry'
import type { EditorInstance, EditorState } from './editorModel'
import { holdsExactShape, objectTransform, shownRotation, shownScale } from './editorObjectPose'

/** Find the instance named by a live group, including one on an inactive plate. */
function instanceForGroup(state: EditorState | null, group: THREE.Object3D): EditorInstance | null {
  const key = group.userData.instanceKey
  if (typeof key !== 'string') return null
  for (const plate of state?.plates ?? []) {
    const instance = plate.instances.find((entry) => entry.key === key)
    if (instance) return instance
  }
  return null
}

/**
 * Mutate the matching instance after a live object or gizmo drag. Beside an exact matrix the
 * instance keeps the position, and the rotation and scale the object is shown with.
 */
export function writeBackEditorObjectTransform(state: EditorState | null, group: THREE.Object3D): void {
  const instance = instanceForGroup(state, group)
  if (!instance) return
  const isExact = holdsExactShape(group)
  if (isExact) instance.exactMatrix = objectTransform(group)
  else if (instance.exactMatrix) instance.exactMatrix = undefined
  instance.position.copy(group.position)
  instance.rotation.copy(isExact ? shownRotation(group) : rotorOf(group).rotation)
  instance.scale.copy(isExact ? shownScale(group) : group.scale)
}

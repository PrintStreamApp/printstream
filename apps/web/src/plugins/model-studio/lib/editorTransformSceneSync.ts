/**
 * Applies transform-only plate edits to mounted instance groups without reloading geometry, for an
 * object with an exact matrix as for any other (`editorObjectPose.ts`).
 */
import type * as THREE from 'three'
import type { EditorInstance, EditorState } from './editorModel'
import { poseGroupFromInstance } from './editorObjectPose'

/** Pose every mounted group as its instance says. */
export function syncEditorTransformScene(state: EditorState, groups: ReadonlyMap<string, THREE.Group>): void {
  const byKey = new Map<string, EditorInstance>()
  for (const plate of state.plates) {
    for (const instance of plate.instances) byKey.set(instance.key, instance)
  }
  for (const [key, group] of groups) {
    const instance = byKey.get(key)
    if (instance) poseGroupFromInstance(group, instance)
  }
}

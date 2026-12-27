/**
 * Owns selection-to-transform-gizmo attachment. Object and body selection pivot on printable
 * geometry, while an added or baked volume attaches to its own scene node. The editor supplies
 * current groups and readout callbacks; this policy never changes the selection itself.
 */
import * as THREE from 'three'
import type { TransformControls } from 'three-stdlib'
import {
  isTransformGizmoMode,
  type GizmoMode,
  type SelectedTransform
} from '../editorGeometry'
import type { PartRef } from './selectionModel'
import type { ScaleCoordinates } from './editorObjectPose'
import { findPartNode } from './partNodes'
import { seatSelectionPivot } from './selectionPivot'

interface GizmoAttachmentOptions {
  transform: TransformControls | null
  selectedKey: string | null
  groups: Map<string, THREE.Group>
  part: PartRef | null
  mode: GizmoMode
  /** Along which axes the Scale tool stretches one object. The bed's when left out. */
  scaleCoordinates?: ScaleCoordinates
  pivotProxy: THREE.Object3D | null
  allSelectedKeys: () => Iterable<string>
  setSelectionHighlight: (group: THREE.Group | null) => void
  computeSelectedTransform: (object: THREE.Object3D) => SelectedTransform | null
  setSelectedTransform: (value: SelectedTransform | null) => void
}

/** Seat the transform gizmo and seed the manual transform readout for the current selection. */
export function attachEditorGizmo(options: GizmoAttachmentOptions): void {
  const { transform } = options
  if (!transform) return
  const group = options.selectedKey ? options.groups.get(options.selectedKey) : null
  options.setSelectionHighlight(options.part ? null : group ?? null)
  if (!group) {
    transform.detach()
    options.setSelectedTransform(null)
    return
  }

  let panelTarget: THREE.Object3D = group
  const attachToSelectionPivot = (groups: readonly THREE.Group[]): void => {
    // Never the object itself: the gizmo would turn its rotor inside its scale and reshape it.
    if (!options.pivotProxy) {
      transform.detach()
      return
    }
    const mode = isTransformGizmoMode(options.mode) ? options.mode : 'translate'
    seatSelectionPivot(options.pivotProxy, groups, mode, options.scaleCoordinates)
    transform.attach(options.pivotProxy)
  }

  // Text, painting, Cut, and other non-transform tools have no transform gizmo.
  if (!isTransformGizmoMode(options.mode)) {
    transform.detach()
  } else if (options.part) {
    const member = options.part.member
    if (member.kind === 'body') {
      // The body has no separate placement: selecting its row still moves the whole object.
      attachToSelectionPivot([group])
      transform.setMode(options.mode)
      const seededBody = options.computeSelectedTransform(group)
      if (seededBody) options.setSelectedTransform(seededBody)
      return
    }

    const partNode = findPartNode(group, member)
    if (partNode) {
      transform.attach(partNode)
      transform.setMode(options.mode)
      panelTarget = partNode
    } else {
      attachToSelectionPivot([group])
      transform.setMode(options.mode)
    }
  } else {
    // Both one object and a multi-selection pivot at geometry centre, never an exporter origin.
    attachToSelectionPivot([...options.allSelectedKeys()].flatMap((key) => options.groups.get(key) ?? []))
    transform.setMode(options.mode)
  }

  // Selection changes seed React state once; drag frames use the separate live readout path.
  const seeded = options.computeSelectedTransform(panelTarget)
  if (seeded) options.setSelectedTransform(seeded)
}

/**
 * Owns the part menu's Mirror, Reset rotation, Reset scale and Rename, as BambuStudio's part menu has
 * them. A part turns, scales and mirrors about its own middle, or several about the middle of them
 * all, inside their object, which is then put back on the bed if it has to be. Each action is one undo step and reaches every linked copy.
 */
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import * as THREE from 'three'
import type { TextPromptDialogOptions } from '../../components/PromptDialogProvider'
import { tr } from '../../localization/i18n'
import { rotorOf } from './editorGeometry'
import { addedPartHostId, partSlotKey, type EditorState } from './lib/editorModel'
import { writeBackEditorPartTransform } from './lib/editorPartTransformWriteBack'
import { changedPartPose, findPartNode, partCentreOnPlate, partPose, placePart, withPartCentreKept, type PartPose } from './lib/partNodes'
import { aboutPoint } from './lib/multiSelectionTransform'
import type { PartChange } from './lib/partHostRest'
import type { PartMember } from './lib/selectionModel'

interface PartPlacementOptions {
  stateRef: MutableRefObject<EditorState | null>
  setState: Dispatch<SetStateAction<EditorState | null>>
  activePlateIndex: number
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  recordHistory: () => void
  /** Called before a part changes; what it returns puts the part's object back on the bed. */
  watchPartHost: (part: THREE.Object3D, change: PartChange) => () => void
  /** Show the part's new numbers and redraw what follows it. */
  afterPlacement: (part: THREE.Object3D) => void
  promptText: (options: TextPromptDialogOptions) => Promise<string | null>
}

interface PlacedPart {
  member: PartMember
  node: THREE.Object3D
  pose: PartPose
}

/** What a part is called in the list. */
function partName(state: EditorState, objectId: number, member: PartMember): string | null {
  if (member.kind === 'added') {
    return Object.values(state.addedParts ?? {}).flat().find((part) => part.key === member.key)?.name ?? null
  }
  if (member.kind === 'body') return null
  const part = state.plates.flatMap((plate) => plate.instances)
    .find((instance) => addedPartHostId(instance) === objectId)
    ?.parts.find((entry) => entry.partIndex === member.partIndex)
  return part ? part.name ?? tr('editor.objects.part-number', { number: part.partIndex + 1 }) : null
}

/** The state with one part renamed, on every copy of its object. */
function withPartName(state: EditorState, objectId: number, member: PartMember, name: string): EditorState {
  if (member.kind === 'added') {
    return {
      ...state,
      addedParts: Object.fromEntries(Object.entries(state.addedParts ?? {}).map(([hostId, parts]) => [
        hostId,
        parts.some((part) => part.key === member.key)
          ? parts.map((part) => (part.key === member.key ? { ...part, name } : part))
          : parts
      ]))
    }
  }
  if (member.kind === 'body') return state
  const { partIndex } = member
  return {
    ...state,
    partNames: { ...state.partNames, [partSlotKey(objectId, partIndex)]: name },
    plates: state.plates.map((plate) => ({
      ...plate,
      instances: plate.instances.map((instance) => (addedPartHostId(instance) === objectId
        ? { ...instance, parts: instance.parts.map((part) => (part.partIndex === partIndex ? { ...part, name } : part)) }
        : instance))
    }))
  }
}

export function useEditorPartPlacement(options: PartPlacementOptions) {
  const { stateRef, setState, activePlateIndex, groupByKeyRef, recordHistory, watchPartHost, afterPlacement, promptText } = options

  /** Change the placement of these parts on one copy of their object, and carry it over to the others. */
  const placeParts = useCallback((
    objectId: number,
    members: readonly PartMember[],
    change: (part: PlacedPart, group: THREE.Group, parts: readonly PlacedPart[]) => PartPose
  ) => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    const host = plate?.instances.find((instance) => addedPartHostId(instance) === objectId && groupByKeyRef.current.has(instance.key))
    const group = host ? groupByKeyRef.current.get(host.key) : undefined
    if (!plate || !group) return
    group.updateMatrixWorld(true)
    const parts = members.flatMap((member): PlacedPart[] => {
      const node = findPartNode(group, member)
      const pose = node ? partPose(node) : null
      return node && pose ? [{ member, node, pose }] : []
    })
    if (parts.length === 0) return

    recordHistory()
    const settleHost = watchPartHost(parts[0]!.node, 'reshape')
    const poses = parts.map((part) => change(part, group, parts))
    for (const [index, { member, node }] of parts.entries()) {
      placePart(node, poses[index]!)
      writeBackEditorPartTransform(node, {
        state: stateRef.current, selectedPart: { objectId, member }, activePlate: plate, groupByKey: groupByKeyRef.current,
        reseatDraggedText: null
      })
    }
    settleHost()
    afterPlacement(parts[0]!.node)
  }, [activePlateIndex, afterPlacement, groupByKeyRef, recordHistory, stateRef, watchPartHost])

  /**
   * Mirror parts along one of the bed's axes. The mirror plane is turned into the object by its
   * rotation alone, so a part keeps its shape inside an unevenly scaled object too.
   */
  const mirrorParts = useCallback((objectId: number, members: readonly PartMember[], axis: 'x' | 'y' | 'z') => {
    placeParts(objectId, members, ({ pose }, group, parts) => {
      const rotor = rotorOf(group)
      const normal = new THREE.Vector3()
      normal[axis] = 1
      normal.transformDirection(rotor.matrixWorld.clone().invert())
      const { x, y, z } = normal
      const mirror = new THREE.Matrix4().set(
        1 - 2 * x * x, -2 * x * y, -2 * x * z, 0,
        -2 * x * y, 1 - 2 * y * y, -2 * y * z, 0,
        -2 * x * z, -2 * y * z, 1 - 2 * z * z, 0,
        0, 0, 0, 1
      )
      const middles = new THREE.Box3().setFromPoints(parts.flatMap((part) => partCentreOnPlate(part.node) ?? []))
      const pivot = middles.isEmpty() ? new THREE.Vector3() : rotor.worldToLocal(middles.getCenter(new THREE.Vector3()))
      return changedPartPose(pose, aboutPoint(mirror, pivot))
    })
  }, [placeParts])

  /** Put a part back in line with its object, or at the size it was made, its middle where it was. */
  const resetPart = useCallback((objectId: number, member: PartMember, what: 'rotation' | 'scale') => {
    placeParts(objectId, [member], ({ node, pose }) => withPartCentreKept(node, pose, {
      position: pose.position,
      rotation: what === 'rotation' ? new THREE.Euler() : pose.rotation,
      scale: what === 'scale' ? new THREE.Vector3(1, 1, 1) : pose.scale
    }))
  }, [placeParts])

  const renamePart = useCallback(async (objectId: number, member: PartMember) => {
    const current = stateRef.current ? partName(stateRef.current, objectId, member) : null
    if (current === null) return
    const name = (await promptText({
      title: tr('editor.objects.rename-part-title'),
      label: tr('editor.objects.rename-part-label'),
      initialValue: current,
      confirmLabel: tr('common.rename')
    }))?.trim()
    if (!name || name === current) return
    recordHistory()
    setState((state) => (state ? withPartName(state, objectId, member, name) : state))
  }, [promptText, recordHistory, setState, stateRef])

  return { mirrorParts, resetPart, renamePart }
}

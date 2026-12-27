/**
 * Assembles selected objects into one object with several parts, as BambuStudio's menu item does
 * (`ObjectList::merge(true)`): every volume keeps its shape, name, kind, material, settings and
 * painting, and keeps its place among the others. Joining volumes into one mesh is another action
 * (`editorPartMerge.ts`).
 *
 * The result keeps no mesh of its own: all its geometry is added parts. A body is named after its
 * object, so one part standing in as the body would lose its name.
 */
import { tr } from '../../../localization/i18n'
import * as THREE from 'three'
import { printableMeshBox, rotorOf } from '../editorGeometry'
import { assertAddedPartLimit } from './addedPartLimit'
import type { EditorImportStore } from './editorImportStore'
import {
  addedPartHostId,
  effectiveBrimEars,
  effectiveHeightRanges,
  isObjectMarkedForRepair,
  type EditorBrimEar,
  type EditorHeightRange,
  type EditorInstance,
  type EditorState
} from './editorModel'
import { addStagedVolumes, isPrintedVolume, readObjectVolumes, stageVolumes, type ObjectVolume } from './objectVolumes'
import { stagePartsOnlyObject } from './partsOnlyObject'
import { instanceFilamentId, type FilamentResolver } from './paintSources'
import { belongsToCut } from './splitPartsToObject'

/** One object of the selection, with what is on screen for it. */
interface AssemblyMember {
  instance: EditorInstance
  group: THREE.Group
}

export interface ObjectAssemblyOptions {
  keys: readonly string[]
  plateIndex: number
  stateRef: { current: EditorState | null }
  groups: ReadonlyMap<string, THREE.Group>
  importStore: EditorImportStore
  resolveFilamentId?: FilamentResolver
  /** Called once, right before the state is changed. */
  recordHistory: () => void
}

export interface ObjectAssemblyResult {
  state: EditorState
  instance: EditorInstance
  /** How many objects went into it. */
  count: number
  /** The object ids they had, first selected first, for the settings that live outside the state. */
  sourceObjectIds: number[]
}

/**
 * Build the assembled object and return the new state, or null when there is nothing to assemble or
 * the project changed while the parts were staged.
 *
 * @throws with the reason to show when the selection cannot be assembled.
 */
export async function assembleObjects(options: ObjectAssemblyOptions): Promise<ObjectAssemblyResult | null> {
  const { stateRef, importStore } = options
  const state = stateRef.current
  const members = state ? assemblyMembers(state, options) : []
  if (!state || members.length < 2) return null
  // As in BambuStudio: a piece of a cut is linked to its other pieces, and this would break the link.
  if (members.some(({ instance }) => belongsToCut(state, instance))) {
    throw new Error(tr('editor.objects.assemble-cut'))
  }

  const bounds = new THREE.Box3()
  for (const { group } of members) bounds.union(printableMeshBox(group))
  if (bounds.isEmpty()) throw new Error(tr('editor.objects.assemble-no-geometry'))

  const center = bounds.getCenter(new THREE.Vector3())
  const frame = new THREE.Matrix4().makeTranslation(center.x, center.y, bounds.min.z)
  const volumes = readAssemblyVolumes(state, members, frame, options.resolveFilamentId)

  const keys = new Set(members.map(({ instance }) => instance.key))
  const remaining = state.plates.map((plate) => plate.index === options.plateIndex
    ? { ...plate, instances: plate.instances.filter((item) => !keys.has(item.key)) }
    : plate)
  assertAddedPartLimit(state, [{ hostId: null, count: volumes.length }], remaining)

  const importIds = await stageVolumes(importStore, volumes)
  const assembly = await stagePartsOnlyObject(importStore, tr('editor.objects.assembly-name'))
  // A late stage must not replace a project that was changed or closed meanwhile.
  if (stateRef.current !== state) return null

  options.recordHistory()
  // It stands on the bed, also when the objects were sunk into it, as in BambuStudio
  // (`ensure_on_bed` at the end of `ObjectList::merge`). Parts and ears are placed from its bottom.
  assembly.position.set(center.x, center.y, 0)
  assembly.filamentId = instanceFilamentId(members[0]!.instance, options.resolveFilamentId)
  assembly.printable = members.every(({ instance }) => instance.printable)
  const hostId = addedPartHostId(assembly)!

  const next: EditorState = {
    ...state,
    plates: remaining.map((plate) => plate.index === options.plateIndex
      ? { ...plate, instances: [...plate.instances, assembly] }
      : plate)
  }
  addStagedVolumes(next, hostId, volumes, importIds)

  const ears = members.flatMap((member) => earsInFrame(state, member, frame))
  if (ears.length > 0) next.brimEars = { ...next.brimEars, [hostId]: ears }
  // A repair is done when the project is saved, so it has to be asked of the new object as well.
  if (members.some(({ instance }) => isObjectMarkedForRepair(state, addedPartHostId(instance) ?? 0))) {
    next.repairedObjectIds = [...next.repairedObjectIds ?? [], hostId]
  }
  const ranges = joinHeightRanges(members.map(({ instance }) => effectiveHeightRanges(state, instance)))
  if (ranges.length > 0) next.heightRanges = { ...next.heightRanges, [hostId]: ranges }

  return {
    state: next,
    instance: assembly,
    count: members.length,
    sourceObjectIds: members.flatMap(({ instance }) => addedPartHostId(instance) ?? [])
  }
}

/** The selected objects that are on the plate and on screen, in selection order. */
function assemblyMembers(state: EditorState, options: ObjectAssemblyOptions): AssemblyMember[] {
  const plate = state.plates.find((entry) => entry.index === options.plateIndex)
  return options.keys.flatMap((key) => {
    const instance = plate?.instances.find((entry) => entry.key === key)
    const group = options.groups.get(key)
    return instance && group ? [{ instance, group }] : []
  })
}

/** Every member's volumes in the new object's space: printed ones first, as the slicer orders them. */
function readAssemblyVolumes(
  state: EditorState,
  members: readonly AssemblyMember[],
  frame: THREE.Matrix4,
  resolveFilamentId: FilamentResolver | undefined
): ObjectVolume[] {
  const volumes = members.flatMap(({ instance, group }) => {
    const read = readObjectVolumes(state, instance, group, undefined, { frame, resolveFilamentId })
    if (!read) throw new Error(tr('editor.objects.assemble-failed'))
    return read
  })
  return [...volumes.filter(isPrintedVolume), ...volumes.filter((volume) => !isPrintedVolume(volume))]
}

/** An object's brim ears in another space. An ear's size is not scaled, as in BambuStudio. */
function earsInFrame(state: EditorState, { instance, group }: AssemblyMember, frame: THREE.Matrix4): EditorBrimEar[] {
  const toFrame = frame.clone().invert().multiply(rotorOf(group).matrixWorld)
  return effectiveBrimEars(state, instance).map((ear) => {
    const point = new THREE.Vector3(ear.x, ear.y, ear.z).applyMatrix4(toFrame)
    return { ...ear, x: point.x, y: point.y, z: point.z }
  })
}

/**
 * The height ranges of several objects as one list. Where two overlap the first object's stays,
 * because an object's ranges may not overlap.
 */
export function joinHeightRanges(lists: ReadonlyArray<readonly EditorHeightRange[]>): EditorHeightRange[] {
  const joined: EditorHeightRange[] = []
  for (const range of lists.flat()) {
    const overlaps = joined.some((entry) => range.minZ < entry.maxZ && entry.minZ < range.maxZ)
    if (!overlaps) joined.push({ ...range, settings: { ...range.settings } })
  }
  return joined.sort((a, b) => a.minZ - b.minZ)
}

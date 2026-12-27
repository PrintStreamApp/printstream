/**
 * An object's volumes read one by one, and an object's volume list written back.
 *
 * The geometry actions that regroup parts (Assemble, Split, Merge into Single Part) all work on
 * whole volumes: name, kind, material, settings, shape and painting together. A volume they create
 * is a session-added part with a staged mesh of its own, so it can be edited and saved before the
 * project was ever written.
 */
import * as THREE from 'three'
import { isNonRenderableThreeMfPartSubtype } from '@printstream/shared'
import { stageAddedPartGeometry } from './addedParts'
import { assertAddedPartLimit } from './addedPartLimit'
import { addPartCopies, readPartCopies, type PartCopySource } from './clonePart'
import type { EditorImportStore } from './editorImportStore'
import { inBatches } from './inBatches'
import {
  addedPartHostId,
  effectiveAddedParts,
  effectivePartFilamentId,
  withRemovedParts,
  type EditorAddedPart,
  type EditorInstance,
  type EditorState
} from './editorModel'
import { instanceFilamentId, type FilamentResolver } from './paintSources'
import { samePartMember, type PartMember } from './selectionModel'

/** A volume as a copy can be made of it, with the part it was read from. */
export interface ObjectVolume extends PartCopySource {
  member: PartMember
}

/** Whether a volume is printed geometry rather than a modifier, negative part or support aid. */
export function isPrintedVolume(volume: Pick<PartCopySource, 'part'>): boolean {
  return !isNonRenderableThreeMfPartSubtype(volume.part.subtype)
}

/** Every volume of an object in list order, including a body that has no row of its own. */
export function objectVolumeMembers(state: EditorState, instance: EditorInstance): PartMember[] {
  return [
    ...(instance.parts.length === 0 && !instance.bodyRemoved ? [{ kind: 'body' } as PartMember] : []),
    ...instance.parts.map((part): PartMember => ({ kind: 'baked', partIndex: part.partIndex })),
    ...effectiveAddedParts(state, instance).map((part): PartMember => ({ kind: 'added', key: part.key }))
  ]
}

/**
 * Read `members` off the object on screen, in their order.
 *
 * A printed volume gets its material stated, because away from this object it has nothing left to
 * inherit it from. Returns null when a volume is not drawn (yet): leaving it out would delete it.
 *
 * @param frame The space to place the volumes in, as a world matrix. Defaults to the object's own.
 */
export function readObjectVolumes(
  state: EditorState,
  instance: EditorInstance,
  group: THREE.Object3D,
  members: readonly PartMember[] = objectVolumeMembers(state, instance),
  options: { frame?: THREE.Matrix4; resolveFilamentId?: FilamentResolver } = {}
): ObjectVolume[] | null {
  const volumes: ObjectVolume[] = []
  for (const member of members) {
    const copy = readPartCopies(state, instance, group, [member], options.frame)[0]
    if (!copy) return null

    const inherited = instanceFilamentId(instance, options.resolveFilamentId)
    const own = effectivePartFilamentId(copy.part, inherited)
    const filamentId = own == null || !options.resolveFilamentId ? own : options.resolveFilamentId(own) ?? inherited
    volumes.push({
      ...copy,
      member,
      part: isPrintedVolume(copy) ? { ...copy.part, filamentId } : copy.part
    })
  }
  return volumes
}

/** Stage a mesh of its own for each volume and return the import ids in the same order. */
export async function stageVolumes(store: EditorImportStore, volumes: readonly PartCopySource[]): Promise<string[]> {
  const staged = await inBatches(volumes, ({ part }) =>
    stageAddedPartGeometry(store, { kind: 'soup', soup: part.soup, name: part.name }, 0))
  return staged.map((entry) => entry.importId)
}

/** Staged volumes as parts of `hostId`. Writes their painting into `state`, like the other copy actions. */
export function addStagedVolumes(
  state: EditorState,
  hostId: number,
  volumes: readonly PartCopySource[],
  importIds: readonly string[]
): EditorAddedPart[] {
  return addPartCopies(state, hostId, volumes.map((source, index) => ({
    source, importId: importIds[index]!, offset: new THREE.Vector3()
  })))
}

/** One entry of an object's new volume list: a volume that stays as it is, or one to create. */
export type VolumeListEntry = { keep: PartMember } | { create: PartCopySource }

/**
 * The same list with every printed file part that follows a created volume created again as well.
 *
 * Created volumes always come after the parts of the file, and where two printed volumes overlap
 * the later one wins. A part left in front of a piece it used to follow would lose that overlap, so
 * a sign's letters would come out in the colour of the plate they sit in.
 *
 * @param read Reads a volume off the screen, or null when it must stay where it is.
 */
export function keepPrintedOrder(
  entries: readonly VolumeListEntry[],
  read: (member: PartMember) => PartCopySource | null
): VolumeListEntry[] {
  let hasCreated = false
  return entries.map((entry) => {
    if ('create' in entry) {
      hasCreated = true
      return entry
    }
    const volume = hasCreated && entry.keep.kind !== 'added' ? read(entry.keep) : null
    return volume ? { create: volume } : entry
  })
}

/**
 * Stage a mesh for each created volume of an object's new list and return the import ids in order.
 *
 * @throws before anything is staged when the project could not hold the result.
 */
export async function stageVolumeList(
  store: EditorImportStore,
  state: EditorState,
  instance: EditorInstance,
  entries: readonly VolumeListEntry[]
): Promise<string[]> {
  const count = entries.filter((entry) => 'create' in entry || entry.keep.kind === 'added').length
  assertAddedPartLimit(state, [{ hostId: addedPartHostId(instance), count }])
  return stageVolumes(store, entries.flatMap((entry) => 'create' in entry ? [entry.create] : []))
}

/**
 * Write an object's new volume list: the kept ones stay, the created ones are added in their place,
 * and the rest go. Applies to every copy of the object.
 *
 * Writes into `state`'s maps in place, so the caller records its undo step first.
 *
 * @param importIds The staged mesh of each created volume, in list order.
 * @returns the new state and the created parts, in list order.
 */
export function writeVolumeList(
  state: EditorState,
  instance: EditorInstance,
  entries: readonly VolumeListEntry[],
  importIds: readonly string[]
): { state: EditorState; created: EditorAddedPart[] } {
  const hostId = addedPartHostId(instance)!
  const kept = entries.flatMap((entry) => 'keep' in entry ? [entry.keep] : [])
  const isKept = (member: PartMember) => kept.some((entry) => samePartMember(entry, member))
  const previousAdded = effectiveAddedParts(state, instance)

  const created = addStagedVolumes(state, hostId, entries.flatMap((entry) => 'create' in entry ? [entry.create] : []), importIds)
  const queue = [...created]
  state.addedParts = {
    ...state.addedParts,
    [hostId]: entries.flatMap((entry) => {
      if ('create' in entry) return [queue.shift()!]
      const { keep } = entry
      return keep.kind === 'added' ? previousAdded.filter((part) => part.key === keep.key) : []
    })
  }

  const removed = new Set(instance.parts.map((part) => part.partIndex)
    .filter((partIndex) => !isKept({ kind: 'baked', partIndex })))
  // The new list is known to print something, so the removal's own check is answered here.
  let next = withRemovedParts(state, hostId, removed, 1) ?? { ...state }
  if (instance.parts.length === 0 && !instance.bodyRemoved && !isKept({ kind: 'body' })) {
    next = { ...next, plates: next.plates.map((plate) => ({
      ...plate,
      instances: plate.instances.map((item) => addedPartHostId(item) === hostId ? withoutBody(item) : item)
    })) }
  }
  return { state: next, created }
}

/** The instance once its body has gone, along with what the body was made from. */
export function withoutBody(instance: EditorInstance): EditorInstance {
  const next = { ...instance, bodyRemoved: true }
  delete next.textInfo
  delete next.svgPart
  delete next.svgOrigin
  delete next.meshSource
  return next
}

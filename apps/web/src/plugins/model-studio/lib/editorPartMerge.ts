/**
 * Joins the selected parts of an object into one part (BambuStudio's "Merge into Single Part",
 * `ModelObject::merge_volumes`). The painting follows its faces, and a part in another material than
 * the result keeps it as colour paint, because one part prints in one material.
 */
import * as THREE from 'three'
import { isNonRenderableThreeMfPartSubtype } from '@printstream/shared'
import { withCentredOrigin, type PartCopySource } from './clonePart'
import { bodyPartSubtype, effectiveAddedParts, type EditorInstance, type EditorState } from './editorModel'
import type { MeshToolRunOptions } from './meshToolWorkerClient'
import { isPrintedVolume, keepPrintedOrder, objectVolumeMembers, readObjectVolumes,
  type ObjectVolume, type VolumeListEntry } from './objectVolumes'
import { carryPaint } from './paintReprojectClient'
import { joinSourceSoups, type FilamentResolver } from './paintSources'
import type { PaintSource } from './paintReproject'
import { selectionHasMember, type PartMember } from './selectionModel'
import { belongsToCut } from './splitPartsToObject'

/** The name BambuStudio gives the joined part. It is stored in the project, so it is not translated. */
const MERGED_PART_NAME = 'Merged Parts'

export interface PartMergePlan {
  entries: VolumeListEntry[]
  count: number
  /** Whether some of the painting was too fine to carry over exactly. */
  coarsened: boolean
}

/**
 * Whether the selection can be joined: two or more parts, all of them printed, of an object that is
 * no piece of a cut. BambuStudio also joins helper volumes, which makes them print.
 */
export function canMergeParts(
  state: EditorState | null,
  instance: EditorInstance | undefined,
  members: readonly PartMember[]
): boolean {
  if (!state || !instance || members.length < 2 || belongsToCut(state, instance)) return false
  return members.every((member) => isPrintedMember(state, instance, member))
}

/** Whether a part is printed geometry rather than a helper volume. */
export function isPrintedMember(state: EditorState, instance: EditorInstance, member: PartMember): boolean {
  const subtype = member.kind === 'body'
    ? bodyPartSubtype(state, instance)
    : member.kind === 'added'
      ? effectiveAddedParts(state, instance).find((part) => part.key === member.key)?.subtype
      : instance.parts.find((part) => part.partIndex === member.partIndex)?.subtype
  return !isNonRenderableThreeMfPartSubtype(subtype ?? null)
}

/** A volume's triangles in its object's space, with the painting and material that go with them. */
function paintSource({ part, paint }: ObjectVolume): PaintSource {
  const soup = part.soup.slice()
  const toObject = new THREE.Matrix4().compose(part.position, new THREE.Quaternion().setFromEuler(part.rotation), part.scale)
  new THREE.BufferAttribute(soup, 3).applyMatrix4(toObject)
  return { soup, paint, filamentId: part.filamentId ?? 1 }
}

/**
 * The source's triangles as the joined mesh needs them. Mirroring turns every triangle inside out,
 * which a mirrored part's placement makes up for and one shared mesh cannot, so they are turned
 * back. The painting is then found again by place, not by corner order.
 */
function outwardFacing(source: PaintSource, { part }: ObjectVolume): PaintSource {
  if (part.scale.x * part.scale.y * part.scale.z > 0) return source
  const soup = source.soup.slice()
  for (let start = 0; start < soup.length; start += 9) {
    soup.copyWithin(start + 3, start + 6, start + 9)
    soup.set(source.soup.subarray(start + 3, start + 6), start + 6)
  }
  return { ...source, soup }
}

/**
 * Plan the merge of `members`. The joined part comes first in the object and takes the settings and
 * material of the last selected part in list order, both as in BambuStudio.
 *
 * @returns null when the parts are not all on screen.
 */
export async function planPartMerge(
  state: EditorState,
  instance: EditorInstance,
  group: THREE.Object3D,
  members: readonly PartMember[],
  resolveFilamentId?: FilamentResolver,
  run: MeshToolRunOptions = {}
): Promise<PartMergePlan | null> {
  const all = objectVolumeMembers(state, instance)
  const volumes = readObjectVolumes(state, instance, group, all, { resolveFilamentId })
  const merged = volumes?.filter((volume) => selectionHasMember(members, volume.member)) ?? []
  const last = merged[merged.length - 1]
  if (!volumes || !last || merged.length < 2) return null

  const sources = merged.map(paintSource)
  const joinedSoup = joinSourceSoups(sources.map((source, index) => outwardFacing(source, merged[index]!)))
  const { soup, paint, coarsened } = await carryPaint(joinedSoup, sources, last.part.filamentId ?? 1, run)
  const joined: PartCopySource = {
    part: {
      name: MERGED_PART_NAME,
      subtype: 'normal_part',
      filamentId: last.part.filamentId,
      ...(last.part.settings ? { settings: { ...last.part.settings } } : {}),
      position: new THREE.Vector3(),
      rotation: new THREE.Euler(),
      scale: new THREE.Vector3(1, 1, 1),
      soup
    },
    paint
  }

  const rest = volumes.filter((volume) => !merged.includes(volume))
  const entries: VolumeListEntry[] = [
    { create: withCentredOrigin(joined) },
    ...rest.map((volume): VolumeListEntry => ({ keep: volume.member }))
  ]
  return {
    entries: keepPrintedOrder(entries, (member) => {
      const volume = volumes[all.indexOf(member)]
      return volume && isPrintedVolume(volume) ? volume : null
    }),
    count: merged.length,
    coarsened
  }
}

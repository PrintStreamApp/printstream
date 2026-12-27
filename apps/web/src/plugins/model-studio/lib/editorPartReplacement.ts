/**
 * Replaces one part of an object with the mesh of another file, as BambuStudio's "Replace with..."
 * does on a part (`Plater.cpp:16064`).
 *
 * Only that part changes. It keeps its name, type, material, settings and place, and every other
 * part, cut-out and modifier stays. Two things differ from Studio on purpose. The painting is carried
 * to the new mesh where the two surfaces coincide, where Studio copies it by triangle number and so
 * paints whatever face took that number. And a part whose file is not known, such as one made in the
 * editor, is replaced middle on middle with the undersides level, where Studio takes the unknown file
 * to have been drawn around zero. With the middles level in height as well, a taller part would sink,
 * and standing the object back on the bed would then lift every other part off it.
 */
import * as THREE from 'three'
import type { MeshSource } from '@printstream/shared/three-mf'
import { withoutCollapsedTriangles } from './clonePart'
import { addedPartHostId, type EditorInstance, type EditorState } from './editorModel'
import type { MeshToolRunOptions } from './meshToolWorkerClient'
import {
  isPrintedVolume, keepPrintedOrder, objectVolumeMembers, readObjectVolumes, writeVolumeList,
  type ObjectVolume, type VolumeListEntry
} from './objectVolumes'
import type { PaintByKey } from './paintReproject'
import { carryPaint } from './paintReprojectClient'
import type { FilamentResolver } from './paintSources'
import { samePartMember, type PartMember } from './selectionModel'

/** What a replacement will change, worked out before anything does. */
export interface PartReplacementPlan {
  entries: VolumeListEntry[]
  /** Where the replacement comes among the entries' created parts. */
  replacementIndex: number
  /** The object's printed triangles afterwards, in its own space, to stand it on the bed with. */
  printedSoup: Float32Array
  /** The same before the replacement, to keep a sunk object as deep as it was. */
  printedSoupBefore: Float32Array
  /** Whether some of the painting was too fine to carry over exactly, which the user is told. */
  coarsened: boolean
}

/**
 * The part an object-level Replace means, or null when it can only mean the whole object: the one
 * printed part of an object whose other parts are cut-outs, modifiers and support aids.
 */
export function soleReplaceablePart(state: EditorState, instance: EditorInstance, group: THREE.Object3D): PartMember | null {
  const volumes = readObjectVolumes(state, instance, group)
  if (!volumes || volumes.length < 2) return null
  const printed = volumes.filter(isPrintedVolume)
  return printed.length === 1 ? printed[0]!.member : null
}

/** A mesh to put in a part's place, and which file it came from where that is known. */
export interface ReplacementMesh {
  soup: Float32Array
  source?: MeshSource
}

/**
 * Where the new mesh's origin belongs in the old part's own coordinates.
 *
 * With both files known it is the point that has the same coordinates in both, as in BambuStudio.
 * Otherwise the middles are level sideways and the undersides level in height.
 */
function originInOldPart(part: ObjectVolume['part'], mesh: ReplacementMesh): THREE.Vector3 {
  if (part.meshSource && mesh.source) {
    const [from, to] = [part.meshSource.offset, mesh.source.offset]
    return new THREE.Vector3(to.x - from.x, to.y - from.y, to.z - from.z)
  }

  const oldBox = new THREE.Box3().setFromArray(part.soup)
  const newBox = new THREE.Box3().setFromArray(mesh.soup)
  const origin = oldBox.getCenter(new THREE.Vector3()).sub(newBox.getCenter(new THREE.Vector3()))
  return origin.setZ(oldBox.min.z - newBox.min.z)
}

/** The old part's triangles and placement with its origin where the new mesh has its own. */
function alignedWithMesh(volume: ObjectVolume, mesh: ReplacementMesh): { soup: Float32Array; position: THREE.Vector3 } {
  const { part } = volume
  const origin = originInOldPart(part, mesh)

  const soup = part.soup.slice()
  new THREE.BufferAttribute(soup, 3).applyMatrix4(new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z))
  return { soup, position: part.position.clone().add(origin.multiply(part.scale).applyEuler(part.rotation)) }
}

/** A volume's triangles in its object's own space. */
function inObjectSpace({ part }: Pick<ObjectVolume, 'part'>): Float32Array {
  const soup = part.soup.slice()
  new THREE.BufferAttribute(soup, 3).applyMatrix4(
    new THREE.Matrix4().compose(part.position, new THREE.Quaternion().setFromEuler(part.rotation), part.scale)
  )
  return soup
}

function joined(soups: readonly Float32Array[]): Float32Array {
  const all = new Float32Array(soups.reduce((total, soup) => total + soup.length, 0))
  let offset = 0
  for (const soup of soups) {
    all.set(soup, offset)
    offset += soup.length
  }
  return all
}

/**
 * Plan replacing `member` with `mesh`.
 *
 * @returns null when the object's parts are not all on screen, or the part is gone.
 */
export async function planPartReplacement(
  state: EditorState,
  instance: EditorInstance,
  group: THREE.Object3D,
  member: PartMember,
  mesh: ReplacementMesh,
  resolveFilamentId?: FilamentResolver,
  run: MeshToolRunOptions = {}
): Promise<PartReplacementPlan | null> {
  const all = objectVolumeMembers(state, instance)
  const volumes = readObjectVolumes(state, instance, group, all, { resolveFilamentId })
  const target = volumes?.find((volume) => samePartMember(volume.member, member))
  if (!volumes || !target) return null

  const before = alignedWithMesh(target, mesh)
  const filamentId = target.part.filamentId ?? 1
  const carried = await carryPaint(mesh.soup, [{ soup: before.soup, paint: target.paint, filamentId }], filamentId, run)
  const { soup, paint }: { soup: Float32Array; paint: PaintByKey } = withoutCollapsedTriangles(carried.soup, carried.paint)
  // The new mesh is neither the text nor the artwork the old one was made from.
  const { textInfo: _text, svgPart: _svg, bambuShape: _shape, meshSource: _source, ...kept } = target.part
  const created = {
    part: { ...kept, soup, position: before.position, ...(mesh.source ? { meshSource: mesh.source } : {}) },
    paint
  }

  const entries = all.map((entry): VolumeListEntry => samePartMember(entry, member) ? { create: created } : { keep: entry })
  const printed = volumes.map((volume) => volume === target ? { ...volume, ...created } : volume).filter(isPrintedVolume)
  const ordered = keepPrintedOrder(entries, (entry) => {
    const volume = volumes[all.indexOf(entry)]
    return volume && isPrintedVolume(volume) ? volume : null
  })
  return {
    entries: ordered,
    replacementIndex: ordered.flatMap((entry) => 'create' in entry ? [entry.create] : []).indexOf(created),
    printedSoup: joined(printed.map(inObjectSpace)),
    printedSoupBefore: joined(volumes.filter(isPrintedVolume).map(inObjectSpace)),
    coarsened: carried.coarsened
  }
}

/**
 * Write a planned replacement into the state, with the import ids of its created parts in order.
 * Returns the new state and the part that took the old one's place.
 */
export function commitPartReplacement(
  state: EditorState, instance: EditorInstance, plan: PartReplacementPlan, importIds: readonly string[]
): { state: EditorState; hostId: number; partKey: string } {
  const written = writeVolumeList(state, instance, plan.entries, importIds)
  return { state: written.state, hostId: addedPartHostId(instance)!, partKey: written.created[plan.replacementIndex]!.key }
}

/**
 * Decides what the editor's two Split actions make of an object, following BambuStudio.
 *
 * To parts (`ModelVolume::split`) takes each printed part apart where it is not connected. The
 * pieces stay in the object, in the material, settings and painting of the part they came from, and
 * every other volume stays as it is.
 *
 * To objects (`ModelObject::split`) gives each part of a multi-part object an object of its own.
 * Only an object of a single part is taken apart by what is connected. Helper volumes belong to no
 * one part, so they are left behind and counted. An object with one printed part among helper volumes
 * is not split at all.
 */
import { tr } from '../../../localization/i18n'
import * as THREE from 'three'
import { shiftedMeshSource } from '@printstream/shared/three-mf'
import { MAX_ADDED_PARTS } from '@printstream/shared'
import { withCentredOrigin, withoutCollapsedTriangles, type PartCopySource } from './clonePart'
import type { EditorImportStore } from './editorImportStore'
import {
  addedPartHostId,
  duplicateInstance,
  instanceFromStagedImport,
  instancePlacementTransform,
  isObjectMarkedForRepair,
  placeInstanceByTransform,
  supportPaintKey,
  type EditorInstance,
  type EditorState
} from './editorModel'
import { connectedTriangleGroups, rebaseTriangleSoup, triangleSoupToBinaryStl, trianglesOfSoup } from './meshCut'
import { inBatches } from './inBatches'
import { isPrintedVolume, keepPrintedOrder, objectVolumeMembers, readObjectVolumes,
  type ObjectVolume, type VolumeListEntry } from './objectVolumes'
import { withMeshPaint, type FilamentResolver } from './paintSources'
import { TRIANGLE_PAINT_SOURCES } from './meshParseCore'
import type { PaintByKey } from './paintReproject'
import { createThreeMfMatrix } from './threeMfScene'
import { selectionHasMember, type PartMember } from './selectionModel'

/** The paint of some of a mesh's triangles, numbered as the piece numbers them. */
function paintOfTriangles(paint: PaintByKey, triangles: readonly number[]): PaintByKey {
  const picked: PaintByKey = {}
  for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
    const codes = paint[userDataKey]
    if (!codes) continue
    const own: Record<number, string> = {}
    triangles.forEach((triangle, index) => {
      const code = codes[triangle]
      if (code !== undefined) own[index] = code
    })
    if (Object.keys(own).length > 0) picked[userDataKey] = own
  }
  return picked
}

/** The connected pieces of a volume, largest first, or null when it is all one piece. */
export function splitVolume(volume: PartCopySource): PartCopySource[] | null {
  const groups = connectedTriangleGroups(volume.part.soup)
  if (groups.length < 2) return null

  // What it was typed or drawn from describes the whole, so no piece can be reopened from it.
  const { textInfo: _textInfo, svgPart: _svgPart, bambuShape: _bambuShape, ...part } = volume.part
  return groups.map((triangles, index) => ({
    part: {
      ...part,
      name: `${part.name}_${index + 1}`,
      soup: trianglesOfSoup(part.soup, triangles),
      ...(part.settings ? { settings: { ...part.settings } } : {})
    },
    paint: paintOfTriangles(volume.paint, triangles)
  }))
}

/** Whether a volume is a peg or a plug of a cut, which belongs to its cut face. */
function isCutConnector(instance: EditorInstance, member: PartMember): boolean {
  return member.kind === 'baked'
    && instance.parts.some((part) => part.partIndex === member.partIndex && part.cutConnector === true)
}

export interface PartsSplitPlan {
  entries: VolumeListEntry[]
  /** How many printed parts the object has afterwards. */
  printedCount: number
}

/**
 * Plan Split to parts.
 *
 * @param chosen The parts to take apart, which is how BambuStudio does it; all of them when left out.
 * @throws with the reason to show when there is nothing to take apart.
 */
export function planSplitToParts(
  state: EditorState,
  instance: EditorInstance,
  group: THREE.Object3D,
  chosen?: readonly PartMember[]
): PartsSplitPlan {
  const members = objectVolumeMembers(state, instance)
  const volumes = readObjectVolumes(state, instance, group, members)
  if (!volumes) throw new Error(tr('editor.split.parts-failed'))

  let pieceCount = 0
  const entries = volumes.flatMap((volume): VolumeListEntry[] => {
    const isChosen = chosen === undefined || selectionHasMember(chosen, volume.member)
    const canSplit = isChosen && isPrintedVolume(volume) && !isCutConnector(instance, volume.member)
    const pieces = canSplit ? splitVolume(volume) : null
    if (!pieces) return [{ keep: volume.member }]
    pieceCount += pieces.length
    return pieces.map((piece) => ({ create: withCentredOrigin(piece) }))
  })
  if (pieceCount === 0) {
    const isSinglePart = !chosen && volumes.filter(isPrintedVolume).length < 2
    throw new Error(isSinglePart
      ? tr('editor.split.single-part', { name: instance.name })
      : tr('editor.split.no-loose-parts', { name: instance.name }))
  }

  const volumeOf = (member: PartMember) => volumes[members.indexOf(member)]
  return {
    entries: keepPrintedOrder(entries, (member) => {
      const volume = volumeOf(member)
      return volume && isPrintedVolume(volume) && !isCutConnector(instance, member) ? volume : null
    }),
    printedCount: entries.filter((entry) => 'create' in entry || isPrintedVolume(volumeOf(entry.keep)!)).length
  }
}

/** One object that Split to objects makes, before it is staged. */
export interface ObjectPiece {
  name: string
  /** The material it prints in. */
  filamentId: number | null
  /** Settings the part had of its own, which become the object's. */
  settings: Record<string, string>
  /** Its mesh in its own space: centred over its origin and standing on z = 0. */
  soup: Float32Array
  paint: PaintByKey
  /** From that space to the source object's. */
  toSource: THREE.Matrix4
  textInfo?: EditorInstance['textInfo']
  svgPart?: EditorInstance['svgPart']
  svgOrigin?: EditorInstance['svgOrigin']
  meshSource?: EditorInstance['meshSource']
}

export interface ObjectsSplitPlan {
  pieces: ObjectPiece[]
  /** Helper volumes that go with none of the new objects. */
  discardedHelpers: number
}

/**
 * Plan Split to objects.
 *
 * @throws with the reason to show when there is nothing to take apart, or too much.
 */
export function planSplitToObjects(
  state: EditorState,
  instance: EditorInstance,
  group: THREE.Object3D,
  resolveFilamentId?: FilamentResolver
): ObjectsSplitPlan {
  const volumes = readObjectVolumes(state, instance, group, undefined, { resolveFilamentId })
  if (!volumes) throw new Error(tr('editor.split.failed'))

  const printed = volumes.filter(isPrintedVolume)
  const single = volumes.length === 1 ? printed[0] : undefined
  const parts = single
    ? (splitVolume(single) ?? []).map((piece, index) => ({ ...piece, part: { ...piece.part, name: `${instance.name}_${index + 1}` } }))
    : printed
  // One new object would be the old one without its helper volumes. BambuStudio changes nothing then.
  if (parts.length < 2) {
    throw new Error(single
      ? tr('editor.split.single-part', { name: instance.name })
      : tr('editor.split.one-printed-part', { name: instance.name }))
  }
  if (parts.length > MAX_ADDED_PARTS) {
    throw new Error(tr('editor.split.too-many-objects', { name: instance.name, count: parts.length }))
  }
  return { pieces: parts.map(objectPiece), discardedHelpers: volumes.length - printed.length }
}

/** A part as an object of its own, with its mesh where staging an object puts it. */
function objectPiece({ part, paint }: PartCopySource | ObjectVolume): ObjectPiece {
  const toPart = new THREE.Matrix4().compose(part.position, new THREE.Quaternion().setFromEuler(part.rotation), part.scale)
  const soup = part.soup.slice()
  const { offset } = rebaseTriangleSoup(soup)
  const exact = withoutCollapsedTriangles(soup, paint)
  return {
    name: part.name,
    filamentId: part.filamentId ?? null,
    settings: { ...part.settings },
    soup: exact.soup,
    paint: exact.paint,
    toSource: toPart.multiply(new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z)),
    ...(part.textInfo ? { textInfo: part.textInfo } : {}),
    ...(part.svgPart ? { svgPart: part.svgPart, svgOrigin: { x: -offset.x, y: -offset.y, z: -offset.z } } : {}),
    ...(part.meshSource ? { meshSource: shiftedMeshSource(part.meshSource, offset) } : {})
  }
}

/** Stage each piece's mesh as an object of its own. */
export function stageObjectPieces(store: Pick<EditorImportStore, 'stageFile'>, pieces: readonly ObjectPiece[]) {
  return inBatches(pieces, (piece) => store.stageFile(
    new File([triangleSoupToBinaryStl(piece.soup)], `${piece.name}.stl`, { type: 'application/octet-stream' }), 'object'))
}

/** The twelve numbers that stand a piece where it was in one copy of the source, resting on the bed. */
function piecePlacement(source: EditorInstance, piece: ObjectPiece): number[] {
  const matrix = createThreeMfMatrix(instancePlacementTransform(source)).multiply(piece.toSource)
  const point = new THREE.Vector3()
  let lowest = Infinity
  for (let index = 0; index < piece.soup.length; index += 3) {
    lowest = Math.min(lowest, point.fromArray(piece.soup, index).applyMatrix4(matrix).z)
  }
  const e = matrix.elements
  return [e[0]!, e[1]!, e[2]!, e[4]!, e[5]!, e[6]!, e[8]!, e[9]!, e[10]!, e[12]!, e[13]!,
    e[14]! - (Number.isFinite(lowest) ? lowest : 0)]
}

/**
 * Replace every copy of the source object with the new ones, which stay linked copies of each other
 * as the source's were (BambuStudio gives each new object all the instances of the old one).
 *
 * @returns the new state, the new object ids in piece order, and the instances that took the place
 *   of `source`.
 */
export function writeObjectPieces(
  state: EditorState,
  source: EditorInstance,
  pieces: readonly ObjectPiece[],
  staged: ReadonlyArray<Parameters<typeof instanceFromStagedImport>[0]>,
  meshUrl: EditorImportStore['meshUrl']
): { state: EditorState; objectIds: number[]; instances: EditorInstance[] } {
  const sourceId = addedPartHostId(source)
  const models = pieces.map((piece, index) => {
    const model = instanceFromStagedImport(staged[index]!, meshUrl)
    model.name = piece.name
    model.nameOverridden = true
    model.filamentId = piece.filamentId
    if (piece.textInfo) model.textInfo = piece.textInfo
    if (piece.svgPart) model.svgPart = piece.svgPart
    if (piece.svgOrigin) model.svgOrigin = piece.svgOrigin
    if (piece.meshSource) model.meshSource = piece.meshSource
    return model
  })

  let instances: EditorInstance[] = []
  const standIn = (copy: EditorInstance): EditorInstance[] => {
    const placed = models.map((model, index) => {
      const instance = duplicateInstance(model)
      placeInstanceByTransform(instance, piecePlacement(copy, pieces[index]!))
      instance.printable = copy.printable
      return instance
    })
    if (copy.key === source.key) instances = placed
    return placed
  }
  let next: EditorState = {
    ...state,
    plates: state.plates.map((plate) => ({
      ...plate,
      instances: plate.instances.flatMap((item) =>
        item.key === source.key || (sourceId != null && addedPartHostId(item) === sourceId) ? standIn(item) : [item])
    }))
  }

  const objectIds = models.map((model) => addedPartHostId(model)!)
  objectIds.forEach((objectId, index) => {
    next = withMeshPaint(next, supportPaintKey(objectId, 0), pieces[index]!.paint)
  })
  // A repair is done when the project is saved, so it has to be asked of the new objects as well.
  if (sourceId != null && isObjectMarkedForRepair(state, sourceId)) {
    next = { ...next, repairedObjectIds: [...next.repairedObjectIds ?? [], ...objectIds] }
  }
  return { state: next, objectIds, instances }
}

/**
 * Copies parts inside their own object (BambuStudio's Clone on a part).
 *
 * A copy is a session-added volume built from the mesh on screen. Its triangles keep their order, so
 * painting copies across by triangle number, and a transform that is more than move, turn and scale
 * is written into the mesh instead, because an added volume cannot store one.
 */
import { meshPaintKey } from './meshPaintKey'
import * as THREE from 'three'
import { shiftedMeshSource } from '@printstream/shared/three-mf'
import { isViewportAidMesh, rotorOf } from '../editorGeometry'
import { BODY_PART_INDEX, addedPartHostId, addedPartPaintKey, bodyPartSubtype, effectiveAddedParts, nextInstanceKey,
  partSlotKey, type EditorAddedPart, type EditorInstance, type EditorState } from './editorModel'
import { remapBaseMaterialPaint } from './materialReplacement'
import { collectMeshPaint, TRIANGLE_PAINT_SOURCES } from './meshParseCore'
import { partMemberOfMesh } from './partSplitGeometry'
import { samePartMember, type PartMember } from './selectionModel'
import { decomposeExactly } from './threeMfPartTransform'
import { canonicalThreeMfPartSubtype } from '@printstream/shared'

import type { PaintByKey } from './paintReproject'

/** Everything a copy takes from its source, apart from where it goes and its own staged mesh. */
export interface PartCopySource {
  part: Omit<EditorAddedPart, 'key' | 'importId'>
  paint: PaintByKey
}

/** A mesh's triangles as nine numbers each, in the order paint refers to them by. */
function meshTriangles(geometry: THREE.BufferGeometry): Float32Array {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry
  const triangles = Float32Array.from(flat.getAttribute('position').array)
  if (flat !== geometry) flat.dispose()
  return triangles
}

/**
 * Leave out triangles with two corners in one spot, renumbering the paint to match. Saving a mesh drops
 * them, and paint is kept by triangle number, so one left in would shift all the paint after it.
 */
export function withoutCollapsedTriangles(soup: Float32Array, paint: PaintByKey): { soup: Float32Array; paint: PaintByKey } {
  const isSameCorner = (a: number, b: number) => [0, 1, 2].every((axis) => soup[a + axis] === soup[b + axis])
  const kept: number[] = []
  for (let start = 0; start + 8 < soup.length; start += 9) {
    const isCollapsed = isSameCorner(start, start + 3) || isSameCorner(start + 3, start + 6) || isSameCorner(start + 6, start)
    if (!isCollapsed) kept.push(start / 9)
  }
  if (kept.length * 9 === soup.length) return { soup, paint }

  const compact = new Float32Array(kept.length * 9)
  kept.forEach((triangle, index) => compact.set(soup.subarray(triangle * 9, triangle * 9 + 9), index * 9))
  const renumbered = Object.fromEntries(Object.entries(paint).map(([key, codes]) => [
    key,
    Object.fromEntries(kept.flatMap((triangle, index) => codes?.[triangle] === undefined ? [] : [[index, codes[triangle]]]))
  ])) as PaintByKey
  return { soup: compact, paint: renumbered }
}

/** The volume with its origin at another point of its own space, standing where it stood. */
function withOriginAt(volume: PartCopySource, origin: THREE.Vector3): PartCopySource {
  const soup = volume.part.soup.slice()
  for (let index = 0; index < soup.length; index += 3) {
    soup[index] = soup[index]! - origin.x
    soup[index + 1] = soup[index + 1]! - origin.y
    soup[index + 2] = soup[index + 2]! - origin.z
  }
  const shift = origin.clone().multiply(volume.part.scale).applyEuler(volume.part.rotation)
  // The subtraction can round two corners into one, which staging would drop.
  const exact = withoutCollapsedTriangles(soup, volume.paint)
  return {
    part: {
      ...volume.part,
      soup: exact.soup,
      position: volume.part.position.clone().add(shift),
      ...(volume.part.meshSource ? { meshSource: shiftedMeshSource(volume.part.meshSource, origin) } : {})
    },
    paint: exact.paint
  }
}

/**
 * The volume with its origin in the middle of its shape, standing where it stood. The gizmo sits on
 * a part's origin, so a piece split off a larger part would otherwise turn about a point beside it.
 */
export function withCentredOrigin(volume: PartCopySource): PartCopySource {
  const box = new THREE.Box3().setFromArray(volume.part.soup)
  return box.isEmpty() ? volume : withOriginAt(volume, box.getCenter(new THREE.Vector3()))
}

/**
 * A body of text or artwork as a part. An object stands on its origin, while the Text and SVG tools
 * build a part around its own, so without this the first edit of the part would move it.
 */
function withAuthoredOrigin(volume: PartCopySource, instance: EditorInstance): PartCopySource {
  if (volume.part.svgPart && instance.svgOrigin) {
    const { x, y, z } = instance.svgOrigin
    return withOriginAt(volume, new THREE.Vector3(x, y, z))
  }
  return volume.part.textInfo || volume.part.svgPart ? withCentredOrigin(volume) : volume
}

/** The painting on a mesh: this session's edits where there are any, else what the file came with. */
export function currentPaint(state: EditorState, mesh: THREE.Mesh, paintKey: string | null): PaintByKey {
  const stored = collectMeshPaint(mesh.geometry.userData)
  const paint: PaintByKey = {}
  for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
    const edited = paintKey === null ? undefined : state[userDataKey]?.[paintKey]
    const original = stored[userDataKey] as Record<number, string> | undefined
    const codes = edited ?? (userDataKey === 'colorPaint' ? remapBaseMaterialPaint(state, original ?? null) : original)
    if (codes && Object.keys(codes).length > 0) paint[userDataKey] = { ...codes }
  }
  return paint
}

/** What a part is called and made of, from whichever of the three places the editor keeps it in. */
function describePart(
  state: EditorState, instance: EditorInstance, hostId: number, member: PartMember
): Omit<EditorAddedPart, 'key' | 'importId' | 'position' | 'rotation' | 'scale' | 'soup'> | null {
  if (member.kind === 'added') {
    const source = effectiveAddedParts(state, instance).find((part) => part.key === member.key)
    if (!source) return null
    const { key: _key, importId: _importId, position: _position, rotation: _rotation, scale: _scale, soup: _soup, ...rest } = source
    return { ...rest, ...(rest.settings ? { settings: { ...rest.settings } } : {}) }
  }

  const baked = member.kind === 'baked' ? instance.parts.find((part) => part.partIndex === member.partIndex) : null
  if (member.kind === 'baked' && !baked) return null
  // A body is text or artwork when its object says so.
  const source = baked ?? instance
  const settings = state.partProcessOverrides?.[partSlotKey(hostId, baked?.partIndex ?? BODY_PART_INDEX)]
  return {
    name: baked?.name || instance.name,
    subtype: baked ? canonicalThreeMfPartSubtype(baked.subtype) : bodyPartSubtype(state, instance),
    ...(baked ? { filamentId: baked.filamentId } : {}),
    ...(settings && Object.keys(settings).length > 0 ? { settings: { ...settings } } : {}),
    ...(source.textInfo ? { textInfo: source.textInfo } : {}),
    ...(source.svgPart ? { svgPart: source.svgPart } : {}),
    ...(baked?.bambuShape ? { bambuShape: baked.bambuShape } : {}),
    ...(source.meshSource ? { meshSource: source.meshSource } : {})
  }
}

/**
 * Read the selected parts off the object on screen. Parts that are not drawn are left out.
 *
 * @param frame The space the copies are placed in, as a world matrix. Defaults to the object's own.
 */
export function readPartCopies(
  state: EditorState, instance: EditorInstance, group: THREE.Object3D, members: readonly PartMember[], frame?: THREE.Matrix4
): PartCopySource[] {
  const hostId = addedPartHostId(instance)
  if (hostId == null) return []
  group.updateMatrixWorld(true)
  const worldToObject = (frame ?? rotorOf(group).matrixWorld).clone().invert()

  const meshes: THREE.Mesh[] = []
  group.traverse((node) => {
    const mesh = node as THREE.Mesh
    // A modifier or blocker is drawn as an aid, yet it is a part like any other here.
    if (mesh.isMesh && (mesh.userData.isHelperVolume || !isViewportAidMesh(mesh))) meshes.push(mesh)
  })

  return members.flatMap((member) => {
    const mesh = meshes.find((entry) => samePartMember(partMemberOfMesh(entry, group), member))
    const described = describePart(state, instance, hostId, member)
    if (!mesh || !described) return []

    const toObject = worldToObject.clone().multiply(mesh.matrixWorld)
    const placement = decomposeExactly(toObject)
    const triangles = meshTriangles(mesh.geometry)
    if (!placement) {
      new THREE.BufferAttribute(triangles, 3).applyMatrix4(toObject)
      // It says how BambuStudio's own mesh lies to this one, which the vertices now contradict.
      delete described.bambuShape
    }
    const { soup, paint } = withoutCollapsedTriangles(triangles, currentPaint(state, mesh, meshPaintKey(mesh)))
    const volume: PartCopySource = {
      part: {
        ...described,
        soup,
        ...(placement ?? { position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1) })
      },
      paint
    }
    return [member.kind === 'body' ? withAuthoredOrigin(volume, instance) : volume]
  })
}

/** How far each copy stands from the one before it, in the object's own space: beside it, as BambuStudio does. */
export function partCopyStep(group: THREE.Object3D, members: readonly PartMember[]): THREE.Vector3 {
  const box = new THREE.Box3()
  group.traverse((node) => {
    const mesh = node as THREE.Mesh
    if (mesh.isMesh && members.some((member) => samePartMember(partMemberOfMesh(mesh, group), member))) box.expandByObject(mesh)
  })
  const width = box.isEmpty() ? 0 : box.max.x - box.min.x
  const toObject = new THREE.Matrix3().setFromMatrix4(rotorOf(group).matrixWorld).invert()
  return new THREE.Vector3(width, -width / 2, 0).applyMatrix3(toObject)
}

/** Add staged copies to their object. Writes into `state`, so the caller records its undo step first. */
export function addPartCopies(
  state: EditorState, hostId: number, copies: ReadonlyArray<{ source: PartCopySource; importId: string; offset: THREE.Vector3 }>
): EditorAddedPart[] {
  const added = copies.map(({ source, importId, offset }): EditorAddedPart => {
    for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
      const codes = source.paint[userDataKey]
      if (codes) state[userDataKey] = { ...state[userDataKey], [addedPartPaintKey(importId)]: { ...codes } }
    }
    return {
      ...source.part,
      key: nextInstanceKey(),
      importId,
      position: source.part.position.clone().add(offset),
      rotation: source.part.rotation.clone(),
      scale: source.part.scale.clone(),
      ...(source.part.settings ? { settings: { ...source.part.settings } } : {})
    }
  })
  state.addedParts = { ...state.addedParts, [hostId]: [...state.addedParts?.[hostId] ?? [], ...added] }
  return added
}

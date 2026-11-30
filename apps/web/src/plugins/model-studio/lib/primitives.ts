/**
 * Built-in primitive shapes for the editor's "Add primitive" menu (Bambu Studio's
 * cube / cylinder / sphere / cone). Each primitive is produced as a world-unit
 * triangle soup (9 floats per triangle) sitting ON the bed (min z = 0) and centred
 * on the XY origin, ready for the staged-import pipeline (binary STL upload).
 */
import * as THREE from 'three'
import { mergeVertices } from 'three-stdlib'
import { tr } from '../../../localization/i18n'

export type PrimitiveKind = 'cube' | 'cylinder' | 'sphere' | 'cone'

/**
 * Each primitive's English name, used where it becomes data: the staged file name and the part or
 * object name written into the project. What the menus show is {@link PRIMITIVE_DISPLAY_LABELS}.
 */
export const PRIMITIVE_LABELS: Record<PrimitiveKind, string> = {
  cube: 'Cube',
  cylinder: 'Cylinder',
  sphere: 'Sphere',
  cone: 'Cone'
}

/** Each primitive's name as the menus show it, in the shown language. */
export const PRIMITIVE_DISPLAY_LABELS: Record<PrimitiveKind, () => string> = {
  cube: () => tr('editor.primitive.cube'),
  cylinder: () => tr('editor.primitive.cylinder'),
  sphere: () => tr('editor.primitive.sphere'),
  cone: () => tr('editor.primitive.cone')
}

/** The "Add cube" row of the object list's add menu, one sentence per shape. */
export const PRIMITIVE_ADD_LABELS: Record<PrimitiveKind, () => string> = {
  cube: () => tr('editor.primitive.add-cube'),
  cylinder: () => tr('editor.primitive.add-cylinder'),
  sphere: () => tr('editor.primitive.add-sphere'),
  cone: () => tr('editor.primitive.add-cone')
}

/** The toast after a primitive object is added, one sentence per shape. */
export const PRIMITIVE_ADDED_MESSAGES: Record<PrimitiveKind, () => string> = {
  cube: () => tr('editor.primitive.added-cube'),
  cylinder: () => tr('editor.primitive.added-cylinder'),
  sphere: () => tr('editor.primitive.added-sphere'),
  cone: () => tr('editor.primitive.added-cone')
}

/** Default sizes (mm), matching Bambu Studio's primitives. */
function buildPrimitiveGeometry(kind: PrimitiveKind): THREE.BufferGeometry {
  switch (kind) {
    case 'cube':
      return new THREE.BoxGeometry(20, 20, 20)
    case 'cylinder':
      return new THREE.CylinderGeometry(10, 10, 20, 48)
    case 'sphere':
      return new THREE.SphereGeometry(10, 48, 32)
    case 'cone':
      return new THREE.ConeGeometry(10, 20, 48)
  }
}

/**
 * Weld the duplicate vertices three.js emits along a primitive's UV seam and at its poles.
 *
 * `CylinderGeometry` and friends write the seam column TWICE, once at `u = 0` and once at `u = 1`,
 * so a texture wraps without smearing. Geometrically the pair is the same point, but it is computed
 * from `angle = 0` and `angle = 2 * PI`, so the two land about 1e-15 apart -- and `toNonIndexed`
 * keeps both. Neither STL nor 3MF viewport loading moves source positions or closes gaps.
 * So a cylinder, sphere or cone reached the mesh boolean with a seam of unpaired edges
 * and was refused as "not a closed solid" -- geometry the editor generated itself, pointed at
 * Repair mesh. Volume and rendering are both unaffected, which is why it went unnoticed.
 *
 * `uv` and `normal` go first because `mergeVertices` compares EVERY attribute: the seam pair differs
 * in `uv` by construction (that is the whole reason it exists), so with uvs present it merges
 * nothing at all. Only `position` is read out of here, so dropping them costs nothing.
 */
function weldPrimitiveSeams(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  geometry.deleteAttribute('uv')
  geometry.deleteAttribute('normal')
  return mergeVertices(geometry)
}

/** Triangle soup for a primitive: Z-up, base resting at z = 0, centred on XY. */
export function primitiveTriangleSoup(kind: PrimitiveKind): Float32Array {
  const geometry = weldPrimitiveSeams(buildPrimitiveGeometry(kind)).toNonIndexed()
  // Three.js primitives are Y-up; the bed is Z-up.
  geometry.rotateX(Math.PI / 2)
  geometry.computeBoundingBox()
  const minZ = geometry.boundingBox?.min.z ?? 0
  geometry.translate(0, 0, -minZ)
  const positions = geometry.getAttribute('position')
  const soup = new Float32Array(positions.array.length)
  soup.set(positions.array as Float32Array)
  geometry.dispose()
  return soup
}

/**
 * Primitive soup for an added PART volume (normal part / negative part / modifier / support
 * blocker or enforcer), scaled so its largest dimension is `size` mm and centred on the ORIGIN in
 * every axis: unlike {@link primitiveTriangleSoup}, whose primitives rest on the bed. Centring is
 * what lets the caller place the part by a single point relative to its host model, and it makes
 * the gizmo pivot the part's own centre rather than a corner.
 */
export function primitivePartSoup(kind: PrimitiveKind, size: number): Float32Array {
  const geometry = weldPrimitiveSeams(buildPrimitiveGeometry(kind)).toNonIndexed()
  // Three.js primitives are Y-up; parts live in the host's Z-up object space.
  geometry.rotateX(Math.PI / 2)
  geometry.computeBoundingBox()
  const box = geometry.boundingBox
  if (box) {
    const extent = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z)
    const center = box.getCenter(new THREE.Vector3())
    geometry.translate(-center.x, -center.y, -center.z)
    if (extent > 0) geometry.scale(size / extent, size / extent, size / extent)
  }
  const positions = geometry.getAttribute('position')
  const soup = new Float32Array(positions.array.length)
  soup.set(positions.array as Float32Array)
  geometry.dispose()
  return soup
}

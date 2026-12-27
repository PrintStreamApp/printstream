/**
 * A part as a bare mesh, for a caller that only measures it (`lib/plateFootprintMeasure.ts`).
 *
 * The scene's own part objects carry edge outlines, copied geometry and lit materials, and on a
 * model of half a million triangles the outlines alone hold the page for over a second. Nothing of
 * that changes where the part stands, so a measurement gets the parsed vertices and nothing else.
 * A helper volume (a modifier, a support blocker) has no footprint and gets no mesh.
 */
import * as THREE from 'three'
import type { EditorAddedPart } from './editorModel'
import { helperVolumeSpec } from './helperVolumes'

/** Never drawn, so every measured mesh can share it. */
const UNDRAWN_MATERIAL = new THREE.MeshBasicMaterial()

/**
 * A geometry of its own over the same vertex buffers. The caller may dispose it without touching
 * the cached geometry it came from, and nothing is copied.
 */
function borrowedGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  const position = source.getAttribute('position')
  if (position) geometry.setAttribute('position', position)
  geometry.setIndex(source.getIndex())
  return geometry
}

/** The measured counterpart of `createThreeMfPartObject`, for a part in the scene's part group. */
export function createMeasuredPartObject(
  source: THREE.BufferGeometry,
  options: { subtype?: string | null }
): THREE.Group {
  const group = new THREE.Group()
  if (!helperVolumeSpec(options.subtype)) group.add(new THREE.Mesh(borrowedGeometry(source), UNDRAWN_MATERIAL))
  return group
}

/** The measured counterpart of `replaceAddedPartSceneMeshes`: the printed volumes added this session. */
export function measuredAddedPartMeshes(parts: readonly EditorAddedPart[]): THREE.Mesh[] {
  return parts.filter((part) => !helperVolumeSpec(part.subtype)).map((part) => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(part.soup, 3))
    const mesh = new THREE.Mesh(geometry, UNDRAWN_MATERIAL)
    mesh.position.copy(part.position)
    mesh.rotation.copy(part.rotation)
    mesh.scale.copy(part.scale)
    return mesh
  })
}

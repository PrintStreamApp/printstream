/**
 * Draws a plate's beads from plain triangles (`gcodeBeadMesh.ts`): the method for every plate below
 * the heavy-plate limit.
 */
import * as THREE from 'three'
import type { BeadMeshData } from './gcodeBeadMesh'
import { applyBeadFragmentShading, createBeadMaterial } from './gcodeBeadShading'
import { liesFlat, type BeadPitch } from './gcodeBeadShape'
import { freeAfterUpload, type GcodeBeadView } from './gcodeBeadView'

/** Added to a bead's `aBeadFlags` to keep it off the screen. */
const BEAD_HIDDEN = 2

/**
 * Give the bead mesh's material its shading. The mesh carries the wall/flat role as an attribute;
 * see `applyBeadFragmentShading` for what the fragment stage does with it.
 *
 * The same attribute hides beads: {@link BEAD_HIDDEN} added to it moves every vertex of the bead
 * outside the clip volume, so a line type switched off in the legend costs no fragments and writes
 * no depth, without touching the index buffers (which are freed once uploaded).
 */
function applyMeshBeadShading(material: THREE.MeshStandardMaterial, pitch: BeadPitch): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aBeadFlags;\nvarying float vMacroUp;\nvarying vec3 vBeadWorld;')
      .replace('#include <project_vertex>', 'vBeadWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvMacroUp = mod(aBeadFlags, 2.0);\n#include <project_vertex>\nif (aBeadFlags > 1.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);')
    applyBeadFragmentShading(shader, pitch)
  }
}

/**
 * One mesh per layer, over ONE shared set of vertex buffers.
 *
 * The point is DRAW ORDER, not culling. A single mesh draws its triangles in buffer order, layer 0
 * first, which for a camera looking down at a plate is back-to-front, the worst case: every layer
 * is fully shaded and then painted over by the one above it, so a 45-layer print shades each pixel
 * ~45 times. Three sorts opaque OBJECTS front-to-back (`painterSortStable`, ascending camera-space
 * z) precisely so early-Z can reject hidden fragments before the fragment shader runs, but it
 * cannot sort WITHIN a mesh. Splitting by layer hands it that lever, and costs nothing in memory:
 * the geometries share the same BufferAttribute INSTANCES, which three uploads once per attribute
 * object, and only the small index views differ.
 *
 * Bounds are set MANUALLY, for two independent reasons, and getting either wrong is silent:
 * `computeBoundingSphere` reads the whole shared position buffer, so every layer would claim the
 * bounds of the entire plate (sorting still works, culling quietly does nothing); and the view
 * frees the CPU-side arrays on upload, so a lazily computed sphere would read a freed array mid-sort
 * and kill the render loop on the object's first frame.
 */
function buildPerLayerMeshes(
  source: THREE.BufferGeometry,
  layerIndexEnd: number[],
  layerBounds: Float32Array,
  material: THREE.Material
): THREE.Mesh[] {
  const index = source.getIndex()
  if (!index) return []
  const indexArray = index.array as Uint16Array | Uint32Array
  const meshes: THREE.Mesh[] = []
  for (let layer = 0; layer < layerIndexEnd.length; layer++) {
    const indexStart = layer > 0 ? layerIndexEnd[layer - 1]! : 0
    const indexEnd = layerIndexEnd[layer]!
    if (indexEnd <= indexStart) continue
    const geometry = new THREE.BufferGeometry()
    // Shared instances, one upload for all layers, not one per layer.
    for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute)
    geometry.setIndex(new THREE.BufferAttribute(indexArray.subarray(indexStart, indexEnd), 1))

    const box = new THREE.Box3().setFromArray(layerBounds.subarray(layer * 6, layer * 6 + 6))
    geometry.boundingBox = box
    const centre = box.getCenter(new THREE.Vector3())
    // The corner distance bounds every vertex in the box, so this sphere always contains the
    // layer: never tight, never wrong.
    geometry.boundingSphere = new THREE.Sphere(centre, centre.distanceTo(box.max))

    const mesh = new THREE.Mesh(geometry, material)
    mesh.userData.layer = layer
    meshes.push(mesh)
  }
  return meshes
}

/**
 * Put a prepared bead mesh on screen; see `gcodeBeadView.ts` for what the result does.
 *
 * @param roles each segment's feature role, which hiding beads works their flags out from again.
 */
export function createBeadMeshView(data: BeadMeshData, roles: Uint8Array, pitch: BeadPitch): GcodeBeadView {
  const { layerIndexEnd, segmentIndexEnd, segmentVertexStart, colors } = data
  const segmentCount = segmentIndexEnd.length

  const source = new THREE.BufferGeometry()
  const colorAttribute = new THREE.BufferAttribute(colors, 3, true)
  source.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
  source.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3, true))
  source.setAttribute('color', colorAttribute)
  const flagsAttribute = new THREE.BufferAttribute(data.macroUps, 1)
  source.setAttribute('aBeadFlags', flagsAttribute)
  source.setIndex(new THREE.BufferAttribute(data.indices, 1))

  const material = createBeadMaterial()
  applyMeshBeadShading(material, pitch)
  // Their bounds are real (not the whole plate), so frustum culling is left ON.
  const layerMeshes = buildPerLayerMeshes(source, layerIndexEnd, data.layerBounds, material)
  const object = new THREE.Group()
  for (const mesh of layerMeshes) object.add(mesh)

  // Scrubbing only adjusts draw ranges and nothing raycasts the toolpath, so the arrays are never
  // read back; freeing them halves the preview's footprint. All but the colours, which `paint`
  // rewrites. The vertex attributes are shared by every layer, so freeing them once frees them for
  // all; each layer's index is its own view.
  for (const attribute of Object.values(source.attributes)) {
    if (attribute !== colorAttribute) freeAfterUpload(attribute as THREE.BufferAttribute)
  }
  for (const mesh of layerMeshes) freeAfterUpload(mesh.geometry.getIndex()!)

  return {
    object,
    drawsSegment: (segment) => segmentVertexStart[segment + 1]! > segmentVertexStart[segment]!,

    // Visibility per layer instead of one draw range: below the top they are whole, the top one is
    // truncated. A hidden mesh is not submitted OR sorted, so this is also what keeps the
    // front-to-back ordering meaningful while scrubbing.
    setVisible: ({ firstLayer, lastLayer, segmentEnd }) => {
      const lastLayerStart = lastLayer > 0 ? layerIndexEnd[lastLayer - 1]! : 0
      const lastLayerEnd = segmentEnd > 0 ? Math.max(segmentIndexEnd[segmentEnd - 1]!, lastLayerStart) : lastLayerStart
      for (const mesh of layerMeshes) {
        const layer = mesh.userData.layer as number
        mesh.visible = layer >= firstLayer && layer <= lastLayer
        // Draw ranges are LOCAL to each layer's own index view.
        mesh.geometry.setDrawRange(0, layer === lastLayer ? lastLayerEnd - lastLayerStart : Infinity)
      }
    },

    setHidden: (isHidden) => {
      // Freed on upload like the other static buffers, and quick to work out again from the roles, so
      // a preview nobody hides anything in does not keep a byte per vertex for it.
      const flags = (flagsAttribute.array as Uint8Array | null) ?? new Uint8Array(flagsAttribute.count)
      for (let segment = 0; segment < segmentCount; segment++) {
        const flat = liesFlat(roles[segment]!)
        flags.fill(isHidden(segment) ? flat + BEAD_HIDDEN : flat, segmentVertexStart[segment]!, segmentVertexStart[segment + 1]!)
      }
      flagsAttribute.array = flags
      flagsAttribute.needsUpdate = true
    },

    paint: (colorOf) => {
      for (let segment = 0; segment < segmentCount; segment++) {
        const start = segmentVertexStart[segment]! * 3
        const end = segmentVertexStart[segment + 1]! * 3
        if (end <= start) continue
        const color = colorOf(segment)
        const r = color >> 16
        const g = (color >> 8) & 0xff
        const b = color & 0xff
        for (let o = start; o < end; o += 3) {
          colors[o] = r
          colors[o + 1] = g
          colors[o + 2] = b
        }
      }
      colorAttribute.needsUpdate = true
    },

    // three uploads a mesh itself, when it first draws it.
    attach: () => {},

    renderFrame: (renderer, scene, camera) => {
      renderer.render(scene, camera)
      return true
    },

    dispose: () => {
      // The layer geometries share the source's attributes, so disposing the source releases the
      // vertex buffers once; each layer geometry still owns its index view.
      for (const mesh of layerMeshes) mesh.geometry.dispose()
      source.dispose()
      material.dispose()
    }
  }
}

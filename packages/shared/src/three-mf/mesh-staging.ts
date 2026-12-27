/**
 * Makes a parsed model ready to be staged: placed as the editor expects it and, when it carries
 * source colours, holding exactly the triangles every later reader will see.
 *
 * A staged model is read three ways. The bake writes its mesh as it is. The viewport, and the
 * colour dialog, read it back from the binary STL the store serves, and that reader welds equal
 * positions and drops a triangle whose corners coincide. Colours and the paint made from them are
 * counted per triangle, so they are only right if all three agree on the triangle list. A coloured
 * model is therefore welded and thinned here, once, the way the STL reader will do it, with its
 * colours kept in step. An STL holds 32-bit coordinates, which is why two corners a hair apart
 * count as one. A model without colours is left as its parser made it.
 */
import type { ImportNormalization } from '../slicing.js'
import type { ImportedMesh } from './imported-mesh.js'
import type { MeshPoint } from './mesh-source.js'
import { computeMeshBounds, rebaseImportedMesh } from './mesh-stl.js'

/**
 * Weld the vertices a binary STL cannot tell apart and drop the triangles that collapse, in place,
 * taking each dropped triangle's colours along. Order is kept, so what remains is what
 * `parseStlMesh(meshToBinaryStl(mesh))` returns, triangle for triangle.
 */
function settleTriangles(mesh: ImportedMesh): void {
  const vertexCount = mesh.positions.length / 3
  const firstAt = new Map<string, number>()
  const remap = new Uint32Array(vertexCount)
  const positions: number[] = []
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const x = mesh.positions[vertex * 3] ?? 0
    const y = mesh.positions[vertex * 3 + 1] ?? 0
    const z = mesh.positions[vertex * 3 + 2] ?? 0
    const key = `${Math.fround(x)},${Math.fround(y)},${Math.fround(z)}`
    let index = firstAt.get(key)
    if (index === undefined) {
      index = positions.length / 3
      firstAt.set(key, index)
      positions.push(x, y, z)
    }
    remap[vertex] = index
  }

  const { indices } = mesh
  const colors = mesh.triangleCornerColors
  let kept = 0
  for (let offset = 0; offset + 2 < indices.length; offset += 3) {
    const a = remap[indices[offset]!]!
    const b = remap[indices[offset + 1]!]!
    const c = remap[indices[offset + 2]!]!
    if (a === b || b === c || c === a) continue
    indices[kept] = a
    indices[kept + 1] = b
    indices[kept + 2] = c
    if (kept !== offset) colors?.copyWithin(kept * 4, offset * 4, offset * 4 + 12)
    kept += 3
  }

  const droppedTriangles = kept !== indices.length
  indices.length = kept
  if (colors && droppedTriangles) mesh.triangleCornerColors = colors.slice(0, kept * 4)
  if (positions.length !== mesh.positions.length) {
    mesh.positions = positions
    mesh.bounds = computeMeshBounds(positions)
  }
}

/** Where a staged mesh's origin was in its file, as `StagedImportPart.sourceOffset` states it. */
export function stagedSourceOffset(mesh: ImportedMesh): { sourceOffset?: MeshPoint } {
  // A parser says nothing while the coordinates are still the file's own.
  return mesh.sourceOffset === null ? {} : { sourceOffset: mesh.sourceOffset ?? { x: 0, y: 0, z: 0 } }
}

/**
 * Place a parsed model for staging and, if it has source colours, settle its triangle list, in place.
 *
 * Runs on the merged mesh and on every part: a triangle is judged by its own corners alone, so the
 * merged mesh stays the parts one after another.
 *
 * @param normalize `object` moves the model to the editor's pivot first (`rebaseImportedMesh`),
 *   which has to come before the triangles are judged because it changes the coordinates.
 */
export function prepareStagedImportMesh(mesh: ImportedMesh, normalize: ImportNormalization): void {
  if (normalize === 'object') rebaseImportedMesh(mesh)
  if (!mesh.triangleCornerColors) return
  // A lone part can be the merged mesh itself; it must not be settled twice.
  const settled = new Set<ImportedMesh>()
  for (const target of [mesh, ...(mesh.parts ?? []).map((part) => part.mesh)]) {
    if (settled.has(target)) continue
    settled.add(target)
    settleTriangles(target)
  }
  // A solid made only of collapsed triangles is nothing to print, and a 3MF may not hold an empty one.
  const solids = mesh.parts?.filter((part) => part.mesh.indices.length > 0)
  if (solids && solids.length > 0) mesh.parts = solids
}

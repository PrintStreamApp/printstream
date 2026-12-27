/**
 * Stands a Y-up model on the bed.
 *
 * glTF and FBX scenes are Y-up by definition, and so are the textured OBJ files scanning and game
 * tools export, while a printer's bed is the XY plane. BambuStudio turns exactly these on import
 * (`AssimpImport.cpp` `needs_y_up_to_z_up`, and `Model::read_from_file` for an OBJ with a texture),
 * so a figure stands on the plate facing the front instead of lying on its back. A plain OBJ is
 * left alone, as there: most CAD exports are already Z-up.
 */
import type { ImportedMesh } from './imported-mesh.js'
import { computeMeshBounds } from './mesh-stl.js'

/** Rotate positions in place by BambuStudio's mapping, (x, y, z) to (x, -z, y). */
function turnPositionsUpright(positions: number[]): void {
  for (let offset = 0; offset + 2 < positions.length; offset += 3) {
    const y = positions[offset + 1]!
    // Subtracted from zero so a coordinate of 0 stays 0 rather than becoming -0.
    positions[offset + 1] = 0 - positions[offset + 2]!
    positions[offset + 2] = y
  }
}

/**
 * Turn a Y-up mesh and its parts Z-up, in place. A rotation keeps triangle winding, so colours
 * and outward faces are untouched.
 */
export function turnYUpMeshUpright<T extends ImportedMesh>(mesh: T): T {
  // A single-part import can share one positions array between the mesh and its part.
  const turned = new Set<number[]>()
  const turn = (target: ImportedMesh) => {
    if (!turned.has(target.positions)) {
      turned.add(target.positions)
      turnPositionsUpright(target.positions)
    }
    target.bounds = computeMeshBounds(target.positions)
  }
  turn(mesh)
  for (const part of mesh.parts ?? []) turn(part.mesh)
  return mesh
}

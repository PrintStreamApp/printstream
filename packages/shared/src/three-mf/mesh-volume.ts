/** The volume a triangle mesh encloses. */

/**
 * Sums the signed tetrahedra between each triangle and the origin. An inside-out mesh encloses as much
 * as a correct one, so the sign is dropped; a mesh with holes gives an approximation.
 *
 * @returns cubic units of the mesh's own coordinates
 */
export function meshVolume(mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> }): number {
  const { positions, indices } = mesh
  let sixfold = 0
  for (let corner = 0; corner + 2 < indices.length; corner += 3) {
    const a = indices[corner]! * 3
    const b = indices[corner + 1]! * 3
    const c = indices[corner + 2]! * 3
    const ax = positions[a]!, ay = positions[a + 1]!, az = positions[a + 2]!
    const bx = positions[b]!, by = positions[b + 1]!, bz = positions[b + 2]!
    const cx = positions[c]!, cy = positions[c + 1]!, cz = positions[c + 2]!
    sixfold += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
  }
  return Math.abs(sixfold) / 6
}

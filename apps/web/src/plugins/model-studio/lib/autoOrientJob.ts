/**
 * One Auto-orient computation, from an object's printed parts to the direction that should point
 * up: the work the Auto-orient worker does, and its main-thread fallback.
 *
 * OWNS the order of the steps (place the parts in the world, weld, build the convex hull, score)
 * and the one piece that needs Three.js, the convex hull. The scoring itself is
 * {@link module:autoOrient}; this module adds no rule of its own.
 *
 * The hull comes from three-stdlib's quickhull where BambuStudio uses qhull
 * (`TriangleMesh::convex_hull_3d`). Both produce the same hull, triangulated differently. The
 * scoring sums hull triangle areas by normal, which no triangulation changes, and counts the hull
 * triangles lying wholly within the first layer, which it can: measured against the engine, that
 * term moves by a few mm2 on poses that barely touch the bed, never enough to change the winner.
 */
import { Vector3 } from 'three'
import { ConvexHull } from 'three-stdlib'
import { chooseOrientation, type AutoOrientOptions, type Vec3 } from './autoOrient'
import { buildWorldTriangleSoup, weldTriangleSoup, type OrientMesh, type OrientPart } from './autoOrientMesh'

/** What the caller applies: the direction to bring up, then a turn about Z in radians. */
export interface AutoOrientAnswer {
  up: Vec3
  yaw: number
}

/**
 * The convex hull of a set of points as a welded mesh; an empty mesh when there is none.
 *
 * Fewer than four points, or points that all lie in one plane, have no solid hull. Studio's hull
 * is empty there too, which simply removes the hull candidates and the hull bottom term.
 */
export function convexHullMesh(vertices: Float32Array): OrientMesh {
  const points: Vector3[] = []
  for (let read = 0; read < vertices.length; read += 3) {
    points.push(new Vector3(vertices[read], vertices[read + 1], vertices[read + 2]))
  }

  const soup: number[] = []
  if (points.length >= 4) {
    try {
      for (const face of new ConvexHull().setFromPoints(points).faces) {
        let edge = face.edge
        do {
          const point = edge.head().point
          soup.push(point.x, point.y, point.z)
          edge = edge.next
        } while (edge !== face.edge)
      }
    } catch {
      soup.length = 0
    }
  }
  return weldTriangleSoup(new Float32Array(soup))
}

/** Choose the orientation for one object from its printed parts; null when it has no faces. */
export function orientPrintedParts(parts: ReadonlyArray<OrientPart>, options: AutoOrientOptions): AutoOrientAnswer | null {
  const mesh = weldTriangleSoup(buildWorldTriangleSoup(parts))
  const result = chooseOrientation(mesh, convexHullMesh(mesh.vertices), options)
  return result ? { up: result.up, yaw: result.yaw } : null
}

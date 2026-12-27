/** Overlap of triangles lying in one plane, in that plane's own two coordinates. */

/** A point in the plane. Three-dimensional points fit; their third coordinate is not read. */
export interface FlatPoint {
  x: number
  y: number
}

export type FlatTriangle = [FlatPoint & { z: number }, FlatPoint & { z: number }, FlatPoint & { z: number }]

/** Two triangles overlap only when they share more than this, so touching ones do not count. */
const OVERLAP_MARGIN_MM = 1e-4

/** Whether two flat triangles share real area, by the separating-axis test with a margin. */
export function trianglesOverlap(a: FlatTriangle, b: FlatTriangle): boolean {
  for (const [triangle, other] of [[a, b], [b, a]] as const) {
    for (let edge = 0; edge < 3; edge += 1) {
      const from = triangle[edge]!
      const to = triangle[(edge + 1) % 3]!
      const axisX = from.y - to.y
      const axisY = to.x - from.x
      const length = Math.sqrt(axisX * axisX + axisY * axisY)
      if (length === 0) continue
      let minA = Number.POSITIVE_INFINITY
      let maxA = Number.NEGATIVE_INFINITY
      let minB = Number.POSITIVE_INFINITY
      let maxB = Number.NEGATIVE_INFINITY
      for (let corner = 0; corner < 3; corner += 1) {
        const projectedA = triangle[corner]!.x * axisX + triangle[corner]!.y * axisY
        const projectedB = other[corner]!.x * axisX + other[corner]!.y * axisY
        minA = Math.min(minA, projectedA)
        maxA = Math.max(maxA, projectedA)
        minB = Math.min(minB, projectedB)
        maxB = Math.max(maxB, projectedB)
      }
      const margin = OVERLAP_MARGIN_MM * length
      if (maxA <= minB + margin || maxB <= minA + margin) return false
    }
  }
  return true
}

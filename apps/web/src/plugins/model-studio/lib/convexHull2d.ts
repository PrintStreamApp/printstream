/** The convex outline of a set of points in the plane. */

export interface HullPoint { x: number; y: number }

/**
 * Andrew's monotone chain.
 *
 * @returns the corners counter-clockwise, without points that lie on an edge; fewer than three when
 *   the points do not span an area
 */
export function convexHull(points: readonly HullPoint[]): HullPoint[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const chain = (ordered: readonly HullPoint[]): HullPoint[] => {
    const corners: HullPoint[] = []
    for (const point of ordered) {
      while (corners.length >= 2 && !turnsLeft(corners.at(-2)!, corners.at(-1)!, point)) corners.pop()
      corners.push(point)
    }
    // The last corner starts the other chain.
    corners.pop()
    return corners
  }
  return [...chain(sorted), ...chain([...sorted].reverse())]
}

function turnsLeft(a: HullPoint, b: HullPoint, c: HullPoint): boolean {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0
}

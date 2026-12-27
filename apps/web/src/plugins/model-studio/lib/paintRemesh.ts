/**
 * Finds the painting that lies under a face of a REMESHED surface, such as a simplified model's.
 *
 * A cut or a boolean leaves pieces of the old triangles, so one old triangle covers each new one
 * (`paintReproject.ts`). Simplifying does the opposite: one new face stands for many old ones, and
 * lies near them rather than on them. So all the old faces under it are gathered, and their painting
 * is projected onto the new face, where `paintTreeRefinement.ts` redraws it.
 *
 * What counts as "under" is BambuStudio's (`PaintRegionSource::coverage`): facing within 60 degrees
 * of the new face, so painting cannot come through a thin wall, and no farther from its plane than a
 * hundredth of the model's diagonal, so it cannot come from another surface behind it.
 */
import * as THREE from 'three'
import type { MeshBVH } from 'three-mesh-bvh'
import type { FlatTriangle } from './flatTriangles'
import type { PaintRegion } from './paintTreeRefinement'
import { decodePaintTree, walkPaintTree, type PaintVec3 } from './trianglePaintTree'

/** cos 60 degrees: an old face turned further away than this belongs to another surface. */
const MIN_FACING = 0.5
/** How far from a new face's plane an old one may lie, as a share of the old model's diagonal. */
const BAND_OF_DIAGONAL = 1 / 100

/** The painting of one layer under a face, drawn flat in that face's own plane. */
export interface PaintUnderFace {
  face: FlatTriangle
  regions: PaintRegion[]
}

/** Looks up the painting of one mesh under faces of the mesh that replaces it. */
export class PaintUnderFaceFinder {
  private readonly band: number
  private readonly origin = new THREE.Vector3()
  private readonly along = new THREE.Vector3()
  private readonly across = new THREE.Vector3()
  private readonly normal = new THREE.Vector3()
  private readonly corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const
  private readonly edge = new THREE.Vector3()
  private readonly oldNormal = new THREE.Vector3()
  /** The old triangles under the current face. */
  private found: number[] = []

  /** `tree` is a search tree over `source`, the old mesh, that keeps its triangles in order. */
  constructor(private readonly source: Float32Array, private readonly tree: MeshBVH) {
    const box = tree.getBoundingBox(new THREE.Box3())
    this.band = box.isEmpty() ? 0 : box.min.distanceTo(box.max) * BAND_OF_DIAGONAL
  }

  /** Move on to triangle number `triangle` of `soup`. False when it has no area or nothing is under it. */
  select(soup: Float32Array, triangle: number): boolean {
    this.found = []
    const [a, b, c] = this.corners
    a.fromArray(soup, triangle * 9)
    b.fromArray(soup, triangle * 9 + 3)
    c.fromArray(soup, triangle * 9 + 6)
    this.origin.copy(a)
    this.along.subVectors(b, a)
    this.normal.crossVectors(this.along, this.edge.subVectors(c, a))
    if (this.normal.lengthSq() === 0) return false
    this.normal.normalize()
    this.along.normalize()
    this.across.crossVectors(this.normal, this.along)

    const { x, y, z } = this.normal
    const reach = new THREE.Box3().setFromPoints([a, b, c])
      .expandByVector(new THREE.Vector3(Math.abs(x), Math.abs(y), Math.abs(z)).multiplyScalar(this.band))
    this.tree.shapecast({
      intersectsBounds: (box) => reach.intersectsBox(box),
      intersectsTriangle: (_triangle, index) => {
        if (this.isUnder(index)) this.found.push(index)
        return false
      }
    })
    return this.found.length > 0
  }

  /** Whether an old triangle faces the current face's way and lies near its plane. */
  private isUnder(old: number): boolean {
    const start = old * 9
    const [a, b, c] = this.corners
    a.fromArray(this.source, start)
    b.fromArray(this.source, start + 3)
    c.fromArray(this.source, start + 6)
    this.oldNormal.subVectors(b, a).cross(this.edge.subVectors(c, a)).normalize()
    if (this.oldNormal.dot(this.normal) < MIN_FACING) return false
    a.add(b).add(c).divideScalar(3).sub(this.origin)
    return Math.abs(a.dot(this.normal)) <= this.band
  }

  /** One layer's painting under the current face, or null when none of what is there is painted. */
  paintUnder(codes: Record<number, string> | undefined, soup: Float32Array, triangle: number): PaintUnderFace | null {
    if (!codes || !this.found.some((old) => codes[old])) return null
    const regions: PaintRegion[] = []
    for (const old of this.found) {
      const tree = codes[old] ? decodePaintTree(codes[old]) : null
      const area = this.flatten(this.source, old)
      if (!tree) {
        regions.push({ state: 0, triangle: area })
        continue
      }
      walkPaintTree(tree, area, (state, vertices) => regions.push({ state, triangle: vertices }))
    }
    return { face: this.flatten(soup, triangle), regions }
  }

  /** Triangle number `triangle` of `soup`, dropped straight onto the current face's plane. */
  private flatten(soup: Float32Array, triangle: number): FlatTriangle {
    const corner = (index: number): PaintVec3 => {
      this.edge.fromArray(soup, triangle * 9 + index * 3).sub(this.origin)
      return { x: this.edge.dot(this.along), y: this.edge.dot(this.across), z: 0 }
    }
    return [corner(0), corner(1), corner(2)]
  }
}

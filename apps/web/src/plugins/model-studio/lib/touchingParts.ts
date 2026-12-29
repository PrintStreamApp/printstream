/**
 * Decides which part shows where two parts share exactly the same surface.
 *
 * Text or artwork let into a plaque is level with it, so both surfaces have the same depth and the
 * graphics chip's rounding picks a winner pixel by pixel: the inlay comes out speckled or vanishes,
 * and flickers as the camera moves. No depth buffer is precise enough to help, because there is no
 * difference to resolve.
 *
 * The rule here is the slicer's own: where parts overlap, the later one in the file wins. Each part
 * is pushed back by an invisible amount for every later part it touches. Back rather than the later
 * one forward, so that a part's own paint and outlines stay in front of it.
 */
import * as THREE from 'three'

/**
 * How far one step pushes a surface back: a fraction of its depth change per pixel, plus a few of
 * the depth buffer's own steps.
 *
 * Triangle corners are rounded to a fraction of a pixel, which tilts two differently cut triangles
 * on one plane apart by up to twice that fraction of the change. The slope is a little over twice
 * as much again. On a graphics chip (1/256 of a pixel) that is far too little to show anything
 * through anything else; software rendering rounds to 1/16 and needs the larger push.
 */
const STEP_SLOPE_ROUNDINGS = 5
const STEP_UNITS = 4
/** Most steps any part is pushed back, which bounds the effect however many parts pile up. */
const MAX_STEPS = 32
/** How much of the smaller of two parts must lie within the other to count once a chain is too long. */
const MOSTLY_INSIDE = 0.5
/** Parts closer than this count as touching, in mm. Files store positions rounded. */
const TOUCH_MM = 0.002

type PartMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>

/** What a part looked like when the order was last worked out. */
interface KnownPart {
  mesh: PartMesh
  geometry: THREE.BufferGeometry
  material: THREE.Material
  matrixWorld: THREE.Matrix4
}

export interface TouchingPartOrder {
  /**
   * Bring the parts under `root` up to date. Call before each draw, once world matrices are
   * current: it changes nothing unless a part was added, removed, hidden, moved or given a new
   * material since the last call.
   */
  update: (root: THREE.Object3D) => void
}

/** Tag a mesh as the visible surface of a printed part, so `TouchingPartOrder` considers it. */
export function markPartSurface(mesh: THREE.Mesh): void {
  mesh.userData.isPartSurface = true
}

/** The part of a renderer that says how finely it places triangle corners. */
export interface RendererPrecision {
  getContext: () => Pick<WebGL2RenderingContext, 'getParameter' | 'SUBPIXEL_BITS'>
}

export function createTouchingPartOrder(renderer: RendererPrecision): TouchingPartOrder {
  const gl = renderer.getContext()
  const stepSlope = STEP_SLOPE_ROUNDINGS / 2 ** (gl.getParameter(gl.SUBPIXEL_BITS) as number)
  let known: KnownPart[] = []

  return {
    update: (root) => {
      const parts: PartMesh[] = []
      root.traverseVisible((object) => {
        if (object.userData.isPartSurface) parts.push(object as PartMesh)
      })
      if (parts.length === known.length && parts.every((mesh, index) => isUnchanged(mesh, known[index]!))) return
      known = parts.map((mesh) => ({
        mesh,
        geometry: mesh.geometry,
        material: mesh.material,
        matrixWorld: mesh.matrixWorld.clone()
      }))

      const steps = stepsBack(parts.map(worldBounds))
      for (const [index, { material }] of parts.entries()) {
        material.polygonOffset = steps[index]! > 0
        material.polygonOffsetFactor = steps[index]! * stepSlope
        material.polygonOffsetUnits = steps[index]! * STEP_UNITS
      }
    }
  }
}

function isUnchanged(mesh: PartMesh, part: KnownPart): boolean {
  return mesh === part.mesh
    && mesh.geometry === part.geometry
    && mesh.material === part.material
    && mesh.matrixWorld.equals(part.matrixWorld)
}

function worldBounds(mesh: PartMesh): THREE.Box3 {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
  return mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld).expandByScalar(TOUCH_MM / 2)
}

/**
 * Steps back for each part, in file order: one more than any LATER part whose bounds it meets, so
 * that of two touching parts the later is always nearer. Zero for a part nothing later touches.
 *
 * A long line of lettering is a chain, each letter's box brushing the next one's, and can ask for
 * more steps than there are. Then only pairs that lie mostly within each other count: the letters in
 * their plaque, rather than the letters among themselves.
 */
export function stepsBack(bounds: THREE.Box3[]): number[] {
  const laterNeighbours = findLaterNeighbours(bounds)
  const steps = countSteps(laterNeighbours)
  if (steps.every((count) => count <= MAX_STEPS)) return steps

  const nested = laterNeighbours.map((neighbours, part) =>
    neighbours.filter((later) => isMostlyInside(bounds[part]!, bounds[later]!)))
  return countSteps(nested).map((count) => Math.min(count, MAX_STEPS))
}

/** The longest chain of later neighbours starting at each part. */
function countSteps(laterNeighbours: number[][]): number[] {
  const steps = new Array<number>(laterNeighbours.length).fill(0)
  for (let part = steps.length - 1; part >= 0; part--) {
    for (const later of laterNeighbours[part]!) steps[part] = Math.max(steps[part]!, steps[later]! + 1)
  }
  return steps
}

/** Whether at least {@link MOSTLY_INSIDE} of the smaller box lies within the other. */
function isMostlyInside(a: THREE.Box3, b: THREE.Box3): boolean {
  const shared = volumeOf(a.clone().intersect(b))
  return shared >= Math.min(volumeOf(a), volumeOf(b)) * MOSTLY_INSIDE
}

function volumeOf(box: THREE.Box3): number {
  const size = box.getSize(new THREE.Vector3())
  return size.x * size.y * size.z
}

/**
 * For each box, the later ones it meets. Sweeps along x, so that dragging one object about a plate
 * of thousands of parts does not compare every pair of them on every frame.
 */
function findLaterNeighbours(bounds: THREE.Box3[]): number[][] {
  const neighbours = bounds.map((): number[] => [])
  const byLeftEdge = bounds.map((_, index) => index).sort((a, b) => bounds[a]!.min.x - bounds[b]!.min.x)
  for (const [position, part] of byLeftEdge.entries()) {
    const box = bounds[part]!
    for (let next = position + 1; next < byLeftEdge.length; next++) {
      const other = byLeftEdge[next]!
      if (bounds[other]!.min.x > box.max.x) break
      if (box.intersectsBox(bounds[other]!)) neighbours[Math.min(part, other)]!.push(Math.max(part, other))
    }
  }
  return neighbours
}

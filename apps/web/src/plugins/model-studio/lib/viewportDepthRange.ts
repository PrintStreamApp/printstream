/**
 * Near/far plane fitting for every perspective viewport in this plugin: the editor, the G-code
 * preview and the loose-mesh preview.
 *
 * WHY THIS EXISTS. Depth precision in a perspective projection is governed almost entirely by the
 * NEAR plane, and it degrades with the square of the view distance. With a fixed `near = 0.1` the
 * resolvable depth step at the framed distance is around a TENTH OF A MILLIMETRE, which is coarser
 * than a layer and vastly coarser than the 0.01mm the bed grid and the nozzle-only zones are lifted
 * above the plate. Everything then z-fights: parts resting flush on each other flicker, the layer
 * under a top surface punches through it, and the grid shimmers against the modelled build plate.
 *
 * WHY NOT A LOGARITHMIC DEPTH BUFFER. `logarithmicDepthBuffer` also buys the precision, and the
 * editor used it until this module replaced it. It does so by writing `gl_FragDepth`, which turns
 * off the GPU's early depth rejection: every hidden fragment is shaded before it is thrown away.
 * Measured on a phone (Adreno 620) the same scene took 155ms a frame with it and 46ms without. Do
 * not switch it back on: it also does nothing at all under an orthographic camera, where three
 * writes the ordinary depth through the same slow path.
 *
 * HOW. Each frame the planes are fitted to what that frame can actually see: every visible object's
 * bounding box, cut to the camera's view cone, gives the nearest and farthest depth that can be
 * drawn. A camera outside its content gets a near plane right in front of it, which is several
 * orders of magnitude more precise than 0.1-to-5000 and costs a few boxes' arithmetic per frame.
 *
 * Counterparts: `useEditorScene.ts` and `PreviewView.tsx`, which own the cameras and call
 * {@link fitPerspectiveDepthRange} right before drawing. An ORTHOGRAPHIC camera does not need this;
 * its depth is uniform across the range.
 */
import * as THREE from 'three'

/** Never let the near plane reach zero, whatever the content: the projection divides by it. */
const ABSOLUTE_NEAR_FLOOR = 0.05

/**
 * How far the editor draws. Its transform gizmos carry guide lines a kilometre long, which would
 * otherwise be what the planes are fitted to. The previews have none and pass no limit: a mesh saved
 * in the wrong unit can be many metres across, and all of it has to show.
 */
export const EDITOR_MAX_FAR = 5000

/** The far plane when the measured depth is unusable. */
const FALLBACK_FAR = 5000

/**
 * Slack added around the measured depths, as a fraction of each. Covers what a bounding box does
 * not: line and point widths, screen-sized sprites, and float rounding between here and the GPU.
 */
const DEPTH_MARGIN = 0.02

/**
 * How far past the canvas edge the view cone is widened before boxes are cut to it, as a fraction
 * of its half-width. Lines and sprites are drawn a few pixels wider than the geometry behind them.
 */
const CONE_MARGIN = 0.02

/**
 * The near plane as a fraction of the visible depth's half-span, used only when the camera is
 * INSIDE some object's bounding box and there is no measured distance to go by. Keeps the far/near
 * ratio bounded (~400:1) rather than letting it run away as the camera approaches the model.
 */
const NEAR_FLOOR_SPAN_FRACTION = 0.005

/**
 * The near plane as a fraction of the camera's distance to its orbit target, which is what lets the
 * user keep zooming in once inside an object's bounds.
 *
 * The span floor above is a CONTENT-sized constant, so on a 350mm plate it pins the near plane at
 * ~1.3mm however close the camera gets. Dollying nearer than that puts the camera inside its own
 * near plane: the toolpaths vanish and zooming appears to stop working (reported as "zooming is
 * less and less effective until it does nothing"). Taking the SMALLER of the two floors means the
 * span floor still governs at normal viewing distances and this one takes over exactly when the
 * camera closes in, so individual extrusions stay inspectable.
 */
const NEAR_FLOOR_FOCUS_FRACTION = 0.02

/**
 * Material settings for an overlay lying EXACTLY on the surface it covers, so that it wins the tie.
 *
 * Constant units only, no slope factor. A slope factor pulls a steep triangle forward by whole
 * pixels' worth of depth, which shows as the overlay bleeding through whatever stands in front of
 * it; a few depth steps are enough to settle rounding between two shaders and far too few to see.
 */
export const COPLANAR_OVERLAY_OFFSET = {
  polygonOffset: true,
  polygonOffsetFactor: 0,
  polygonOffsetUnits: -4
} as const

/** The depths a frame can draw, in mm along the view direction from the camera. */
export interface DepthExtent {
  /** Zero or less when the camera is inside an object's bounds. */
  nearest: number
  farthest: number
}

/** A box's six faces as indices into the corner order written by {@link writeViewCorners}. */
const BOX_FACES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]
]

// Scratch, reused every frame: this runs per object per draw and must not feed the collector.
const viewFromLocal = new THREE.Matrix4()
const scratchVector = new THREE.Vector3()
const scratchScale = new THREE.Vector3()
/** Eight corners as x, y, DEPTH (positive in front of the camera). */
const corners = new Float64Array(24)
/** A quad cut by four planes has at most eight vertices; both polygons are x, y, depth triples. */
let clipSource = new Float64Array(3 * 9)
let clipTarget = new Float64Array(3 * 9)

/**
 * The nearest and farthest depth `camera` can see under `root`, or null when nothing is in view.
 *
 * Reads world matrices as they stand, so update them first. Layers are deliberately ignored: the
 * selection outlines live on a layer the main pass skips and are drawn afterwards with the same
 * camera, so planes fitted without them would cut them.
 */
export function measureVisibleDepth(root: THREE.Object3D, camera: THREE.PerspectiveCamera): DepthExtent | null {
  const extent: DepthExtent = { nearest: Infinity, farthest: -Infinity }
  // Half-width and half-height of the view cone per unit of depth. Read back from the projection so
  // zoom, aspect and field of view are all accounted for; neither depends on the current planes.
  const slopeX = (1 + CONE_MARGIN) / camera.projectionMatrix.elements[0]!
  const slopeY = (1 + CONE_MARGIN) / camera.projectionMatrix.elements[5]!

  const visit = (object: THREE.Object3D): void => {
    if (!object.visible) return
    includeObject(object, camera, slopeX, slopeY, extent)
    for (const child of object.children) visit(child)
  }
  visit(root)
  return extent.farthest > 0 ? extent : null
}

/**
 * Turn a measured extent into camera planes.
 *
 * `focusDistance` is the camera's distance to its orbit target; it only matters once the camera is
 * inside something. `maxFar` cuts off whatever lies beyond it. Non-finite inputs are coerced rather
 * than trusted: a NaN plane makes the projection matrix singular, and the canvas then renders
 * nothing with no error anywhere.
 */
export function perspectiveDepthRange(
  extent: DepthExtent,
  focusDistance: number,
  maxFar = Infinity
): { near: number; far: number } {
  const nearest = Number.isFinite(extent.nearest) ? Math.max(extent.nearest, 0) : 0
  const farthest = Number.isFinite(extent.farthest)
    ? Math.min(Math.max(extent.farthest * (1 + DEPTH_MARGIN), 0), maxFar)
    : FALLBACK_FAR
  const safeFocus = Number.isFinite(focusDistance) ? Math.max(focusDistance, 0) : 0

  const insideFloor = Math.min(
    ((farthest - nearest) / 2) * NEAR_FLOOR_SPAN_FRACTION,
    safeFocus * NEAR_FLOOR_FOCUS_FRACTION
  )
  // The floor is a guess for want of a measurement; over a measured surface it could cut it off.
  const near = Math.max(nearest > 0 ? nearest * (1 - DEPTH_MARGIN) : insideFloor, ABSOLUTE_NEAR_FLOOR)
  // Flat content facing the camera has no depth of its own; keep the planes apart regardless.
  const far = Math.max(farthest, near * (1 + DEPTH_MARGIN), near + 1)
  return { near, far }
}

/**
 * Fit `camera`'s planes to what it can see under `scene`. Call right before each draw.
 *
 * Leaves the camera alone when nothing is in view. Updates world matrices itself, because the
 * caller has usually just moved something and the renderer only does so inside its own draw.
 *
 * @param maxFar nothing beyond this is drawn; see {@link EDITOR_MAX_FAR}.
 */
export function fitPerspectiveDepthRange(
  camera: THREE.PerspectiveCamera,
  scene: THREE.Object3D,
  focus: THREE.Vector3,
  maxFar = Infinity
): void {
  scene.updateMatrixWorld()
  camera.updateMatrixWorld()
  const extent = measureVisibleDepth(scene, camera)
  if (!extent) return

  const { near, far } = perspectiveDepthRange(extent, camera.position.distanceTo(focus), maxFar)
  if (camera.near === near && camera.far === far) return
  camera.near = near
  camera.far = far
  camera.updateProjectionMatrix()
}

/** Widen `extent` by one object's own geometry, ignoring its children. */
function includeObject(
  object: THREE.Object3D,
  camera: THREE.PerspectiveCamera,
  slopeX: number,
  slopeY: number,
  extent: DepthExtent
): void {
  const drawable = object as THREE.Object3D & Partial<Pick<THREE.Mesh, 'geometry' | 'material'>>
  if (!drawable.material || !isAnyMaterialVisible(drawable.material)) return

  // A sprite turns to face the camera, so its own matrix does not say where its corners are.
  if ((object as THREE.Sprite).isSprite) {
    scratchScale.setFromMatrixScale(object.matrixWorld)
    scratchVector.setFromMatrixPosition(object.matrixWorld)
    includeBall(scratchVector, Math.hypot(scratchScale.x, scratchScale.y) / 2, camera, slopeX, slopeY, extent)
    return
  }

  const geometry = drawable.geometry
  if (!geometry) return
  // The toolpath meshes free their arrays after upload; they precompute their bounds for this
  // reason (see `buildLayeredGcodePreview`), so a missing box here always still has its positions.
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  const box = geometry.boundingBox
  if (!box) return
  if (box.isEmpty()) {
    // The toolhead pointer has an empty box so that framing the print ignores it, and says where it
    // is with its sphere instead. An infinite one only means "never cull this", so it says nothing.
    const sphere = geometry.boundingSphere
    if (!sphere || sphere.isEmpty() || !Number.isFinite(sphere.radius)) return
    scratchVector.copy(sphere.center).applyMatrix4(object.matrixWorld)
    includeBall(scratchVector, sphere.radius * object.matrixWorld.getMaxScaleOnAxis(), camera, slopeX, slopeY, extent)
    return
  }

  viewFromLocal.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld)
  writeViewCorners(box)
  includeBoxInCone(slopeX, slopeY, extent)
}

function isAnyMaterialVisible(material: THREE.Material | THREE.Material[]): boolean {
  return Array.isArray(material) ? material.some((entry) => entry.visible) : material.visible
}

/** Widen `extent` by a ball, for things a box cannot describe. Moves `centre` into view space. */
function includeBall(
  centre: THREE.Vector3,
  radius: number,
  camera: THREE.PerspectiveCamera,
  slopeX: number,
  slopeY: number,
  extent: DepthExtent
): void {
  centre.applyMatrix4(camera.matrixWorldInverse)
  const depth = -centre.z
  if (depth + radius <= 0) return
  // Wholly to one side of the view cone, the ball is not drawn and must not cost any precision.
  if (Math.abs(centre.x) - radius * Math.hypot(1, slopeX) > slopeX * depth) return
  if (Math.abs(centre.y) - radius * Math.hypot(1, slopeY) > slopeY * depth) return
  extent.nearest = Math.min(extent.nearest, depth - radius)
  extent.farthest = Math.max(extent.farthest, depth + radius)
}

/** Write a local box's corners to the scratch array in view space, with depth positive in front. */
function writeViewCorners(box: THREE.Box3): void {
  for (let corner = 0; corner < 8; corner += 1) {
    scratchVector.set(
      corner & 4 ? box.max.x : box.min.x,
      corner & 2 ? box.max.y : box.min.y,
      corner & 1 ? box.max.z : box.min.z
    ).applyMatrix4(viewFromLocal)
    corners[corner * 3] = scratchVector.x
    corners[corner * 3 + 1] = scratchVector.y
    corners[corner * 3 + 2] = -scratchVector.z
  }
}

/**
 * Widen `extent` by the part of the scratch box that lies inside the view cone.
 *
 * Cutting to the cone is what makes this precise rather than merely safe. The bed is one flat box
 * reaching well past and behind a zoomed-in camera, so its uncut depth starts below zero and would
 * pin the near plane to the floor for every close-up.
 */
function includeBoxInCone(slopeX: number, slopeY: number, extent: DepthExtent): void {
  let nearest = Infinity
  let farthest = -Infinity
  for (let corner = 0; corner < 8; corner += 1) {
    const depth = corners[corner * 3 + 2]!
    nearest = Math.min(nearest, depth)
    farthest = Math.max(farthest, depth)
  }
  // Nothing a cut could change: wholly behind the camera, or already within the measured range.
  if (farthest <= 0 || (nearest >= extent.nearest && farthest <= extent.farthest)) return

  if (containsCamera()) extent.nearest = Math.min(extent.nearest, 0)
  for (const face of BOX_FACES) {
    const count = clipFaceToCone(face, slopeX, slopeY)
    for (let vertex = 0; vertex < count; vertex += 1) {
      const depth = clipSource[vertex * 3 + 2]!
      extent.nearest = Math.min(extent.nearest, depth)
      extent.farthest = Math.max(extent.farthest, depth)
    }
  }
}

/**
 * Whether the scratch box contains the camera, which sits at the origin of its own view space.
 *
 * Each axis is tested in the box's own frame through its edge vectors, so a rotated box is exact.
 * A flat box (the bed grid, any label) has no inside: its zero-length edge fails the test, where a
 * looser comparison would put every camera above the bed "inside" it and cost all the precision.
 */
function containsCamera(): boolean {
  // Corner 0 is the minimum corner; 4, 2 and 1 are its neighbours along local x, y and z.
  for (const neighbour of [4, 2, 1]) {
    const ex = corners[neighbour * 3]! - corners[0]!
    const ey = corners[neighbour * 3 + 1]! - corners[1]!
    const ez = corners[neighbour * 3 + 2]! - corners[2]!
    const along = -(corners[0]! * ex + corners[1]! * ey + corners[2]! * ez)
    if (along <= 0 || along >= ex * ex + ey * ey + ez * ez) return false
  }
  return true
}

/**
 * Cut one box face to the four side planes of the view cone (Sutherland-Hodgman), leaving the
 * result in `clipSource`. Returns its vertex count, zero when the face is out of view.
 *
 * The cone's sides all pass through the camera, so anything they keep is also in front of it.
 */
function clipFaceToCone(face: readonly [number, number, number, number], slopeX: number, slopeY: number): number {
  let count = 4
  for (let index = 0; index < 4; index += 1) {
    const corner = face[index]! * 3
    clipSource[index * 3] = corners[corner]!
    clipSource[index * 3 + 1] = corners[corner + 1]!
    clipSource[index * 3 + 2] = corners[corner + 2]!
  }

  for (let plane = 0; plane < 4 && count > 0; plane += 1) {
    const axis = plane < 2 ? 0 : 1
    const sign = plane % 2 === 0 ? 1 : -1
    const slope = axis === 0 ? slopeX : slopeY
    const insideBy = (vertex: number): number =>
      slope * clipSource[vertex * 3 + 2]! + sign * clipSource[vertex * 3 + axis]!

    let kept = 0
    for (let vertex = 0; vertex < count; vertex += 1) {
      const next = (vertex + 1) % count
      const here = insideBy(vertex)
      const there = insideBy(next)
      if (here >= 0) kept = appendClipped(kept, vertex, vertex, 0)
      if (here >= 0 !== there >= 0) kept = appendClipped(kept, vertex, next, here / (here - there))
    }
    ;[clipSource, clipTarget] = [clipTarget, clipSource]
    count = kept
  }
  return count
}

/** Append the point `fraction` of the way from one source vertex to another; returns the new count. */
function appendClipped(count: number, from: number, to: number, fraction: number): number {
  for (let axis = 0; axis < 3; axis += 1) {
    const start = clipSource[from * 3 + axis]!
    clipTarget[count * 3 + axis] = start + (clipSource[to * 3 + axis]! - start) * fraction
  }
  return count + 1
}

/**
 * Places editor text against the current host geometry in world space.
 *
 * The caller resolves the font and owns the live React state. This module owns the landing,
 * surface projection, and conversion back into the host's local part coordinates.
 */
import * as THREE from 'three'
import type { Font } from 'opentype.js'
import type { SceneEditPartSubtype } from '@printstream/shared'
import {
  isAddedPartMesh, isViewportAidMesh, partGroupRef, printableMeshBox, rotorOf, worldFaceNormal
} from '../editorGeometry'
import { nearestSurfaceAt, worldTrianglesOf } from './textSceneGeometry'
import { buildSurfaceTextSoup, buildTextSoup } from './textGeometry'
import { layoutText } from './textLayout'
import { seatTextLines } from './textSurfaceLines'
import { suggestUp } from './textSurfaceProjection'
import { placeSoupExactly } from './threeMfPartTransform'
import type { TextFontFace } from './textFonts'
import { textGeometryOptions, type TextToolValue } from './textToolValue'

/**
 * A built placement as its consumers take it: the mesh, and the part transform that goes with it.
 * `wrapped` absent reads as one flat block, which is what a caller that builds its own supplies.
 * `block` is there when a flat text's `soup` is already in the host's frame, and is the same text as
 * a plain block, for a part whose own transform counters the host.
 */
export type TextPlacement =
  Omit<NonNullable<ReturnType<typeof buildTextPlacement>>, 'wrapped' | 'block'>
  & { wrapped?: boolean; block?: Float32Array }

/** Where a text's body lies against the surface it was placed on. */
export type TextSeat = 'raised' | 'sunk'

/**
 * What a rebuild of EXISTING text knows that the builder's arguments cannot say.
 *
 * `buildTextPlacement` is reached through the editor's own callback, whose arguments are the host,
 * an anchor and a normal. The commit sets this on the host group for the length of one build
 * ({@link withTextRebuildContext}) instead of widening that callback.
 */
export interface TextRebuildContext {
  /**
   * Ordinals of the host's saved parts that are text. They are never a surface to place text on,
   * as in BambuStudio (`EmbossJob.cpp:1588`): a saved Join text is printed geometry, so the text
   * being re-edited would otherwise be projected onto its own old letters.
   */
  textPartIndices: ReadonlySet<number>
  /** The seat the text being rebuilt takes, when its operation alone does not decide it. */
  modifierSeat?: TextSeat
  /** Our own text being rebuilt: the settings that build what is drawn, and what is drawn. */
  standing?: { value: TextToolValue; node: THREE.Object3D }
}

/** Two unit normals this close are one direction. */
const SAME_NORMAL = 1e-4

const REBUILD_CONTEXT_KEY = 'textRebuildContext'

/** Run one placement build with `context` visible to it, and take it away again whatever happens. */
export async function withTextRebuildContext<T>(
  group: THREE.Object3D,
  context: TextRebuildContext,
  build: () => Promise<T>
): Promise<T> {
  group.userData[REBUILD_CONTEXT_KEY] = context
  try {
    return await build()
  } finally {
    // A later rebuild that started while this one waited for its font has set its own.
    if (group.userData[REBUILD_CONTEXT_KEY] === context) delete group.userData[REBUILD_CONTEXT_KEY]
  }
}

function rebuildContextOf(group: THREE.Object3D): TextRebuildContext | null {
  return (group.userData[REBUILD_CONTEXT_KEY] as TextRebuildContext | undefined) ?? null
}

/** Is this mesh drawn by one of the saved parts named in `partIndices`? */
function belongsToPart(mesh: THREE.Object3D, partIndices: ReadonlySet<number>): boolean {
  for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
    const ref = partGroupRef(node)
    if (ref) return partIndices.has(ref.partIndex)
  }
  return false
}

/**
 * The host meshes text may be placed on.
 *
 * Viewport aids and helper volumes print nothing. ADDED parts are not landing surfaces either, and
 * the text's OWN mesh is the one that matters: a rebuild would otherwise drop the ray onto the text
 * placed by the previous rebuild and stack the new one on top of it, climbing by a thickness per
 * keystroke until it floated clear of the model. That is what "floating over the middle of a bowl"
 * was. A rebuild of existing text also names the host's SAVED text parts, for the same reason.
 */
function landingTargets(group: THREE.Object3D, context: TextRebuildContext | null): THREE.Mesh[] {
  const targets: THREE.Mesh[] = []
  group.traverse((node) => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh || isViewportAidMesh(mesh)) return
    if (isAddedPartMesh(mesh)) return
    if (context && belongsToPart(mesh, context.textPartIndices)) return
    targets.push(mesh)
  })
  return targets
}

/**
 * The seat a text takes from its operation.
 *
 * A Join stands on the surface and a Cut lies in it. Everything else (a modifier, a support
 * volume) changes how the model inside it is printed, so it belongs IN the surface too, as
 * BambuStudio places every type but the Join (`EmbossJob.cpp:678`). It used to stand on the
 * surface like a Join, where it modified nothing; text placed that way keeps its seat on a rebuild
 * that is not a drag (`remembered`), so an edit of the form never moves it.
 */
export function textSeatFor(
  operation: SceneEditPartSubtype,
  placedAnew: boolean,
  remembered?: TextSeat
): TextSeat {
  if (operation === 'normal_part') return 'raised'
  if (operation === 'negative_part') return 'sunk'
  return remembered ?? (placedAnew ? 'sunk' : 'raised')
}

/**
 * How far the middle of a text's thickness sits from the surface along its normal, mm.
 *
 * A raised text reaches from its sink depth below the surface to its thickness above it, and a sunk
 * one from the two together below up to the surface, as in BambuStudio (`EmbossJob.cpp:1287-1289`,
 * `:2096`). The mesh is extruded symmetrically about its own middle, which is what this places.
 */
export function textSeatDepth(
  value: Pick<TextToolValue, 'thickness' | 'embeddedDepth'>,
  seat: TextSeat
): number {
  const { thickness, embeddedDepth } = value
  return seat === 'sunk' ? -(thickness + embeddedDepth) / 2 : (thickness - embeddedDepth) / 2
}

/** The render node of the text being edited: a session-added part by key, else a saved one by ordinal. */
export function textPartNode(
  group: THREE.Object3D,
  addedPartKey: string | null,
  bakedPartIndex: number | null
): THREE.Object3D | null {
  let found: THREE.Object3D | null = null
  if (addedPartKey) {
    rotorOf(group).traverse((node) => {
      if (node.userData.addedPartKey === addedPartKey) found = node
    })
  }
  if (!found && bakedPartIndex != null) {
    rotorOf(group).traverse((node) => {
      const ref = node.userData.partRef as { partIndex: number } | undefined
      if (ref?.partIndex === bakedPartIndex) found = node
    })
  }
  return found
}

/**
 * Find the current world anchor when rebuilding text. A pointer hit wins; otherwise an added
 * part keeps its live mesh position. A saved baked part has no added key, so use its part index
 * before asking buildTextPlacement to infer a new landing, which could move side-wall text up.
 */
export function textAnchorForEdit(
  group: THREE.Object3D,
  pointed: THREE.Vector3 | null,
  addedPartKey: string | null,
  bakedPartIndex: number | null
): THREE.Vector3 | null {
  if (pointed) return pointed.clone()
  const node = textPartNode(group, addedPartKey, bakedPartIndex)
  return node ? node.getWorldPosition(new THREE.Vector3()) : null
}

/** A point on a surface and the direction the surface faces there, on the plate. */
export interface SurfacePoint {
  point: THREE.Vector3
  normal: THREE.Vector3
}

/**
 * The host surface nearest a point on the plate, or null for a host with no surface of its own.
 *
 * `context` names the saved text parts, so the text being rebuilt is not found as its own host.
 */
export function hostSurfaceNear(
  group: THREE.Object3D,
  point: THREE.Vector3,
  context: TextRebuildContext | null = null
): SurfacePoint | null {
  return nearestSurfaceAt(point, landingTargets(group, context), printableMeshBox(group))
}

/**
 * Whether an existing text's body lies in the surface it was placed on or stands on it, measured.
 *
 * Needed for one case only: a modifier, whose seat changed from raised to sunk. A file cannot say
 * which rule built it, but the mesh can. The letters nearest the surface point are measured along
 * its normal: a raised text reaches from its sink depth below the surface to its thickness above
 * it, a sunk one from the two together below up to the surface, and the middle
 * of what was measured is matched to the nearer of the two. Only the nearest letters are read, so a
 * surface that curves away under the rest of the text does not enter into it.
 *
 * `thickness` and `embeddedDepth` are the existing text's, in plate millimetres. Null when the
 * text has no mesh to measure.
 */
export function measuredTextSeat(
  textNode: THREE.Object3D,
  surface: SurfacePoint,
  existing: Pick<TextToolValue, 'thickness' | 'embeddedDepth'>
): TextSeat | null {
  const normal = surface.normal.clone().normalize()
  const offsets: Array<{ along: number; aside: number }> = []
  let nearest = Infinity
  forEachWorldVertex(textNode, (vertex) => {
    const along = vertex.sub(surface.point).dot(normal)
    const aside = vertex.addScaledVector(normal, -along).length()
    offsets.push({ along, aside })
    nearest = Math.min(nearest, aside)
  })
  if (offsets.length === 0) return null

  // One thickness past the nearest vertex takes in both faces of the nearest letter and no more.
  const reach = nearest + existing.thickness + existing.embeddedDepth
  let lowest = Infinity
  let highest = -Infinity
  for (const offset of offsets) {
    if (offset.aside > reach) continue
    lowest = Math.min(lowest, offset.along)
    highest = Math.max(highest, offset.along)
  }
  const middle = (lowest + highest) / 2
  const sunk = Math.abs(middle - textSeatDepth(existing, 'sunk'))
  const raised = Math.abs(middle - textSeatDepth(existing, 'raised'))
  return sunk < raised ? 'sunk' : 'raised'
}

/**
 * The face normal a wrapped text of ours was built along, so a rebuild reads the same way.
 *
 * Released versions carried a face's normal onto the plate as if it were a direction, which is not
 * square to the face on a host that is turned and then scaled unevenly. Text placed there was cut
 * along a tilted plane, and rebuilding it along the true normal turns it about its anchor. Nothing
 * in the record tells the two apart, so on such a host the text is built both ways with the settings
 * it has and the one nearer to what is drawn wins. Everywhere else the two normals are the same.
 */
function normalOfStandingText(
  surface: SurfacePoint & { object: THREE.Object3D },
  standing: NonNullable<TextRebuildContext['standing']>,
  build: (normal: THREE.Vector3) => TextPlacement | null
): THREE.Vector3 {
  const toPlate = new THREE.Matrix3().setFromMatrix4(surface.object.matrixWorld)
  const released = surface.normal.clone().applyMatrix3(toPlate.clone().transpose()).applyMatrix3(toPlate).normalize()
  if (released.distanceTo(surface.normal) < SAME_NORMAL) return surface.normal

  const drawn: THREE.Vector3[] = []
  forEachWorldVertex(standing.node, (vertex) => { drawn.push(vertex) })
  const drawnReach = reachOf(drawn)

  /** How far a build along `normal` ends up from what is drawn, mm. */
  const missBy = (normal: THREE.Vector3): number => {
    const built = build(normal)
    if (!built) return Infinity
    const matrix = new THREE.Matrix4()
      .compose(built.position, new THREE.Quaternion().setFromEuler(built.rotation), built.scale)
      .premultiply(built.rotor.matrixWorld)
    const vertices: THREE.Vector3[] = []
    for (let index = 0; index < built.soup.length; index += 3) {
      vertices.push(new THREE.Vector3().fromArray(built.soup, index).applyMatrix4(matrix))
    }
    return Math.max(...reachOf(vertices).map((reach, index) => Math.abs(reach - drawnReach[index]!)))
  }
  return missBy(released) < missBy(surface.normal) ? released : surface.normal
}

/**
 * How far a cloud of points reaches along each axis, edge and corner direction of a cube.
 *
 * Enough to tell a text from the same text turned a little, whatever order a file kept its
 * vertices in and even when the font it was made in is not the one at hand.
 */
function reachOf(points: readonly THREE.Vector3[]): number[] {
  const steps = [-1, 0, 1]
  const directions = steps.flatMap((x) => steps.flatMap((y) => steps.map((z) => new THREE.Vector3(x, y, z))))
    .filter((direction) => direction.lengthSq() > 0)
    .map((direction) => direction.normalize())
  return directions.map((direction) =>
    points.reduce((most, point) => Math.max(most, point.dot(direction)), -Infinity))
}

/** Call `visit` with every vertex of a node's meshes, on the plate. The vector is the caller's to change. */
function forEachWorldVertex(node: THREE.Object3D, visit: (vertex: THREE.Vector3) => void): void {
  node.traverse((child) => {
    const mesh = child as THREE.Mesh
    const position = mesh.isMesh ? mesh.geometry.getAttribute('position') : null
    if (!position) return
    mesh.updateWorldMatrix(true, false)
    for (let index = 0; index < position.count; index += 1) {
      visit(new THREE.Vector3()
        .fromBufferAttribute(position as THREE.BufferAttribute, index)
        .applyMatrix4(mesh.matrixWorld))
    }
  })
}

/**
 * Where something new lands on a host: its uppermost real surface near the middle.
 *
 * SAMPLE the footprint rather than betting on one ray. A single ray down the exact centre is what
 * left text floating: measured on a divided storage box it returned NO hit at all, because the centre
 * line passes through a gap between dividers, and the bounding box's top is thin air on any open or
 * concave model. The highest hit wins, so nothing drops into a well beside that surface. Null when no
 * ray hits anything, which a closed model cannot do.
 */
export function defaultSurfacePoint(
  group: THREE.Object3D,
  targets: readonly THREE.Mesh[] = landingTargets(group, null)
): SurfacePoint | null {
  const box = printableMeshBox(group)
  if (box.isEmpty()) return null
  const centre = box.getCenter(new THREE.Vector3())
  const spanX = (box.max.x - box.min.x) / 4
  const spanY = (box.max.y - box.min.y) / 4
  const above = box.max.z + Math.max(box.max.z - box.min.z, 1)
  const offsets: ReadonlyArray<readonly [number, number]> = [
    [0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]
  ]

  let landing: THREE.Intersection | undefined
  for (const [dx, dy] of offsets) {
    const ray = new THREE.Raycaster(
      new THREE.Vector3(centre.x + dx * spanX, centre.y + dy * spanY, above),
      new THREE.Vector3(0, 0, -1)
    )
    const hit = ray.intersectObjects(targets as THREE.Mesh[], false)[0]
    if (hit?.face && (!landing || hit.point.z > landing.point.z)) landing = hit
  }
  return landing?.face
    ? { point: landing.point.clone(), normal: worldFaceNormal(landing.object, landing.face.normal) }
    : null
}

/**
 * Build text on a host or re-seat it on the pointed surface during a drag.
 * The returned mesh coordinates are local to the host's rotor; null means no glyphs were built.
 * `wrapped` says the mesh was built lying on the surface rather than as one flat block.
 */
export function buildTextPlacement(
  group: THREE.Object3D,
  textTool: TextToolValue,
  face: TextFontFace,
  font: Font,
  anchorWorld?: THREE.Vector3 | null,
  pointedNormal?: THREE.Vector3 | null
) {
  const geometryOptions = textGeometryOptions(textTool)
  const soup = buildTextSoup(font, geometryOptions)
  if (soup.length === 0) return null
  const rotor = rotorOf(group)
  rotor.updateWorldMatrix(true, false)
  const context = rebuildContextOf(group)
  // Land on real geometry, falling back to the top of the bounding box only when there is none.
  const box = printableMeshBox(group)
  const centre = box.isEmpty()
    ? new THREE.Vector3()
    : new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.max.z)
  const targets = landingTargets(group, context)
  const landing = anchorWorld ? null : defaultSurfacePoint(group, targets)
  // TEXT LIVES ON A SURFACE. Both of these end at a point the model actually has geometry at,
  // because everything downstream -- the normal, the flat-versus-wrap decision, the cut contour --
  // is meaningless for a point floating in space. Measured on this project's hole insert, the
  // earlier "centre XY at the landing's height" gave a point 47mm from ANY surface, because the
  // centre column passes through a slot: the ray that found the height landed somewhere else
  // entirely, and combining one ray's XY with another's Z lands on nothing.
  //
  // Creating uses where the sampling ray actually hit. Dragging snaps to the nearest surface, so
  // pulling the text off the edge of the model keeps it on the model rather than stranding it.
  // The anchor is ALWAYS resolved onto the surface, even when the pointer named the face.
  //
  // A drag adds the grab offset in world space, which is exact on a plane and drifts on anything
  // curved -- the seat walks off the surface a little further with every move. Once it is off, the
  // cut there is degenerate and the whole run collapses onto a single point: text that behaved for
  // the first few moves and then tangled into a knot. Snapping the point back costs one lookup and
  // makes the drift unaccumulatable.
  //
  // The NORMAL still comes from the pointer when there is one: the cursor named the face, and that
  // is more trustworthy than re-deriving it from a snapped point near an edge.
  const snapped = anchorWorld ? nearestSurfaceAt(anchorWorld, targets, box) : null
  const dragged = pointedNormal && anchorWorld
    ? { point: snapped?.point.clone() ?? anchorWorld.clone(), normal: pointedNormal.clone() }
    : snapped
  const worldPoint = anchorWorld
    ? (dragged?.point.clone() ?? anchorWorld.clone())
    : (landing?.point.clone() ?? new THREE.Vector3(centre.x, centre.y, centre.z))
  const nearby = dragged

  // Everything below is decided in WORLD space and converted ONCE, by inverting the host's world
  // matrix. That matrix carries rotation, scale and any reflection, so a flipped or laid-flat host
  // is handled by construction. Patching a rotation onto a position computed some other way was
  // tried and could not work: the pieces were in different frames.
  //
  // Two things this buys. The text stays upright on the PLATE however the model is oriented, which
  // is what Studio does and what the identity rotation could not give. And the depth offset -- the
  // soup is extruded symmetrically about its own centre, so a Cut left on the surface would remove
  // only half its depth -- is applied along world UP rather than the host's local Z, which on a
  // flipped part pointed into the model instead of out of it.
  //
  // Which way that offset goes is the text's SEAT. A fresh text and a pointed one are placed anew;
  // a rebuild around an anchor alone keeps the seat the text already has.
  const placedAnew = !anchorWorld || Boolean(pointedNormal)
  const depth = textSeatDepth(textTool, textSeatFor(textTool.operation, placedAnew, context?.modifierSeat))
  /** One flat block on the surface: the mode's own answer, and every surface path's fallback. */
  const flatPlacement = () => {
    const desiredWorld = new THREE.Matrix4().makeTranslation(
      worldPoint.x, worldPoint.y, worldPoint.z + depth
    )
    const local = new THREE.Matrix4().copy(rotor.matrixWorld).invert().multiply(desiredWorld)
    // A host stretched and then turned can only be countered with a slant, which goes into the mesh,
    // as for a wrapped text.
    const placed = placeSoupExactly(soup, local)
    return { face, ...placed, ...(placed.soup === soup ? {} : { block: soup }), rotor, wrapped: false }
  }
  // SURFACE modes do not place a flat block at all: the text is built already lying on the
  // surface, so the geometry carries the placement and the part sits at the host's own origin.
  // This is BambuStudio's model -- a position and normal per character along a cut contour --
  // and it is why text in a bore wraps around it instead of hovering above the rim.
  // A surface mode only means something on a surface that CURVES away from the text. On a flat
  // top face the baseline plane cuts the object's whole silhouette at that height, so the run
  // would wrap around the entire perimeter instead of sitting where the user is looking.
  // BambuStudio's surface text likewise reads as flat on a flat face, so the flat path IS the
  // right answer here rather than a fallback.
  const standingNormal = textTool.surfaceMode !== 'horizontal' && context?.standing && !pointedNormal && snapped
    ? normalOfStandingText(snapped, context.standing, (normal) =>
      buildTextPlacement(group, context.standing!.value, face, font, anchorWorld, normal))
    : null
  const landedNormal = standingNormal ?? nearby?.normal ?? landing?.normal ?? new THREE.Vector3(0, 0, 1)
  // No flat-face gate: with the cut plane taken from the surface's own up direction, a flat face
  // yields a straight contour by construction, exactly as it does in Studio. The gate that used to
  // sit here was papering over the world-Z plane below it.
  if (textTool.surfaceMode !== 'horizontal') {
    // Built from the raycast TARGETS, not the whole group: `collectWorldTriangles` keeps a Join
    // text mesh (it is printed geometry, not a viewport aid), so slicing the group would cut the
    // previous rebuild's letterforms along with the host and `loopNearest` could pick a letter's
    // own contour -- the text wrapping around itself. `targets` already excludes added parts.
    //
    // Deliberately NOT cached across the editing session. It looks like the obvious candidate --
    // it walks every triangle of the host, on every keystroke -- and a session cache was built and
    // then removed, because the measurement did not support it: mean main-thread blocking per
    // rebuild went 1368ms -> 1297ms, inside the noise. A CPU profile of the same keystrokes says
    // why. The top twenty self-time entries are ALL React and Joy/emotion (`useSlot`,
    // `useThemeProps`, `handleInterpolation`, `jsxDEV`); not one text-geometry function appears.
    // The per-keystroke cost is the editor's tree re-rendering, not this walk. Cache it only with
    // a profile that actually names it.
    const hostSoup = worldTrianglesOf(targets)
    // The baseline plane sits at the anchor's own height. `depth` does NOT belong here: it is a
    // distance INTO the surface, and on a vertical wall shifting the plane by it just slides the
    // ring up and down the wall. It is applied along each glyph's own normal below instead.
    // BambuStudio's frame (`generate_text_tran_in_world`): z is the surface normal, y is
    // `suggest_up` of it, x is y x z -- and the CUT PLANE's normal is y, the text's own up
    // (`GLGizmoText.cpp:3180`). Slicing with a fixed world-Z plane, as this did, is right only by
    // coincidence on a vertical wall: on a flat face a horizontal cut returns that face's
    // OUTLINE, so the text could only fan around a circle. Studio carries no flat-face special
    // case because its plane is vertical there, and a vertical cut of a flat face is a line.
    const seat = { x: worldPoint.x, y: worldPoint.y, z: worldPoint.z }
    const surfaceZ = { x: landedNormal.x, y: landedNormal.y, z: landedNormal.z }
    // `surfaceHorizontal` forces up to WORLD up (Studio's SURFACE_HORIZONAL, `GLGizmoText.cpp:1429`),
    // which makes the cut plane horizontal whatever the surface is doing. That is the whole
    // difference between the two modes: plain `surface` takes its plane from the surface, so on a
    // tilted or domed face the contour rises and falls and the letters ride it -- correct, but it
    // reads as a ragged baseline. Horizontal cuts at constant height, so the baseline is level.
    const baseUp = textTool.surfaceMode === 'surfaceHorizontal' && Math.abs(surfaceZ.z) < 0.999
      ? { x: 0, y: 0, z: 1 }
      : suggestUp(surfaceZ)
    // Angle rotates the FRAME about the surface normal, as Studio's `generate_text_tran_in_world`
    // composes `rotate_trans` into the text transform. Rotating the frame turns the cut plane with
    // it, so the contour, the reading direction and every glyph follow -- rotating the glyphs
    // alone would tilt the letters off a baseline that had not moved.
    const surfaceUp = textTool.rotateAngle === 0
      ? baseUp
      : (() => {
        const rotated = new THREE.Vector3(baseUp.x, baseUp.y, baseUp.z)
          .applyAxisAngle(landedNormal.clone().normalize(), THREE.MathUtils.degToRad(textTool.rotateAngle))
        return { x: rotated.x, y: rotated.y, z: rotated.z }
      })()
    // One contour PER LINE, each cut at that line's own height, so a second line follows the
    // surface where it is instead of repeating the first line's curve. Which contour of a cut,
    // which way it reads, where the line starts on it and what a line does when its plane misses
    // the object are all `seatTextLines`' rules.
    //
    // Null means the text cannot be seated as a whole: no contour at that height, or one shorter
    // than a line. Falling through to flat placement is the honest answer -- text that is visibly
    // not wrapped beats text tangled into a ball, or silently adding nothing.
    const layout = layoutText(font, geometryOptions)
    const lineFrames = seatTextLines({
      hostSoup,
      seat,
      up: surfaceUp,
      outward: { x: landedNormal.x, y: landedNormal.y, z: landedNormal.z },
      lines: layout.lines.map((line) => ({
        offset: line.offsetY,
        advances: line.glyphs.map((glyph) => glyph.advance)
      })),
      align: textTool.horizontalAlign ?? 'center'
    })
    if (lineFrames) {
      // Stand each glyph off along the surface it sits on. The soup is extruded symmetrically
      // about its own centre, so a glyph left exactly on the contour is half inside the wall --
      // which on a Cut removes only half the depth asked for, and on a Join buries half the
      // letterform. Along the NORMAL, not world up, because that is the only direction that means
      // "out of the surface" for a wall as well as a floor.
      const seated = lineFrames.flat().map((frame) => {
        if (!frame) return null
        return {
          ...frame,
          position: {
            x: frame.position.x + frame.normal.x * depth,
            y: frame.position.y + frame.normal.y * depth,
            z: frame.position.z + frame.normal.z * depth
          }
        }
      })
      const worldSoup = buildSurfaceTextSoup(font, geometryOptions, seated)
      if (worldSoup.length > 0) {
        // Into the host's frame, since a part's geometry is stored object-local.
        const toLocal = new THREE.Matrix4().copy(rotor.matrixWorld).invert()
        // Wrapped geometry is built in place, so it would naturally sit at the host's origin with
        // the placement baked into the vertices. It is re-centred on the anchor instead, and the
        // anchor handed back as the part's position, so the part's TRANSFORM still says where the
        // text is. Dragging depends on that: the gizmo reports the mesh's world position, and if
        // every wrap sat at the origin, that reading would be the host's origin no matter where
        // the letters actually were, and the next re-projection would snap them back to it.
        const localAnchor = worldPoint.clone().applyMatrix4(toLocal)
        const point = new THREE.Vector3()
        for (let i = 0; i < worldSoup.length; i += 3) {
          point.set(worldSoup[i]!, worldSoup[i + 1]!, worldSoup[i + 2]!).applyMatrix4(toLocal)
          worldSoup[i] = point.x - localAnchor.x
          worldSoup[i + 1] = point.y - localAnchor.y
          worldSoup[i + 2] = point.z - localAnchor.z
        }
        return {
          face,
          soup: worldSoup,
          position: localAnchor,
          rotation: new THREE.Euler(),
          scale: new THREE.Vector3(1, 1, 1),
          rotor,
          wrapped: true
        }
      }
    }
    // Not seated, or seated and built nothing: fall through to flat placement.
  }

  return flatPlacement()

}

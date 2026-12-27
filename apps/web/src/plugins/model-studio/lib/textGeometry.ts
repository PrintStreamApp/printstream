/**
 * Turning typed text into printable geometry for the editor's Text tool.
 *
 * Produces a world-unit triangle soup (9 floats per triangle) in the same shape
 * `primitivePartSoup` produces, so text rides the existing staged-import / added-part pipeline
 * rather than needing a seam of its own.
 *
 * **Holes are the whole difficulty.** A glyph is several closed contours and the inner ones are
 * counters: the bowl of an `o`, both eyes of an `8`. Extrude every contour as a solid and the text
 * looks right in outline while printing as filled blobs.
 *
 * Contours are classified by NESTING DEPTH -- how many other contours enclose them, even meaning
 * solid and odd meaning hole. Three.js's own `ShapePath.toShapes` was the obvious choice and is what
 * its `FontLoader` uses, but it decides by comparing each contour's winding against the first one,
 * and on r169 that measurably misclassifies multi-counter glyphs: `8` came back as two shapes with
 * one hole between them (one eye extruded SOLID) and `B` likewise, while single-counter glyphs like
 * `o` were fine. Passing the other `isCCW` value changed nothing, since the parameter is ignored.
 * Nesting depth needs no winding convention at all, so it is immune to whatever a given font does.
 *
 * **Font coordinates are Y-DOWN and ours are Y-UP**, so every Y is negated on the way in. With the
 * depth rule that flip is harmless; it only ever mattered because winding heuristics care.
 *
 * **Where each glyph goes is not decided here.** Lines, alignment and letter rotation belong to
 * `textLayout.ts`, which both builders below read, so flat and surface text cannot disagree.
 */
import * as THREE from 'three'
import type { Font, Path as OpentypePath } from 'opentype.js'
import type { TextVerticalAlign } from '@printstream/shared/three-mf'
import {
  layoutText, textLines, type LaidOutGlyph, type TextLayout, type TextLayoutOptions
} from './textLayout'

/** Curve subdivision per glyph segment. Studio's text is smooth at print scale; 6 is ample. */
const CURVE_SEGMENTS = 6
/** Points sampled per contour when testing containment. Enough to resolve a counter's shape. */
const CONTAINMENT_SAMPLES = 24

export interface TextGeometryOptions extends TextLayoutOptions {
  /** Extrusion depth in mm. */
  thickness: number
  /** Rotation about the extrusion axis, degrees. Studio's `rotate_angle`. */
  rotateAngle: number
}

/**
 * The 2D outlines for `text`, one {@link THREE.Shape} per glyph contour group, in millimetres and
 * Y-up. Each line runs along +X from its aligned edge, with the first line's baseline at its own
 * offset from the anchor and every later line one line height below the one before.
 *
 * Exported for its own sake because hole detection is the part that silently produces wrong prints,
 * and asserting on shapes is far more direct than asserting on a triangle soup.
 */
export function textShapes(font: Font, options: TextLayoutOptions): THREE.Shape[] {
  return layoutShapes(layoutText(font, options))
}

/** Every glyph of a layout as shapes, each moved to its place in its line. */
function layoutShapes(layout: TextLayout): THREE.Shape[] {
  const shapes: THREE.Shape[] = []
  for (const line of layout.lines) {
    for (const glyph of line.glyphs) {
      if (glyph.path) shapes.push(...shapesFromPath(glyph.path, line.shiftX + glyph.x, line.offsetY))
    }
  }
  return shapes
}

/** The glyphs of a layout in reading order, which is the order surface frames are given in. */
function layoutGlyphs(layout: TextLayout): LaidOutGlyph[] {
  return layout.lines.flatMap((line) => line.glyphs)
}

/** A closed contour: its curve, and sampled points for containment tests. */
interface Contour {
  path: THREE.Path
  points: THREE.Vector2[]
}

/**
 * One glyph's contours as shapes, with counters attached as holes rather than as solids.
 *
 * `offsetX` and `offsetY` place the glyph: the path is drawn at its own origin, and the layout
 * says where that origin goes.
 */
function shapesFromPath(path: OpentypePath, offsetX = 0, offsetY = 0): THREE.Shape[] {
  const contours: Contour[] = []
  let current: THREE.Path | null = null
  // Negate Y: font paths are Y-down, the bed is Y-up.
  const atX = (value: number | undefined): number => (value ?? 0) + offsetX
  const atY = (value: number | undefined): number => -(value ?? 0) + offsetY
  for (const command of path.commands) {
    const x = atX(command.x)
    const y = atY(command.y)
    switch (command.type) {
      case 'M':
        current = new THREE.Path()
        current.moveTo(x, y)
        contours.push({ path: current, points: [] })
        break
      case 'L': current?.lineTo(x, y); break
      case 'Q': current?.quadraticCurveTo(atX(command.x1), atY(command.y1), x, y); break
      case 'C': current?.bezierCurveTo(
        atX(command.x1), atY(command.y1), atX(command.x2), atY(command.y2), x, y); break
      case 'Z': if (current) current.autoClose = true; break
      default: break
    }
  }
  for (const contour of contours) contour.points = contour.path.getPoints(CONTAINMENT_SAMPLES)

  // Depth = how many other contours enclose this one. Even is solid, odd is a hole of the
  // innermost contour that encloses it, which is what nests a counter inside the right glyph
  // rather than inside a neighbour that merely overlaps its bounding box.
  const shapes: THREE.Shape[] = []
  const shapeFor = new Map<number, THREE.Shape>()
  const enclosers = contours.map((contour, index) =>
    contours.reduce<number[]>((found, other, otherIndex) => {
      if (otherIndex !== index && contour.points.length > 0 && containsPoint(other.points, contour.points[0]!)) {
        found.push(otherIndex)
      }
      return found
    }, []))

  contours.forEach((contour, index) => {
    if (enclosers[index]!.length % 2 !== 0) return
    const shape = new THREE.Shape(contour.points)
    shape.curves = contour.path.curves
    shape.autoClose = true
    shapeFor.set(index, shape)
    shapes.push(shape)
  })
  contours.forEach((contour, index) => {
    const around = enclosers[index]!
    if (around.length % 2 === 0) return
    // The innermost enclosing SOLID is the one with the most enclosers of its own.
    const parent = around
      .filter((i) => shapeFor.has(i))
      .sort((a, b) => enclosers[b]!.length - enclosers[a]!.length)[0]
    if (parent == null) return
    const hole = new THREE.Path(contour.points)
    hole.curves = contour.path.curves
    hole.autoClose = true
    shapeFor.get(parent)!.holes.push(hole)
  })
  return shapes
}

/** Ray-casting point-in-polygon over a contour's sampled points. */
function containsPoint(polygon: ReadonlyArray<THREE.Vector2>, point: THREE.Vector2): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!
    const b = polygon[j]!
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/**
 * Extruded triangle soup for `text`, extruded symmetrically about z = 0, rotated about Z by
 * `rotateAngle`, and placed so the origin is the text's ANCHOR: the point its alignment is measured
 * against, and the point the part is positioned by.
 *
 * With the default alignment (centre, middle) that anchor is the middle of the ink, so the soup is
 * centred on the origin. Centred rather than floored because text is added as a PART, and a part is
 * placed by one point relative to its host (the same reason `primitivePartSoup` centres). Left or
 * right alignment puts that edge of every line on the origin instead, and top or bottom puts the
 * first line's ascent or the last line's baseline there, as BambuStudio does.
 *
 * Returns an empty array for text that produces no outlines at all, e.g. a string of spaces, which
 * the caller should treat as "nothing to add" rather than as an empty part.
 */
export function buildTextSoup(font: Font, options: TextGeometryOptions): Float32Array {
  const layout = layoutText(font, options)
  const shapes = layoutShapes(layout)
  if (shapes.length === 0) return new Float32Array(0)

  const geometry = new THREE.ExtrudeGeometry(shapes, {
    depth: options.thickness,
    bevelEnabled: false,
    curveSegments: CURVE_SEGMENTS
  })
  // Extrusion runs 0..thickness; centre it so the part's own middle is its origin.
  geometry.translate(0, 0, -options.thickness / 2)
  anchorFlatText(geometry, options, layout)

  // ExtrudeGeometry may already be non-indexed. Calling toNonIndexed then only warns and clones.
  const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry
  const positions = nonIndexed.getAttribute('position')
  const soup = new Float32Array(positions.array.length)
  soup.set(positions.array as Float32Array)
  geometry.dispose()
  if (nonIndexed !== geometry) nonIndexed.dispose()
  return soup
}

/**
 * Move flat text so its anchor is the origin, and turn it about that anchor.
 *
 * ONE line with the default alignment keeps the rule this tool always had: turn first, then centre
 * the ink's bounding box, so a rotated block stays centred on the point it was placed at and text
 * saved before alignment existed rebuilds exactly where it was. Any other alignment names an edge,
 * and an edge only means something in the text's own frame, so there the anchor is set BEFORE the
 * turn and the text swings about it.
 *
 * SEVERAL lines hang from the anchor by their line offsets, as they do on a surface and in
 * BambuStudio (`Emboss.cpp:2215`), and a line break at either end counts as a line. Centring the
 * whole block's ink instead cancelled those offsets: "Text" followed by a line break sat exactly
 * where "Text" does when flat and half a line higher on a surface.
 */
function anchorFlatText(geometry: THREE.BufferGeometry, options: TextGeometryOptions, layout: TextLayout): void {
  const horizontal = options.horizontalAlign ?? 'center'
  const vertical = options.verticalAlign ?? 'middle'
  const angle = (options.rotateAngle * Math.PI) / 180
  const severalLines = layout.lines.length > 1

  if (centresAfterTurning(options, layout.lines.length)) {
    if (options.rotateAngle) geometry.rotateZ(angle)
    centreOnOrigin(geometry, true, true)
    return
  }

  // The layout has already put a left or right edge on x = 0 and hung the lines from the anchor;
  // what is left is the axis that asks for the middle, and the font's own offset for a top line.
  centreOnOrigin(geometry, horizontal === 'center' && !severalLines, vertical === 'middle' && !severalLines)
  if (vertical === 'middle' && severalLines) geometry.translate(0, -lineInkCentreY(layout), 0)
  if (vertical === 'top') geometry.translate(0, -layout.ascent, 0)
  if (options.rotateAngle) geometry.rotateZ(angle)
}

/** One line with the default alignment: the text this tool has always turned first and centred after. */
function centresAfterTurning(options: TextLayoutOptions, lineCount: number): boolean {
  return lineCount === 1
    && (options.horizontalAlign ?? 'center') === 'center'
    && (options.verticalAlign ?? 'middle') === 'middle'
}

/**
 * How far a flat soup has to move for its turn to be about the middle of the UPRIGHT text.
 *
 * One line with the default alignment is turned first and centred after, so its origin is the
 * middle of the turned ink, which is not the middle of the upright ink turned. The difference is
 * a fraction of a letter, and it does not matter while the angle stays in the vertices. It matters
 * when a placement takes the angle back out (`studioFlatTransform`): the text then has to come out
 * exactly where the upright text is. Zero for every other text, which is anchored before it turns.
 *
 * `soup` is what {@link buildTextSoup} built from `options`.
 */
export function flatTextPivotOffset(soup: Float32Array, options: TextGeometryOptions): { x: number; y: number } {
  if (!options.rotateAngle || !centresAfterTurning(options, textLines(options.text).length)) return { x: 0, y: 0 }

  // Turn the soup back upright and see where the middle of its ink went.
  const angle = (options.rotateAngle * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const min = { x: Infinity, y: Infinity }
  const max = { x: -Infinity, y: -Infinity }
  for (let i = 0; i < soup.length; i += 3) {
    const x = soup[i]! * cos + soup[i + 1]! * sin
    const y = -soup[i]! * sin + soup[i + 1]! * cos
    min.x = Math.min(min.x, x)
    max.x = Math.max(max.x, x)
    min.y = Math.min(min.y, y)
    max.y = Math.max(max.y, y)
  }
  if (!Number.isFinite(min.x)) return { x: 0, y: 0 }
  const upright = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }
  // Back into the soup's own, turned, coordinates, and against the drift.
  return { x: -(upright.x * cos - upright.y * sin), y: -(upright.x * sin + upright.y * cos) }
}

/**
 * Middle of the ink of a layout's glyphs, each measured from its own baseline, in mm.
 *
 * This is what a middle-aligned line is centred on: the same number for every line, so the lines
 * keep their spacing, and the same number {@link buildSurfaceTextSoup} drops each surface line by,
 * so flat text and surface text on a flat face come out in the same place.
 */
function lineInkCentreY(layout: TextLayout): number {
  let min = Infinity
  let max = -Infinity
  for (const glyph of layoutGlyphs(layout)) {
    if (!glyph.path) continue
    for (const shape of shapesFromPath(glyph.path)) {
      for (const point of shape.extractPoints(CURVE_SEGMENTS).shape) {
        min = Math.min(min, point.y)
        max = Math.max(max, point.y)
      }
    }
  }
  return Number.isFinite(min) ? (min + max) / 2 : 0
}

/** Centre the geometry's bounding box on the origin along the chosen axes. */
function centreOnOrigin(geometry: THREE.BufferGeometry, alongX: boolean, alongY: boolean): void {
  geometry.computeBoundingBox()
  const box = geometry.boundingBox
  if (!box) return
  geometry.translate(
    alongX ? -(box.min.x + box.max.x) / 2 : 0,
    alongY ? -(box.min.y + box.max.y) / 2 : 0,
    0
  )
}

/**
 * Per-glyph advance widths in mm, in reading order, including the letter gap.
 *
 * This is what {@link seatGlyphs} distributes along a contour, so it must match the spacing the flat
 * layout would have produced: surface text that spaces differently from flat text of the same
 * settings reads as a different font.
 */
export function glyphAdvances(font: Font, options: TextLayoutOptions): number[] {
  // Read from the one layout, so the advances are kerned and widened exactly as `textShapes`
  // moves its pen. Computing them separately is how the same word came to space one way flat and
  // another on a surface for any font carrying a `kern` table.
  return layoutGlyphs(layoutText(font, options)).map((glyph) => glyph.advance)
}

/**
 * Extruded soup for text seated on a surface: one glyph per frame, each turned to its own point on
 * the contour, welded into a single soup.
 *
 * The counterpart to {@link buildTextSoup}, which extrudes the whole run flat. Here each glyph is
 * built at the origin and then placed, which is what lets a run follow curvature -- a single flat
 * mesh can only ever be tangent at one point.
 *
 * `frames` is positional against the layout's glyphs in reading order, every line after the one
 * before (line breaks themselves have no glyph), and may contain nulls where a glyph ran off an open
 * contour; those glyphs are skipped rather than stacked at the end.
 *
 * Each frame sits on its own line's contour, cut at that line's height, so a glyph only needs the
 * offset every line shares: where the font's baseline lies relative to the contour.
 *
 * The soup is returned in the frames' own space (the host's), NOT centred, because the frames
 * already say where each glyph belongs.
 */
export function buildSurfaceTextSoup(
  font: Font,
  options: TextGeometryOptions,
  frames: ReadonlyArray<{ position: Vec3Like; normal: Vec3Like; tangent: Vec3Like } | null>
): Float32Array {
  const layout = layoutText(font, options)
  const chunks: Float32Array[] = []
  const basis = new THREE.Matrix4()
  const xAxis = new THREE.Vector3()
  const yAxis = new THREE.Vector3()
  const zAxis = new THREE.Vector3()

  // Built up front so the run shares ONE vertical alignment. Every glyph is placed on its own frame,
  // which makes it tempting to centre each on its own bounding box -- and that is a typographic
  // disaster: centring vertically aligns letter CENTRES instead of BASELINES, so an `e` rides up
  // relative to a `T` and the run reads as though each letter were top-aligned. Flat text never
  // showed it because the whole run is one geometry with one baseline.
  const built = layoutGlyphs(layout).map((glyph, index) => {
    const frame = frames[index]
    if (!frame || !glyph.path) return null
    const shapes = shapesFromPath(glyph.path)
    if (shapes.length === 0) return null
    const geometry = new THREE.ExtrudeGeometry(shapes, {
      depth: options.thickness,
      bevelEnabled: false,
      curveSegments: CURVE_SEGMENTS
    })
    geometry.translate(0, 0, -options.thickness / 2)
    geometry.computeBoundingBox()
    return { frame, geometry, box: geometry.boundingBox }
  })

  // The run's own vertical extent, shared by every glyph, so relative heights survive while the text
  // as a whole still sits centred on the surface point the user placed it at.
  let runMinY = Infinity
  let runMaxY = -Infinity
  for (const entry of built) {
    if (!entry?.box) continue
    runMinY = Math.min(runMinY, entry.box.min.y)
    runMaxY = Math.max(runMaxY, entry.box.max.y)
  }
  const runCentreY = Number.isFinite(runMinY) ? (runMinY + runMaxY) / 2 : 0
  const baselineDrop = surfaceBaselineDrop(options.verticalAlign ?? 'middle', layout.ascent, runCentreY)

  built.forEach((entry) => {
    if (!entry) return
    const { frame, geometry, box } = entry
    // Horizontally each glyph centres on its OWN box, because its frame is its own seat on the
    // contour. Vertically they all share the run's centre, which is what keeps the baseline.
    if (box) geometry.translate(-(box.min.x + box.max.x) / 2, -baselineDrop, 0)

    // The glyph is built in XY extruding along +Z, so its axes map to the frame directly: the
    // baseline runs along the contour, and the extrusion runs out of the surface.
    zAxis.set(frame.normal.x, frame.normal.y, frame.normal.z).normalize()
    xAxis.set(frame.tangent.x, frame.tangent.y, frame.tangent.z)
    // Orthogonalise: a contour tangent is not exactly perpendicular to the surface normal on a
    // faceted mesh, and a skewed basis shears the letterforms.
    xAxis.sub(zAxis.clone().multiplyScalar(xAxis.dot(zAxis))).normalize()
    yAxis.crossVectors(zAxis, xAxis).normalize()
    basis.makeBasis(xAxis, yAxis, zAxis)
    basis.setPosition(frame.position.x, frame.position.y, frame.position.z)
    geometry.applyMatrix4(basis)

    const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry
    const positions = nonIndexed.getAttribute('position')
    chunks.push(new Float32Array(positions.array as Float32Array))
    geometry.dispose()
    if (nonIndexed !== geometry) nonIndexed.dispose()
  })

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const soup = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) { soup.set(chunk, offset); offset += chunk.length }
  return soup
}

/**
 * How far a surface line's baseline sits below its contour.
 *
 * Middle keeps the ink centred on the contour, which is what this tool has always done; top hangs
 * the line a whole ascent below it and bottom stands the baseline on it, as BambuStudio's
 * `get_align_y_offset` does for a single line.
 */
function surfaceBaselineDrop(align: TextVerticalAlign, ascent: number, inkCentreY: number): number {
  if (align === 'top') return ascent
  if (align === 'bottom') return 0
  return inkCentreY
}

/** Structural minimum of a 3D vector, so this module needs no dependency on the projection's types. */
interface Vec3Like { x: number; y: number; z: number }

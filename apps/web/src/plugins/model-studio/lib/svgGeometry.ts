/**
 * SVG artwork as extruded, printable triangles.
 *
 * The counterpart of `textGeometry.ts`, and deliberately the same shape: parse a 2D source into
 * `THREE.Shape`s, extrude them, and hand back a centred triangle soup the editor stages exactly like
 * an imported mesh. Everything downstream (staging, placement, part subtypes) is shared with the
 * text tool, so this module owns only what is specific to SVG.
 *
 * Three things about SVG that this has to get right, none of which apply to glyphs:
 *
 * 1. **Y points DOWN in SVG and UP in 3D.** Extruding the loader's output as-is mirrors the artwork,
 *    which is invisible on a symmetric logo and obvious on anything with lettering. Corrected by
 *    ROTATING the extruded solid 180 degrees about X, never by mirroring Y. Mirroring any single
 *    axis reverses orientation, which reverses every contour's winding and turns the solid
 *    inside-out: measured on a real 12-path logo, 2596 side-wall normals pointed inward against 1282
 *    outward, and it rendered as a featureless slab instead of the artwork. A simple test shape hides
 *    this completely, because an inside-out slab still looks like a slab.
 * 2. **SVG user units are not millimetres.** A file's coordinates may be any scale at all, so the
 *    caller asks for a WIDTH in mm and the artwork is scaled to it, keeping the source aspect.
 * 3. **Only filled paths make solids.** A stroke-only drawing produces no shapes, and the honest
 *    answer is "nothing to add" rather than an empty part -- the same contract `buildTextSoup` has
 *    for a string of spaces.
 */
import * as THREE from 'three'
import { SVGLoader } from 'three-stdlib'
import { isClosedSoup } from './meshBooleanCore'
import { extrudePlanarTriangles } from './planarExtrude'
import {
  disjointPieces,
  piecesToFlatTriangles,
  planarClipBudget,
  PlanarClipBudgetError,
  trianglePiece,
  type ConvexPiece,
  type PlanarClipBudget
} from './planarTriangleClip'
import { prepareSvgClipMarkup, readSvgClips, shapesToPieces, type SvgClips } from './svgClipPaths'
import { svgPathColor, type SvgColorLoop } from './svgColorRegions'

export { extrudePlanarTriangles }

/** Matches the text tool, so curved artwork and curved glyphs are tessellated alike. */
const CURVE_SEGMENTS = 12

/**
 * One source element's outlines, kept together and kept SEPARATE from its neighbours.
 *
 * Grouped per element because that is the unit a person drew and the unit they want back: a logo's
 * background, its ring and its emblem are three things, and merging them into one soup makes the
 * background impossible to delete and the emblem impossible to give its own filament. BambuStudio
 * tracks the same grouping internally (a `unique_id` per shape) before flattening it into one
 * volume.
 */
export interface SvgPiece {
  /**
   * 1-based number of this piece in the FILE, in paint order, which a saved part is matched by when
   * its artwork is updated. Pieces left out of the import still use up theirs: a clip path's own
   * shape, which the importer used to draw, and a shape its clip leaves nothing of.
   */
  index: number
  /** Fillable outlines from this element, holes already nested. Empty for a flat piece. */
  shapes: THREE.Shape[]
  /**
   * A piece already tessellated flat (triples of x,y,z at z = 0, counter-clockwise): a STROKED
   * element, or anything a clip path trimmed.
   *
   * Strokes cannot be expressed as outlines to extrude: a stroke is a ribbon of a given width around
   * a path, with joins and caps, and turning that back into a closed outline is a polygon-offset
   * problem. The loader already solves the hard half by triangulating the ribbon, so this carries
   * those triangles and {@link extrudePlanarTriangles} gives them thickness. Trimmed artwork comes
   * out of `planarTriangleClip.ts` as triangles for the same reason: no outline is ever rebuilt.
   */
  flatTriangles: Float32Array | Float64Array | null
  /** Bounds of this piece alone, source units, for naming and for ordering by size. */
  width: number
  height: number
}

/** Parsed artwork: its pieces, plus the bounds they occupy together. */
export interface ParsedSvg {
  /** In document order, which is paint order: the background, if there is one, is usually first. */
  pieces: SvgPiece[]
  /** Source bounding box over ALL pieces, for scaling and for the panel's height readout. */
  width: number
  height: number
  /**
   * Each path's enclosed area with the colour it was drawn in, in paint order, for importing the
   * artwork as coloured regions (`svgColorRegions.ts`). Empty when no path has a plain colour.
   */
  colorLoops: SvgColorLoop[]
  /**
   * How many elements sit under a clip path that could not be applied, and so came in whole. The
   * panel says so, because the artwork will not match the file.
   */
  clipsLeftWhole: number
  /** Whether the file has clip paths and the pieces are trimmed by them, for `SvgPartRecord`. */
  clipsApplied: boolean
}

/** How to read artwork. */
export interface SvgParseOptions {
  /**
   * Read clip paths the way the importer did before it knew them: nothing is trimmed, and the shapes
   * of a clip path outside `<defs>` are drawn. For reopening artwork saved by such a version, whose
   * parts would otherwise change shape and size, and one of them vanish, on an unchanged update.
   */
  ignoreClips?: boolean
}

/**
 * Read SVG markup into extrudable shapes.
 *
 * Requires a DOM: the loader parses markup with `DOMParser`, so this only runs in the browser (or a
 * jsdom test). That is consistent with the rest of the editor, which reads the user's file in the
 * tab and never uploads it.
 *
 * Each `<path>` contributes its own shapes with its own holes. Fills that overlap ACROSS paths are
 * not unioned, so they extrude as overlapping solids: the slicer resolves that into one body, which
 * is what BambuStudio's own SVG import does too.
 *
 * Clip paths are honoured (see `svgClipPaths.ts`): artwork under one is trimmed to it and the clip's
 * own shapes are left out. Everything measured here is measured AFTER trimming, so the width a
 * person asks for is the width of what they will get.
 */
export function parseSvgShapes(markup: string, { ignoreClips = false }: SvgParseOptions = {}): ParsedSvg {
  const hasClips = markup.includes('clipPath')
  const clipsApplied = hasClips && !ignoreClips
  const parsed = new SVGLoader().parse(clipsApplied ? prepareSvgClipMarkup(markup) : markup)
  const budget = planarClipBudget()
  const clips = clipsApplied ? readSvgClips(parsed.paths, CURVE_SEGMENTS, budget) : NO_CLIPS
  const pieces: SvgPiece[] = []
  const colorLoops: SvgColorLoop[] = []
  const skipped = new Set<unknown>()
  /** How many pieces the file has had so far, drawn or not. */
  let lastIndex = 0

  for (const path of parsed.paths) {
    if (clips.isClipShape(path)) {
      if (!clips.isAddedCopy(path)) lastIndex += pieceCountOf(path)
      continue
    }
    const style = path.userData?.style
    const clipped = clips.appliesTo(path)
    if (clips.isSkipped(path)) skipped.add(path.userData?.node)

    // `createShapes` is what nests a path's subpaths into holes, following the fill rule the loader
    // read off the element. Doing it per path rather than over the whole document keeps one path's
    // counters out of another path's outline.
    //
    // Cast because three-stdlib's own types disagree with themselves: `SVGResultPaths` (what
    // `parse` returns) re-declares `userData` as OPTIONAL, while three's `ShapePath` -- which it
    // extends, and which `createShapes` asks for -- declares it required. So the loader's output
    // does not satisfy the loader's own input. It reads `subPaths`, never `userData`.
    const shapes = SVGLoader.createShapes(path as THREE.ShapePath)

    // The enclosed area in the path's colour, for importing as coloured regions. Wanted whether or
    // not the file fills the path, which is why it is not tied to the fill piece below.
    const color = svgPathColor(style)
    let enclosed: ConvexPiece[] | null = null
    if (shapes.length > 0 && (color != null || clipped)) {
      enclosed = trimmedOrNull(() => clips.trim(path, shapesToPieces(shapes, CURVE_SEGMENTS, budget)).pieces)
      if (enclosed == null && clipped) skipped.add(path.userData?.node)
    }
    if (color != null && enclosed != null && enclosed.length > 0) colorLoops.push({ color, pieces: enclosed })

    // A path can carry BOTH a fill and a stroke, and they are different solids: BambuStudio splits
    // them the same way (one `unique_id` per fill and per stroke). Extruding only the fill loses the
    // outline of a line-art drawing entirely, which is what "this file has no filled shapes" used to
    // mean for anything drawn as strokes.
    if (isFilled(style) && shapes.length > 0) {
      lastIndex += 1
      const fill = clipped
        ? trimmedFill(lastIndex, shapes, enclosed)
        : { piece: outlinePiece(lastIndex, shapes), leftWhole: false }
      if (fill.piece) pieces.push(fill.piece)
      if (fill.leftWhole) skipped.add(path.userData?.node)
    }

    const stroked = strokeTrianglesFor(path)
    if (stroked) {
      lastIndex += 1
      const trimmed = clipped ? trimmedStroke(stroked, path, clips, budget) : stroked
      if (trimmed == null) skipped.add(path.userData?.node)
      const kept = trimmed ?? stroked
      if (kept.length > 0) pieces.push(flatPiece(lastIndex, kept))
    }
  }

  const whole = emptyBox()
  for (const piece of pieces) expandByPiece(whole, piece)
  const size = pieces.length === 0 ? new THREE.Vector2() : whole.getSize(new THREE.Vector2())
  return {
    pieces,
    width: size.x,
    height: size.y,
    colorLoops,
    clipsLeftWhole: hasClips && ignoreClips ? clippedElementCount(markup) : skipped.size,
    clipsApplied
  }
}

/** The clips of a document read without any. */
const NO_CLIPS: SvgClips = {
  isClipShape: () => false,
  isAddedCopy: () => false,
  appliesTo: () => false,
  isSkipped: () => false,
  trim: (_path, pieces) => ({ pieces: [...pieces], trimmed: false })
}

/** How many elements of a document a clip path should have trimmed, for a reading that trims none. */
function clippedElementCount(markup: string): number {
  const { paths } = new SVGLoader().parse(prepareSvgClipMarkup(markup))
  const clips = readSvgClips(paths, CURVE_SEGMENTS, planarClipBudget())
  return paths.filter((path) => !clips.isClipShape(path) && (clips.appliesTo(path) || clips.isSkipped(path))).length
}

/** How many pieces a path makes when it is drawn: its fill and its stroke, as each is painted. */
function pieceCountOf(path: LoadedPath): number {
  const isFillDrawn = isFilled(path.userData?.style) && SVGLoader.createShapes(path as THREE.ShapePath).length > 0
  return (isFillDrawn ? 1 : 0) + (strokeTrianglesFor(path) ? 1 : 0)
}

/** One path as the loader reports it. */
type LoadedPath = ReturnType<SVGLoader['parse']>['paths'][number]

/** Run a trim, giving null when the artwork is too intricate for it, so the shape is left whole. */
function trimmedOrNull<T>(trim: () => T): T | null {
  try {
    return trim()
  } catch (error) {
    if (error instanceof PlanarClipBudgetError) return null
    throw error
  }
}

/**
 * Trimmed pieces as flat triangles, or null unless they extrude to a closed solid.
 *
 * Trimming works to a tolerance. A result with a crack in it would slice wrongly with nothing to
 * show why, so it is checked here and the caller keeps the untrimmed shape instead.
 */
function soundFlatTriangles(pieces: readonly ConvexPiece[]): Float64Array | null {
  if (pieces.length === 0) return null
  const triangles = piecesToFlatTriangles(pieces)
  return isClosedSoup(extrudePlanarTriangles(triangles, 1)) ? triangles : null
}

/**
 * The fill of a clipped path: trimmed, absent when the clip leaves nothing of it, or the whole
 * outline (and `leftWhole`) when the trim could not be done or did not come out sound.
 */
function trimmedFill(index: number, shapes: THREE.Shape[], enclosed: ConvexPiece[] | null): { piece: SvgPiece | null; leftWhole: boolean } {
  if (enclosed != null && enclosed.length === 0) return { piece: null, leftWhole: false }
  const trimmed = enclosed == null ? null : soundFlatTriangles(enclosed)
  return trimmed == null
    ? { piece: outlinePiece(index, shapes), leftWhole: true }
    : { piece: flatPiece(index, trimmed), leftWhole: false }
}

/** A stroke ribbon trimmed by the path's clips: empty when nothing survives, null when left whole. */
function trimmedStroke(
  stroked: Float32Array,
  path: Parameters<SvgClips['trim']>[0],
  clips: SvgClips,
  budget: PlanarClipBudget
): Float64Array | null {
  const ribbon: ConvexPiece[] = []
  for (let i = 0; i < stroked.length; i += 9) {
    const piece = trianglePiece(
      stroked[i]!, stroked[i + 1]!, stroked[i + 3]!, stroked[i + 4]!, stroked[i + 6]!, stroked[i + 7]!
    )
    if (piece) ribbon.push(piece)
  }
  // A ribbon overlaps itself at joins and where the line crosses itself, and the overlap must be
  // counted once before it can be trimmed.
  const kept = trimmedOrNull(() => clips.trim(path, disjointPieces(ribbon.map((piece) => [piece]), budget)).pieces)
  if (kept == null) return null
  if (kept.length === 0) return new Float64Array(0)
  return soundFlatTriangles(kept)
}

/** A piece still held as outlines, measured in SOURCE coordinates (Y still down). */
function outlinePiece(index: number, shapes: THREE.Shape[]): SvgPiece {
  const box = emptyBox()
  // The rotation that corrects Y happens on the extruded solid, so the axes keep the same extent
  // and scaling is unaffected.
  for (const shape of shapes) expandByShape(box, shape)
  const size = box.getSize(new THREE.Vector2())
  return { index, shapes, flatTriangles: null, width: size.x, height: size.y }
}

/** A piece that is already flat triangles: a stroke, or anything a clip path trimmed. */
function flatPiece(index: number, triangles: Float32Array | Float64Array): SvgPiece {
  const piece: SvgPiece = { index, shapes: [], flatTriangles: triangles, width: 0, height: 0 }
  const box = emptyBox()
  expandByPiece(box, piece)
  const size = box.getSize(new THREE.Vector2())
  return { ...piece, width: size.x, height: size.y }
}

/** Grow a box to cover one piece, whichever form it is held in. */
function expandByPiece(box: THREE.Box2, piece: SvgPiece): void {
  for (const shape of piece.shapes) expandByShape(box, shape)
  const flat = piece.flatTriangles
  if (!flat) return
  const point = new THREE.Vector2()
  for (let i = 0; i < flat.length; i += 3) box.expandByPoint(point.set(flat[i]!, flat[i + 1]!))
}

function emptyBox(): THREE.Box2 {
  return new THREE.Box2(new THREE.Vector2(Infinity, Infinity), new THREE.Vector2(-Infinity, -Infinity))
}

function expandByShape(box: THREE.Box2, shape: THREE.Shape): void {
  for (const point of shape.getPoints(CURVE_SEGMENTS)) box.expandByPoint(point)
  for (const hole of shape.holes) {
    for (const point of hole.getPoints(CURVE_SEGMENTS)) box.expandByPoint(point)
  }
}

/**
 * Whether a path's style paints an interior.
 *
 * SVG's default fill is black, so an ABSENT fill counts as filled; only an explicit `none` or a
 * fully transparent one does not.
 */
function isFilled(style: { fill?: unknown; fillOpacity?: unknown } | undefined): boolean {
  const fill = style?.fill
  if (typeof fill === 'string' && (fill === 'none' || fill === 'transparent')) return false
  const opacity = style?.fillOpacity
  if (opacity !== undefined && Number(opacity) === 0) return false
  return true
}

export interface SvgSoupOptions {
  /** Target width in mm. Height follows from the source aspect ratio. */
  widthMm: number
  /** Extrusion depth in mm. */
  thickness: number
}

/**
 * Extruded triangle soup for parsed artwork, centred on the origin in X and Y and extruded
 * symmetrically about z = 0.
 *
 * Centred, not floored, for the same reason `buildTextSoup` is: this is added as a PART, placed by
 * one point relative to its host. The caller stands it on the bed itself when adding it as a
 * standalone object.
 *
 * Returns an empty array when the artwork has no fillable outlines, which the caller must treat as
 * "nothing to add" rather than as an empty part.
 */
export function buildSvgSoup(parsed: ParsedSvg, options: SvgSoupOptions): Float32Array {
  const pieces = buildSvgPieceSoups(parsed, options)
  if (pieces.length === 0) return new Float32Array(0)
  const total = pieces.reduce((sum, piece) => sum + piece.soup.length, 0)
  const soup = new Float32Array(total)
  let at = 0
  for (const piece of pieces) {
    soup.set(piece.soup, at)
    at += piece.soup.length
  }
  return soup
}

/** Wrap a raw triangle soup as geometry, so both piece kinds share the transform code below. */
function planarGeometry(soup: Float32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(soup, 3))
  return geometry
}

/** One extruded piece, with the name its part will carry. */
export interface SvgPieceSoup {
  soup: Float32Array
  /** The piece's number in the file ({@link SvgPiece.index}), so the parts read in the order the artwork was drawn. */
  index: number
  /** Fraction of the whole artwork's area this piece's bounds cover, for spotting a background. */
  coverage: number
}

/**
 * Extrude each piece separately, in ONE shared coordinate frame.
 *
 * The frame is what matters: every piece is scaled by the same factor and centred on the WHOLE
 * artwork's centre, not on its own, so the pieces still line up when they are added as separate
 * parts. Centring each piece on itself would stack every shape of the logo on one spot.
 */
export function buildSvgPieceSoups(parsed: ParsedSvg, options: SvgSoupOptions): SvgPieceSoup[] {
  if (parsed.pieces.length === 0 || parsed.width <= 0) return []
  const scale = options.widthMm / parsed.width
  // The whole artwork's centre, measured once in source units and applied to every piece.
  //
  // FLAT PIECES COUNT. A stroke piece carries no `shapes` -- it arrives already tessellated -- so a
  // fills-only sweep here measured a different artwork from the one `parsed.width` scaled, and the
  // two disagreeing is exactly the offset the user sees. Stroke-only art left this box EMPTY, whose
  // centre is the origin, so it was not centred at all: it kept whatever position the viewBox gave
  // it, tens of millimetres from the drop point.
  const whole = emptyBox()
  for (const piece of parsed.pieces) expandByPiece(whole, piece)
  const centre = whole.getCenter(new THREE.Vector2())
  const wholeArea = Math.max(1e-9, parsed.width * parsed.height)

  const out: SvgPieceSoup[] = []
  parsed.pieces.forEach((piece) => {
    // A stroked piece arrives already tessellated flat, so it is thickened rather than extruded from
    // outlines. Both then go through the SAME frame below, which is what keeps a drawing's fills and
    // its outlines registered with each other.
    const geometry = piece.flatTriangles
      ? planarGeometry(extrudePlanarTriangles(piece.flatTriangles, options.thickness))
      : new THREE.ExtrudeGeometry(piece.shapes, {
        depth: options.thickness,
        bevelEnabled: false,
        curveSegments: CURVE_SEGMENTS
      })
    // Shift into artwork-centred coordinates BEFORE scaling, so one scale factor serves both.
    geometry.translate(-centre.x, -centre.y, 0)
    // Scale in the plane only: the requested width is artwork size, and scaling Z with it would make
    // thickness depend on how large the drawing happens to be.
    geometry.scale(scale, scale, 1)
    // `ExtrudeGeometry` runs 0..thickness; the thickened stroke is already centred on zero.
    if (!piece.flatTriangles) geometry.translate(0, 0, -options.thickness / 2)
    // Turn the artwork the right way up WITHOUT mirroring: a 180-degree turn about X negates Y (the
    // correction SVG needs) and Z (harmless, the extrusion is symmetric about zero) while preserving
    // orientation, so every face still points outward. See the module header.
    geometry.rotateX(Math.PI)

    // Three's ExtrudeGeometry is already non-indexed in some versions. Calling toNonIndexed on
    // it again logs a warning on every SVG edit, including an unchanged re-extrusion.
    const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry
    const positions = nonIndexed.getAttribute('position')
    const soup = new Float32Array(positions.array.length)
    soup.set(positions.array as Float32Array)
    geometry.dispose()
    if (nonIndexed !== geometry) nonIndexed.dispose()
    if (soup.length > 0) {
      out.push({ soup, index: piece.index, coverage: (piece.width * piece.height) / wholeArea })
    }
  })
  return out
}

/** The millimetre height the artwork will occupy at `widthMm`, for the panel's readout. */
export function svgHeightMm(parsed: ParsedSvg, widthMm: number): number {
  if (parsed.width <= 0) return 0
  return (parsed.height / parsed.width) * widthMm
}

/**
 * Where the artwork's origin lands once one piece has been staged as an OBJECT.
 *
 * Staging as `object` re-centres a mesh's XY bounds on the origin and floors it to z = 0; staging as
 * `part` leaves it exactly as given. So when a multi-piece import makes one piece the object's body
 * and the rest its parts, the two live in DIFFERENT frames, and the parts need this shift to land
 * back where they were drawn.
 *
 * Getting it wrong is not subtle in the file and is nearly invisible on screen: the parts sit half
 * the artwork's thickness below the body (their tops flush with its middle), so from above the logo
 * still reads correctly while every mark is actually buried inside the backing plate.
 */
export function svgObjectFrameShift(bodySoup: Float32Array): { x: number; y: number; z: number } {
  if (bodySoup.length === 0) return { x: 0, y: 0, z: 0 }
  let minX = Infinity; let maxX = -Infinity
  let minY = Infinity; let maxY = -Infinity
  let minZ = Infinity
  for (let i = 0; i < bodySoup.length; i += 3) {
    minX = Math.min(minX, bodySoup[i]!); maxX = Math.max(maxX, bodySoup[i]!)
    minY = Math.min(minY, bodySoup[i + 1]!); maxY = Math.max(maxY, bodySoup[i + 1]!)
    minZ = Math.min(minZ, bodySoup[i + 2]!)
  }
  // Exactly the inverse of what `object` normalisation applies to the body.
  return { x: -(minX + maxX) / 2, y: -(minY + maxY) / 2, z: -minZ }
}

/**
 * How much of the artwork's own bounding box a piece must span to read as its backdrop.
 *
 * Deliberately high. A logo's largest MARK routinely covers half the artboard, so a lower bar
 * would drop the artwork and keep the background, which is the failure that matters here: a wrongly
 * kept background is one click to delete, a wrongly dropped mark looks like the tool lost part of
 * the file.
 */
const BACKGROUND_COVERAGE = 0.85

/**
 * The piece acting as the artwork's backdrop, if there is one.
 *
 * Exists because of what a backdrop costs downstream: the largest piece becomes the imported
 * OBJECT's body, and an object's body cannot be deleted -- only the whole object, parts and all. So
 * the one shape a person most wants rid of is the one shape they cannot remove, unless it is
 * identified before the import decides what the body is.
 *
 * Bounding box rather than filled area, on purpose: a backdrop is defined by REACH, and plenty of
 * real ones are a frame or a torn edge that inks well under half of what they span.
 *
 * Returns the piece's number ({@link SvgPiece.index}), or null when nothing spans enough to qualify. A tie cannot happen: only
 * the single largest candidate is returned, so a tiled design keeps everything except its outermost
 * layer, and the rest stay deletable parts.
 */
export function detectSvgBackgroundPiece(parsed: ParsedSvg): number | null {
  if (parsed.pieces.length < 2 || parsed.width <= 0 || parsed.height <= 0) return null
  const whole = parsed.width * parsed.height
  let best: number | null = null
  let bestArea = 0
  parsed.pieces.forEach((piece) => {
    const area = piece.width * piece.height
    if (area / whole < BACKGROUND_COVERAGE || area <= bestArea) return
    best = piece.index
    bestArea = area
  })
  return best
}

/**
 * Whether a path's style paints a stroke worth turning into geometry.
 *
 * A zero or missing width paints nothing; `none` is explicit. Everything else is a real ribbon.
 */
function strokeWidthOf(style: { stroke?: unknown; strokeWidth?: unknown } | undefined): number | null {
  const stroke = style?.stroke
  if (stroke == null || stroke === 'none' || stroke === 'transparent') return null
  const width = Number(style?.strokeWidth ?? 1)
  return Number.isFinite(width) && width > 0 ? width : null
}

/**
 * A stroked path as flat triangles, or null when it paints no stroke.
 *
 * Delegates the ribbon itself to the loader, which already handles joins, caps and the miter limit;
 * re-deriving that here would be a polygon-offset implementation and would disagree with how the
 * same file renders in a browser.
 */
function strokeTrianglesFor(path: { subPaths: THREE.Path[]; userData?: { style?: Record<string, unknown> } }): Float32Array | null {
  const style = path.userData?.style
  const width = strokeWidthOf(style)
  if (width == null) return null
  const strokeStyle = SVGLoader.getStrokeStyle(
    width,
    '#000000',
    typeof style?.strokeLineJoin === 'string' ? style.strokeLineJoin : 'miter',
    typeof style?.strokeLineCap === 'string' ? style.strokeLineCap : 'butt',
    Number(style?.strokeMiterLimit ?? 4)
  )
  const collected: number[] = []
  for (const subPath of path.subPaths) {
    const points = subPath.getPoints(CURVE_SEGMENTS)
    if (points.length < 2) continue
    const geometry = SVGLoader.pointsToStroke(points, strokeStyle)
    if (!geometry) continue
    const position = geometry.getAttribute('position')
    // `pointsToStroke` returns a non-indexed ribbon, so the positions ARE the triangles.
    for (let i = 0; i < position.array.length; i++) collected.push(position.array[i] as number)
    geometry.dispose()
  }
  return collected.length > 0 ? new Float32Array(collected) : null
}

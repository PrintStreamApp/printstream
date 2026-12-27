/**
 * Seating several lines of text on a surface, each on its own contour.
 *
 * BambuStudio slices the host once per line, at that line's own height, so every line follows the
 * curve of the surface where IT is rather than repeating the first line's curve
 * (`EmbossJob.cpp`, "Every text line lies on its own curve"). This module is that rule on top of
 * the single-contour geometry in `textSurfaceProjection.ts`.
 *
 * **A line whose plane misses the object does not sink the whole text.** A large line gap can push
 * a line above or below the mesh, where there is nothing to slice. Studio lets such a line borrow
 * the curve of the nearest line that did cross the object, lifted to the missing line's own height
 * so the two do not land on top of each other; only when NO line crosses does it fall back to the
 * curve through the anchor itself. That order is kept here exactly.
 *
 * Pure geometry, no three.js and no React, so the rule can be tested on a bare triangle soup.
 */
import type { TextHorizontalAlign } from '@printstream/shared/three-mf'
import { alignedArcStart } from './textLayout'
import {
  arcOffsetNearest, loopLength, loopNearest, nearestFrame, reverseLoop, seatGlyphs, sliceSegments, vec,
  type GlyphFrame, type Segment, type Vec3
} from './textSurfaceProjection'

/** One line to seat: how high it sits above the anchor, and the advance of each of its glyphs. */
export interface SurfaceTextLine {
  offset: number
  advances: readonly number[]
}

export interface SurfaceTextLinesOptions {
  /** The host as a world-space triangle soup. */
  hostSoup: Float32Array
  /** The point on the surface the text is anchored at. */
  seat: Vec3
  /** The text's up direction, which is also the normal of every line's cutting plane. */
  up: Vec3
  /** Which way is out of the surface at the anchor, from the face the pointer named. */
  outward: Vec3
  lines: readonly SurfaceTextLine[]
  align: TextHorizontalAlign
}

/**
 * A frame for every glyph of every line, with normals pointing out of the surface.
 *
 * Returns null when the text cannot be seated as a whole: no contour at all, or a contour too short
 * for a line. The caller then lays the text flat, because text that is visibly not wrapped beats
 * text tangled over itself. A line with no glyphs yields an empty list and takes no part in the
 * borrowing.
 */
export function seatTextLines(options: SurfaceTextLinesOptions): Array<Array<GlyphFrame | null>> | null {
  const up = vec.normalize(options.up)
  const anchorAt = (offset: number): Vec3 => vec.add(options.seat, vec.scale(up, offset))
  const cutAt = (offset: number): Segment[] =>
    loopNearest(sliceSegments(options.hostSoup, anchorAt(offset), up), anchorAt(offset))

  // Cut every line first, so a line that misses can see which of the others hit.
  const cuts = options.lines.map((line) => (line.advances.length > 0 ? cutAt(line.offset) : null))
  // The last resort, cut on demand: text that keeps a line on the object never needs it.
  let anchorCut: Segment[] | null = null
  const anchorContour = (): Segment[] => {
    anchorCut ??= cutAt(0)
    return anchorCut
  }

  const seated: Array<Array<GlyphFrame | null>> = []
  for (const [index, line] of options.lines.entries()) {
    if (line.advances.length === 0) {
      seated.push([])
      continue
    }
    const contour = contourForLine(cuts, options.lines, index, up, anchorContour)
    const frames = contour
      ? seatLine(contour, line, anchorAt(line.offset), up, options.outward, options.align)
      : null
    if (!frames) return null
    seated.push(frames)
  }
  return seated.some((frames) => frames.some(Boolean)) ? seated : null
}

/**
 * The contour line `index` is seated on: its own cut, else the nearest hit line's, else the anchor's.
 *
 * "Nearest" counts lines, not millimetres, and the line above wins a tie, as in Studio. A borrowed
 * contour is lifted from the height it was cut at to the line's own, and keeps the normals it was
 * cut with: the lifted curve hangs in space past the surface's edge, and the face nearest to it
 * there is a wall the line runs past, whose normal would turn the letters sideways.
 */
function contourForLine(
  cuts: ReadonlyArray<Segment[] | null>,
  lines: readonly SurfaceTextLine[],
  index: number,
  up: Vec3,
  anchorContour: () => Segment[]
): Segment[] | null {
  const own = cuts[index]
  if (own && own.length > 0) return own

  let nearest = -1
  for (const [other, cut] of cuts.entries()) {
    if (!cut || cut.length === 0) continue
    if (nearest < 0 || Math.abs(other - index) < Math.abs(nearest - index)) nearest = other
  }
  const lineOffset = lines[index]!.offset
  if (nearest >= 0) return liftContour(cuts[nearest]!, up, lineOffset - lines[nearest]!.offset)

  const anchor = anchorContour()
  return anchor.length > 0 ? liftContour(anchor, up, lineOffset) : null
}

/** A contour moved along the text's up direction, keeping the surface normals it was cut with. */
function liftContour(contour: readonly Segment[], up: Vec3, distance: number): Segment[] {
  const lift = vec.scale(up, distance)
  return contour.map((segment) => ({
    a: vec.add(segment.a, lift),
    b: vec.add(segment.b, lift),
    normal: segment.normal
  }))
}

/**
 * Seat one line on its contour, reading left to right and aligned against its anchor.
 *
 * Returns null when the contour is shorter than the line: a closed one would wrap the text over
 * itself, and a knot of overlapping letters is what would reach the user.
 */
function seatLine(
  contour: Segment[],
  line: SurfaceTextLine,
  anchor: Vec3,
  up: Vec3,
  outward: Vec3,
  align: TextHorizontalAlign
): Array<GlyphFrame | null> | null {
  // Which way the chainer walked is an accident of its seed triangle, and that direction becomes
  // the reading direction: walked the wrong way the glyph basis inverts, so the letters come out
  // mirrored AND back to front. `outward` is the reference for which side is out because it comes
  // from the raycast's own face normal rather than a winding-dependent cross product.
  const reference = nearestFrame(contour, anchor)
  const facing = reference && vec.dot(reference.normal, outward) < 0 ? -1 : 1
  let reading = contour
  if (reference) {
    // Upright text reads along up x out. Degenerate on a floor or ceiling, where "upright" means
    // nothing and the contour's own direction is as good an answer as any.
    const desired = vec.cross(up, vec.scale(reference.normal, facing))
    if (vec.dot(desired, desired) > 0.01 && vec.dot(reference.tangent, vec.normalize(desired)) < 0) {
      reading = reverseLoop(contour)
    }
  }

  const length = line.advances.reduce((sum, advance) => sum + advance, 0)
  const span = loopLength(reading)
  if (span < length) return null

  // Measured from the point nearest the anchor, NOT from the contour's start, which is wherever
  // the chainer seeded and would put the text on the far side of the model from the pointer.
  let start = arcOffsetNearest(reading, anchor) + alignedArcStart(length, align)
  // Keep the WHOLE line on an open contour by sliding it, rather than letting the ends fall off.
  // A closed contour is exempt: a bore wraps, so there is no end to slide from, and clamping would
  // drag the text off the point the user placed it at.
  const first = reading[0]
  const last = reading[reading.length - 1]
  const closed = first != null && last != null && vec.length(vec.sub(last.b, first.a)) < 1e-3
  if (!closed && span > length) start = Math.min(Math.max(start, 0), span - length)

  return seatGlyphs(reading, line.advances, start).map((frame) =>
    frame ? { ...frame, normal: vec.scale(frame.normal, facing) } : null)
}

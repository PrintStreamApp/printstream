/**
 * Where every glyph of a text sits before it becomes geometry: lines, alignment and letter rotation.
 *
 * Pure layout over font outlines, shared by the flat and the surface paths so the two cannot space
 * the same text differently. It follows BambuStudio's rules (`Emboss.cpp` `letter2shapes`,
 * `rotate_glyph`, `get_line_height`; `EmbossJob.cpp` `calc_line_align_shifts`):
 *
 * - **Each line is laid out on its own**, starting at x = 0, and only then moved by the alignment.
 *   Left puts the line's left edge on the text anchor, right its right edge, centre its middle, so
 *   the anchor is the point the lines are aligned AGAINST, not the middle of the block.
 * - **Lines are one line height apart**: the font's ascent minus its descent plus its own line gap,
 *   plus the user's line gap. Line offsets are measured from the anchor, and the vertical alignment
 *   only decides which line sits on it.
 * - **A rotated letter turns about its own centre and never overlaps its neighbour**: it keeps its
 *   left edge, and the advance grows (or shrinks) by the change in its width.
 *
 * Outlines stay in opentype's own coordinates here: millimetres, Y pointing DOWN, origin on the
 * baseline at the glyph's pen position. Everything else is millimetres with Y pointing up.
 */
import type { Font, Path as OpentypePath, PathCommand } from 'opentype.js'
import type { TextHorizontalAlign, TextVerticalAlign } from '@printstream/shared/three-mf'

/** Points sampled along each curve when measuring an outline. Ample for an edge position. */
const BOUNDS_CURVE_SAMPLES = 12
/** BambuStudio's tab: four spaces wide, with no outline of its own. */
const TAB_SPACES = 4

export interface TextLayoutOptions {
  text: string
  /** Em size in mm, the size a user types. */
  fontSize: number
  /** Extra space between characters in mm; negative tightens. Studio's `text_gap`. */
  textGap: number
  /** Extra space between lines in mm; negative tightens. Absent means none. */
  lineGap?: number
  /** Degrees each letter is turned about its own centre, counter-clockwise. Absent means upright. */
  charRotation?: number
  /** Which edge of every line sits on the anchor. Absent means the middle. */
  horizontalAlign?: TextHorizontalAlign
  /** Which line sits on the anchor. Absent means the block is centred on it. */
  verticalAlign?: TextVerticalAlign
}

/** One character's place in its line. A space or tab has an advance and no outline. */
export interface LaidOutGlyph {
  /** The outline at the glyph's own origin, already turned by the letter rotation. */
  path: OpentypePath | null
  /** Left and right edge of the outline, measured from the glyph's origin. Null with no outline. */
  ink: { minX: number; maxX: number } | null
  /** Pen position of the glyph's origin, measured from the start of its line. */
  x: number
  /** Distance to the next glyph: kerning, the font's advance, rotation widening and the text gap. */
  advance: number
}

export interface LaidOutLine {
  glyphs: LaidOutGlyph[]
  /** Sum of the advances: the length of contour the line occupies in a surface mode. */
  length: number
  /** How far the flat line moves along X so its aligned edge sits on the anchor. */
  shiftX: number
  /** Height of this line above the anchor (negative below), before the font's own baseline offset. */
  offsetY: number
}

export interface TextLayout {
  lines: LaidOutLine[]
  /** Distance between two baselines, mm. */
  lineHeight: number
  /** The font's ascent at this size, mm: how far a top-aligned baseline hangs below the anchor. */
  ascent: number
}

/** The font's vertical metrics at a size, in mm. `descent` is negative, as fonts store it. */
export function fontVerticalMetrics(font: Font, fontSize: number): {
  ascent: number
  descent: number
  /** Baseline to baseline with no user line gap. */
  lineHeight: number
} {
  const scale = fontSize / font.unitsPerEm
  // `hhea` is what BambuStudio reads (`stbtt_GetFontVMetrics`); the font's own fields are the same
  // numbers for every font opentype.js parses, and the fallback only covers a missing table.
  const hhea = font.tables?.hhea
  const ascent = hhea?.ascender ?? font.ascender
  const descent = hhea?.descender ?? font.descender
  const gap = hhea?.lineGap ?? 0
  return { ascent: ascent * scale, descent: descent * scale, lineHeight: (ascent - descent + gap) * scale }
}

/**
 * The line gap a user may enter for this font and size, in mm.
 *
 * BambuStudio's range (`get_style_line_gap_range`): the lower bound keeps the line height positive,
 * since a larger negative gap would stack the lines in reverse order.
 */
export function lineGapLimits(font: Font, fontSize: number): { min: number; max: number } {
  const { lineHeight } = fontVerticalMetrics(font, fontSize)
  return { min: -0.9 * lineHeight, max: Math.max(10, 2 * lineHeight) }
}

/**
 * A line gap in mm as the whole font units `<text_info line_gap>` stores.
 *
 * Studio's `line_gap_mm_to_font_points`. The two directions round-trip exactly for an unchanged
 * font and size, because the mm value came from an integer and rounds back to it.
 */
export function lineGapMmToFontUnits(lineGapMm: number, fontSize: number, unitsPerEm: number): number {
  if (fontSize <= 0) return 0
  return Math.round((lineGapMm * unitsPerEm) / fontSize)
}

/** A stored line gap, in font units, as the mm the panel edits. Studio's `line_gap_font_points_to_mm`. */
export function lineGapFontUnitsToMm(lineGapUnits: number, fontSize: number, unitsPerEm: number): number {
  if (unitsPerEm <= 0) return 0
  return (lineGapUnits * fontSize) / unitsPerEm
}

/** The text as lines. A carriage return is dropped, as Studio drops it, so CRLF text is not doubled. */
export function textLines(text: string): string[] {
  return text.replace(/\r/g, '').split('\n')
}

/** Lay `options.text` out as aligned lines of glyphs. An empty text has no lines at all. */
export function layoutText(font: Font, options: TextLayoutOptions): TextLayout {
  const metrics = fontVerticalMetrics(font, options.fontSize)
  const lineHeight = metrics.lineHeight + (options.lineGap ?? 0)
  if (!options.text) return { lines: [], lineHeight, ascent: metrics.ascent }

  const rows = textLines(options.text)
  const firstOffset = firstLineOffset(rows.length, lineHeight, options.verticalAlign ?? 'middle')
  const lines = rows.map((row, index) => {
    const { glyphs, length } = layoutLine(font, row, options, metrics)
    return {
      glyphs,
      length,
      shiftX: alignmentShift(glyphs, length, options.horizontalAlign ?? 'center'),
      offsetY: firstOffset - index * lineHeight
    }
  })
  return { lines, lineHeight, ascent: metrics.ascent }
}

/**
 * Height of the first line above the anchor. Studio's `first_line_offset_y`: the middle alignment
 * spreads the lines evenly about the anchor, top hangs them below it, bottom stacks them above it.
 */
function firstLineOffset(lineCount: number, lineHeight: number, align: TextVerticalAlign): number {
  if (align === 'top') return 0
  if (align === 'bottom') return lineHeight * (lineCount - 1)
  return (lineHeight * (lineCount - 1)) / 2
}

/** Characters that draw nothing by themselves, such as a joiner or an emoji's style mark. */
const INVISIBLE_CHARACTER = /^[\p{Cf}\p{Variation_Selector}]$/u

/**
 * The font's glyph for a character, or null when the font does not have it.
 *
 * A font answers with its glyph 0 for a character it lacks, which is drawn as a hollow box. Any kind
 * of space falls back to the plain one, which is all a person can see of it.
 */
function glyphFor(font: Font, character: string): ReturnType<Font['charToGlyph']> | null {
  const glyph = font.charToGlyph(character)
  if (glyph && glyph.index !== 0) return glyph
  if (!/^\s$/u.test(character) || character === ' ') return null
  return glyphFor(font, ' ')
}

/** The characters of `text` this font cannot draw, each once and in reading order. */
export function missingCharacters(font: Font, text: string): string[] {
  const visible = [...textLines(text).join('')].filter((character) =>
    !/^\s$/u.test(character) && !INVISIBLE_CHARACTER.test(character))
  return [...new Set(visible)].filter((character) => glyphFor(font, character) === null)
}

/** One line's glyphs along +X from zero, kerned, spaced and letter-rotated. */
function layoutLine(
  font: Font,
  row: string,
  options: TextLayoutOptions,
  metrics: { ascent: number; descent: number }
): { glyphs: LaidOutGlyph[]; length: number } {
  const scale = options.fontSize / font.unitsPerEm
  const glyphs: LaidOutGlyph[] = []
  let pen = 0
  let previous: number | null = null

  for (const character of [...row]) {
    if (character === '\t') {
      const space = font.charToGlyph(' ')
      const advance = TAB_SPACES * (space?.advanceWidth ?? 0) * scale
      glyphs.push({ path: null, ink: null, x: pen, advance })
      pen += advance
      previous = null
      continue
    }
    // A character the font lacks is left out and named in the panel, never printed as a box.
    const glyph = glyphFor(font, character)
    if (!glyph) continue

    // Applies only where the font carries a legacy `kern` table, which opentype.js reads and GPOS
    // it does not. The bundled subsets have neither, so this is a no-op for them and a benefit for
    // a user-loaded font that happens to have one.
    const kerning = previous != null ? (font.getKerningValue(previous, glyph.index) || 0) * scale : 0
    const outline = rotatedGlyphOutline(
      glyph.getPath(0, 0, options.fontSize),
      options.charRotation ?? 0,
      // Font paths are Y-down, so the middle of ascent to descent sits at a negative y.
      -(metrics.ascent + metrics.descent) / 2
    )
    const advance = kerning + (glyph.advanceWidth ?? 0) * scale + outline.widening + options.textGap
    glyphs.push({ path: outline.path, ink: outline.ink, x: pen + kerning, advance })
    pen += advance
    previous = glyph.index
  }
  return { glyphs, length: pen }
}

/**
 * How far a flat line moves so the edge its alignment names lands on x = 0.
 *
 * Measured on the INK, not the pen: a line's first glyph starts a side bearing in from the pen and
 * its last one is followed by the text gap, and aligning on those would leave the letters visibly
 * off the edge they are meant to share. A line with no ink (spaces only) falls back to its pen run.
 */
function alignmentShift(glyphs: readonly LaidOutGlyph[], length: number, align: TextHorizontalAlign): number {
  let left = Infinity
  let right = -Infinity
  for (const glyph of glyphs) {
    if (!glyph.ink) continue
    left = Math.min(left, glyph.x + glyph.ink.minX)
    right = Math.max(right, glyph.x + glyph.ink.maxX)
  }
  if (!Number.isFinite(left)) {
    left = 0
    right = length
  }
  if (align === 'left') return -left
  if (align === 'right') return -right
  return -(left + right) / 2
}

/**
 * Where a line of `length` starts along its contour, relative to the point nearest the anchor.
 *
 * The surface counterpart of the flat alignment shift: Studio slides each line along its own curve
 * by the same rule, so left-aligned lines all START at the anchor and right-aligned ones all END
 * there.
 */
export function alignedArcStart(length: number, align: TextHorizontalAlign): number {
  if (align === 'left') return 0
  if (align === 'right') return -length
  return -length / 2
}

/**
 * Turn one glyph about its own centre. Studio's `rotate_glyph`.
 *
 * The pivot is the middle of the outline's width and the middle of the font's ascent to descent,
 * NOT the outline's own height: pivoting on each letter's own height would lift short letters and
 * drop tall ones, and a rotated run would no longer read as one line. The turned outline is moved
 * back so its left edge is where it was, and `widening` is how much wider it became, which the
 * caller adds to the advance so the next letter keeps its distance.
 *
 * `pivotY` is in the path's own Y-down coordinates. A glyph with no outline is returned untouched,
 * which is what keeps a space the width it was.
 */
function rotatedGlyphOutline(path: OpentypePath, degrees: number, pivotY: number): {
  path: OpentypePath | null
  ink: { minX: number; maxX: number } | null
  widening: number
} {
  const bounds = pathBounds(path)
  if (!bounds) return { path: null, ink: null, widening: 0 }
  if (!degrees) return { path, ink: bounds, widening: 0 }

  // Counter-clockwise as the reader sees it. The path is Y-down, which flips the sense of a
  // rotation, so the sine terms carry the opposite sign from the textbook form.
  const angle = (degrees * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const pivotX = (bounds.minX + bounds.maxX) / 2
  const turn = (x: number, y: number): { x: number; y: number } => ({
    x: pivotX + (x - pivotX) * cos + (y - pivotY) * sin,
    y: pivotY - (x - pivotX) * sin + (y - pivotY) * cos
  })
  const turned = mapPathPoints(path, turn)
  const turnedBounds = pathBounds(turned)
  if (!turnedBounds) return { path, ink: bounds, widening: 0 }

  const keepLeft = bounds.minX - turnedBounds.minX
  const seated = mapPathPoints(turned, (x, y) => ({ x: x + keepLeft, y }))
  const width = bounds.maxX - bounds.minX
  const turnedWidth = turnedBounds.maxX - turnedBounds.minX
  return {
    path: seated,
    ink: { minX: bounds.minX, maxX: bounds.minX + turnedWidth },
    widening: turnedWidth - width
  }
}

/** A copy of `path` with every on-curve and control point passed through `map`. */
function mapPathPoints(
  path: OpentypePath,
  map: (x: number, y: number) => { x: number; y: number }
): OpentypePath {
  const commands = path.commands.map((command): PathCommand => {
    if (command.type === 'Z') return { type: 'Z' }
    const next: PathCommand = { type: command.type }
    const end = map(command.x ?? 0, command.y ?? 0)
    next.x = end.x
    next.y = end.y
    if (command.type === 'Q' || command.type === 'C') {
      const first = map(command.x1 ?? 0, command.y1 ?? 0)
      next.x1 = first.x
      next.y1 = first.y
    }
    if (command.type === 'C') {
      const second = map(command.x2 ?? 0, command.y2 ?? 0)
      next.x2 = second.x
      next.y2 = second.y
    }
    return next
  })
  return { commands }
}

/** Horizontal extent of an outline, sampling its curves. Null when it draws nothing. */
function pathBounds(path: OpentypePath): { minX: number; maxX: number } | null {
  let minX = Infinity
  let maxX = -Infinity
  const see = (x: number): void => {
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
  }
  let fromX = 0
  for (const command of path.commands) {
    if (command.type === 'Z') continue
    const x = command.x ?? 0
    if (command.type === 'Q') {
      sampleCurve((t) => quadraticAt(fromX, command.x1 ?? 0, x, t), see)
    } else if (command.type === 'C') {
      sampleCurve((t) => cubicAt(fromX, command.x1 ?? 0, command.x2 ?? 0, x, t), see)
    } else {
      see(x)
    }
    fromX = x
  }
  return Number.isFinite(minX) ? { minX, maxX } : null
}

function sampleCurve(at: (t: number) => number, see: (x: number) => void): void {
  for (let step = 1; step <= BOUNDS_CURVE_SAMPLES; step += 1) see(at(step / BOUNDS_CURVE_SAMPLES))
}

function quadraticAt(p0: number, p1: number, p2: number, t: number): number {
  const u = 1 - t
  return u * u * p0 + 2 * u * t * p1 + t * t * p2
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
}

/**
 * An SVG as coloured regions: one printable part per colour, each showing only what the drawing
 * shows.
 *
 * The rules are BambuStudio's "Import SVG as color regions" (`create_color_regions` in
 * `NSVGUtils.cpp`, `load_svg_color_regions` in `GUI_ObjectList.cpp`):
 *
 * - A path counts for the AREA IT ENCLOSES, filled in the file or not, so outline art works.
 * - Its colour is its stroke colour when the stroke is a plain colour, otherwise its fill colour.
 *   A gradient or pattern is not a colour, and a path with neither is left out.
 * - Later paths are painted over earlier ones, so each keeps only what nothing after it covers.
 *   Without that an overlap would be claimed twice and two solids would occupy one place.
 * - Regions that end up on the same material become one part.
 *
 * Different from Studio on purpose: the size comes from the panel's width and thickness rather than
 * a fixed 10 mm, and the closest material is judged as people see colour (the same matcher coloured
 * model imports use) rather than by distance in RGB.
 */
import type { QuantizedSourceColors } from '@printstream/shared/three-mf'
import * as THREE from 'three'
import { isClosedSoup } from './meshBooleanCore'
import { extrudePlanarTriangles } from './planarExtrude'
import {
  boundsOverlap,
  piecesArea,
  piecesBounds,
  piecesToFlatTriangles,
  planarClipBudget,
  subtractPieces,
  type ConvexPiece
} from './planarTriangleClip'
import { closestSourceColorMaterials, type SourceColorMaterial } from './sourceColorImport'

/** One path's enclosed area and the colour it was drawn in, in source units and paint order. */
export interface SvgColorLoop {
  /** `#rrggbb`. */
  color: string
  /** The enclosed area, already trimmed by any clip path. Pieces do not overlap each other. */
  pieces: ConvexPiece[]
}

/** The visible part of one loop, in millimetres, Y up, centred on the artwork. */
export interface SvgColorRegion {
  color: string
  pieces: ConvexPiece[]
  /** mm^2, for choosing which part becomes the imported object's body. */
  area: number
}

/**
 * A paint value as `#rrggbb`, or null when it is not one plain colour.
 *
 * Checked before handing it to three, which logs a warning for anything it cannot read and would
 * do so for every gradient in a drawing.
 */
export function plainSvgColor(paint: unknown): string | null {
  if (typeof paint !== 'string') return null
  const value = paint.trim().toLowerCase()
  if (value === '' || value === 'none' || value === 'transparent' || value.startsWith('url(')) return null
  const readable = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(value)
    || /^(rgb|hsl)a?\(/.test(value)
    || Object.prototype.hasOwnProperty.call(THREE.Color.NAMES, value)
  if (!readable) return null
  return `#${new THREE.Color().setStyle(value).getHexString()}`
}

/** The colour a path was drawn in: its stroke when that is a plain colour, otherwise its fill. */
export function svgPathColor(style: { fill?: unknown; stroke?: unknown } | undefined): string | null {
  return plainSvgColor(style?.stroke) ?? plainSvgColor(style?.fill)
}

/** Width and height the loops span together, in source units, for the panel's height readout. */
export function svgColorLoopSize(loops: readonly SvgColorLoop[]): { width: number; height: number } {
  const box = piecesBounds(loops.flatMap((loop) => loop.pieces))
  return box ? { width: box.maxX - box.minX, height: box.maxY - box.minY } : { width: 0, height: 0 }
}

/**
 * Move loops into the model's frame: scaled to the asked width, centred, and Y turned up.
 *
 * Turning Y over reverses every piece's winding, so the corners are re-ordered to stay
 * counter-clockwise. Doing this BEFORE the overlaps are resolved puts every tolerance downstream in
 * millimetres, whatever units the file happened to use.
 */
function loopsInModelFrame(loops: readonly SvgColorLoop[], widthMm: number): SvgColorLoop[] {
  const box = piecesBounds(loops.flatMap((loop) => loop.pieces))
  if (!box || box.maxX <= box.minX) return []
  const scale = widthMm / (box.maxX - box.minX)
  const centreX = (box.minX + box.maxX) / 2
  const centreY = (box.minY + box.maxY) / 2
  return loops.map((loop) => ({
    color: loop.color,
    pieces: loop.pieces.map((piece) => {
      const turned: ConvexPiece = []
      for (let i = piece.length - 2; i >= 0; i -= 2) {
        turned.push((piece[i]! - centreX) * scale, -(piece[i + 1]! - centreY) * scale)
      }
      return turned
    })
  }))
}

/**
 * The regions the drawing actually shows, at `widthMm` wide.
 *
 * Worked back to front in paint order: each loop loses whatever any later loop covers, whatever
 * that loop's colour. Loops left with nothing are dropped. Returns an empty list when the file has
 * no closed, coloured outline, which the caller reports.
 */
export function resolveSvgColorRegions(loops: readonly SvgColorLoop[], widthMm: number): SvgColorRegion[] {
  const framed = loopsInModelFrame(loops, widthMm)
  const budget = planarClipBudget()
  const regions: SvgColorRegion[] = []
  const boxes = framed.map((loop) => piecesBounds(loop.pieces))
  framed.forEach((loop, index) => {
    let visible = loop.pieces
    const box = boxes[index]
    for (let later = index + 1; later < framed.length && visible.length > 0; later++) {
      const laterBox = boxes[later]
      // Most shapes in a drawing are nowhere near each other; only look closely at ones that are.
      if (!box || !laterBox || !boundsOverlap(box, laterBox)) continue
      visible = subtractPieces(visible, framed[later]!.pieces, budget)
    }
    const area = piecesArea(visible)
    if (visible.length > 0 && area > 0) regions.push({ color: loop.color, pieces: visible, area })
  })
  return regions
}

/** The distinct colours of a set of regions, in the order they first appear. */
export function svgRegionColors(regions: readonly SvgColorRegion[]): string[] {
  return [...new Set(regions.map((region) => region.color))]
}

/** One printable part: every region that prints in one material. */
export interface SvgColorPart {
  filamentId: number
  soup: Float32Array
  /** mm^2 of artwork this part covers. */
  area: number
}

/**
 * Extrude the regions into one part per material.
 *
 * `filamentOf` gives the material for a colour. Regions sharing a material are extruded together,
 * so two of them meeting along an edge become one solid with no wall between them.
 *
 * Every part is checked to be a closed solid, because one with a crack in it would slice wrongly
 * with no sign of why. One that is not is left out and counted in `leftOut`, which the user is told.
 */
export function buildSvgColorParts(
  regions: readonly SvgColorRegion[],
  filamentOf: (color: string) => number,
  thickness: number
): { parts: SvgColorPart[]; leftOut: number } {
  const byFilament = new Map<number, SvgColorRegion[]>()
  for (const region of regions) {
    const filamentId = filamentOf(region.color)
    const group = byFilament.get(filamentId)
    if (group) group.push(region)
    else byFilament.set(filamentId, [region])
  }

  const parts: SvgColorPart[] = []
  let leftOut = 0
  for (const [filamentId, group] of byFilament) {
    const soup = extrudePlanarTriangles(piecesToFlatTriangles(group.flatMap((region) => region.pieces)), thickness)
    if (soup.length === 0) continue
    if (isClosedSoup(soup)) parts.push({ filamentId, soup, area: group.reduce((sum, region) => sum + region.area, 0) })
    else leftOut += 1
  }
  return { parts, leftOut }
}

/**
 * The project material closest to each colour, by colour.
 *
 * Reuses the matcher coloured model imports use, so the same red lands on the same material
 * whichever way it arrives. It takes a palette, so the colours are handed over as one.
 */
export function closestMaterialByColor(
  colors: readonly string[],
  materials: readonly SourceColorMaterial[]
): Map<string, number> {
  const palette: QuantizedSourceColors = {
    clusters: colors.map((color) => ({
      color: [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255) as [number, number, number],
      count: 1
    })),
    labels: []
  }
  const ids = closestSourceColorMaterials(palette, materials)
  return new Map(colors.map((color, index) => [color, ids[index]!]))
}

/**
 * How large an SVG file says its artwork is, as BambuStudio reads it.
 *
 * Studio parses with NanoSVG at 96 units to the inch (`NSVGUtils.hpp`): a bare number is 25.4/96 mm,
 * and a page that states its size in real units scales the whole drawing to it. The parsed artwork
 * here stays in the file's own units, so this gives the factor between the two.
 */

/** Millimetres per SVG user unit when the file states nothing else. */
const MILLIMETRES_PER_PIXEL = 25.4 / 96

/** Pixels per length unit, at 96 to the inch. */
const PIXELS_PER_UNIT: Record<string, number> = {
  '': 1, px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96
}

/** A length attribute in pixels, or 0 when it is absent or relative (a percentage or an em). */
function lengthInPixels(value: string | null): number {
  const match = /^\s*([+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(value ?? '')
  const perUnit = match && PIXELS_PER_UNIT[match[2]!.toLowerCase()]
  return perUnit ? Number(match[1]) * perUnit : 0
}

/**
 * Millimetres on the plate for one user unit of this file, when it is imported at its own size.
 *
 * A page size and a view box together scale the drawing; either alone leaves it at 96 to the inch. A
 * page that states only one side scales by that side.
 */
export function svgMillimetresPerUnit(markup: string): number {
  const root = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement
  const width = lengthInPixels(root.getAttribute('width'))
  const height = lengthInPixels(root.getAttribute('height'))
  const view = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const viewWidth = view.length === 4 && view[2]! > 0 ? view[2]! : 0
  const viewHeight = view.length === 4 && view[3]! > 0 ? view[3]! : 0
  const acrossScale = width > 0 && viewWidth > 0 ? width / viewWidth : null
  const downScale = height > 0 && viewHeight > 0 ? height / viewHeight : null

  const isFilled = /slice/.test(root.getAttribute('preserveAspectRatio') ?? '')
  const scale = acrossScale !== null && downScale !== null
    ? (isFilled ? Math.max : Math.min)(acrossScale, downScale)
    : acrossScale ?? downScale ?? 1
  return scale * MILLIMETRES_PER_PIXEL
}

/**
 * SVG clip paths: artwork under a `clip-path` is trimmed to it, and the clip's own shapes are never
 * drawn.
 *
 * three's `SVGLoader` knows nothing about clipping. A `<clipPath>` inside `<defs>` is skipped along
 * with the rest of `<defs>`, so nothing is trimmed, and one outside `<defs>` is walked like a group,
 * so its shapes arrive as artwork. BambuStudio fixes the same gap in its own parser by rewriting the
 * markup first (`prepare_svg` in `NSVGUtils.cpp`), and this does the same in two steps:
 *
 * 1. {@link prepareSvgClipMarkup} copies each clip path next to the element that uses it, marked
 *    with a number, and marks that element with the same number. Placed there, the loader reads the
 *    clip's shapes in the coordinate system of the element they trim, transforms included.
 *    (Studio moves them to the document root instead, which misplaces a clip on a transformed group.)
 * 2. {@link readSvgClips} sorts the loader's paths into clip shapes and artwork, and trims artwork
 *    by the clips marked on it and on its ancestors.
 *
 * Every `<use>` is first replaced by what it draws, so that a clip on it, inside it, or inside what it
 * points at trims each drawn copy on its own. Not handled, and left untrimmed rather than guessed at:
 * `clipPathUnits="objectBoundingBox"`, and a clip with nothing in it. Those are reported.
 */
import * as THREE from 'three'
import { SVGLoader } from 'three-stdlib'
import {
  disjointPieces,
  intersectPieces,
  PlanarClipBudgetError,
  trianglePiece,
  type ConvexPiece,
  type PlanarClipBudget
} from './planarTriangleClip'

/** On an element: the number of the clip copy that trims it. On a copy: its own number. */
const CLIP_USE_ATTRIBUTE = 'data-printstream-clip'

/** On an element whose clip cannot be applied, so the import can say something was left whole. */
const CLIP_SKIPPED_ATTRIBUTE = 'data-printstream-clip-skipped'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/** Elements that hold other elements, so a clip copy can live inside them. */
const CONTAINER_ELEMENTS = new Set(['g', 'svg', 'a'])

/** The id a `clip-path` value names, or null when it names none. */
function clipIdIn(declarations: string | null | undefined): string | null {
  if (!declarations) return null
  const match = /(?:^|[;{\s])clip-path\s*:\s*url\(\s*["']?#([^"')\s]+)/.exec(declarations)
  return match ? match[1]! : null
}

/** The id a bare `clip-path="url(#id)"` attribute names. */
function clipIdOfAttribute(value: string | null): string | null {
  if (!value) return null
  const match = /url\(\s*["']?#([^"')\s]+)/.exec(value)
  return match ? match[1]! : null
}

/** How specific a selector is, as far as deciding between two clips needs: an id, a class, or neither. */
function specificity(selector: string): number {
  return selector.includes('#') ? 2 : /[.[]/.test(selector) ? 1 : 0
}

/** The clip each element is given by the document's `<style>` blocks. More specific and later rules win. */
function styleSheetClips(doc: Document): Map<Element, string> {
  const rules: Array<{ selector: string; id: string }> = []
  for (const style of Array.from(doc.getElementsByTagName('style'))) {
    for (const [, selectors, declarations] of (style.textContent ?? '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const id = clipIdIn(declarations)
      if (id) for (const selector of selectors!.split(',')) rules.push({ selector: selector.trim(), id })
    }
  }
  // A stable sort, so that of two equally specific rules the later one is applied last.
  rules.sort((a, b) => specificity(a.selector) - specificity(b.selector))

  const clips = new Map<Element, string>()
  for (const { selector, id } of rules) {
    try {
      for (const element of Array.from(doc.querySelectorAll(selector))) clips.set(element, id)
    } catch {
      // Not a selector this can read (an at-rule, say), so it styles nothing here either.
    }
  }
  return clips
}

/** The clip an element names: its own attribute first, then its inline style, then the style sheet. */
function clipReference(element: Element, styled: ReadonlyMap<Element, string>): string | null {
  return clipIdOfAttribute(element.getAttribute('clip-path'))
    ?? clipIdIn(element.getAttribute('style'))
    ?? styled.get(element)
    ?? null
}

function isInside(element: Element, localName: string): boolean {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.localName === localName) return true
  }
  return false
}

/**
 * Rewrite markup so the loader reads each clip path where it is used.
 *
 * Markup without a clip path is returned untouched, byte for byte: nothing about an ordinary file
 * may depend on this having run, and the stored copy of the artwork is always the original.
 */
export function prepareSvgClipMarkup(markup: string): string {
  if (!markup.includes('clipPath')) return markup
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml')
  if (doc.getElementsByTagName('parsererror').length > 0) return markup

  // Before anything is looked up or copied, so every drawn copy is an element of its own.
  inlineUses(doc)

  const clipById = new Map<string, Element>()
  for (const clip of Array.from(doc.getElementsByTagName('clipPath'))) {
    const id = clip.getAttribute('id')
    if (id && !clipById.has(id)) clipById.set(id, clip)
  }
  if (clipById.size === 0) return markup

  const styled = styleSheetClips(doc)
  // Snapshot first: the copies inserted below must not be visited as users themselves.
  const elements = Array.from(doc.getElementsByTagName('*'))
  let uses = 0
  for (const element of elements) {
    if (element.localName === 'clipPath' || isInside(element, 'clipPath')) continue
    const reference = clipReference(element, styled)
    const clip = reference ? clipById.get(reference) : undefined
    if (!clip) continue
    if (clip.getAttribute('clipPathUnits') === 'objectBoundingBox') {
      element.setAttribute(CLIP_SKIPPED_ATTRIBUTE, '1')
      continue
    }
    placeClipCopy(doc, element, clip, uses)
    uses += 1
  }
  return new XMLSerializer().serializeToString(doc)
}

/** How deep a `<use>` may point at another `<use>` before the chain is abandoned as a loop. */
const MAX_USE_DEPTH = 8

/** How many `<use>` elements are replaced. References nested in references can multiply without end. */
const MAX_INLINED_USES = 10_000

/**
 * Replace every `<use>` with a copy of what it points at, in its place and with its transform.
 *
 * The loader follows the reference, but reports each drawn shape as the ONE element in `<defs>`, so a
 * clip could not be told which copy it trims, nor be found at all when it sits on the `<use>`.
 * Illustrator also writes a clip path itself as a `<use>` of a shape kept in `<defs>`: the clip would
 * trim nothing and its shape would be drawn. The order of what is drawn does not change.
 */
function inlineUses(doc: Document): void {
  let left = MAX_INLINED_USES
  for (let depth = 0; depth < MAX_USE_DEPTH; depth += 1) {
    const uses = Array.from(doc.getElementsByTagName('use')).slice(0, left)
    if (uses.length === 0) return
    left -= uses.length

    const byId = new Map<string, Element>()
    for (const element of Array.from(doc.getElementsByTagName('*'))) {
      const id = element.getAttribute('id')
      if (id && !byId.has(id)) byId.set(id, element)
    }
    for (const use of uses) use.parentNode?.replaceChild(drawnCopy(doc, use, byId), use)
  }
}

/** What a `<use>` draws, as a group standing where it stood and styled as it was. */
function drawnCopy(doc: Document, use: Element, byId: ReadonlyMap<string, Element>): Element {
  const frame = doc.createElementNS(SVG_NAMESPACE, 'g')
  for (const { name, value } of Array.from(use.attributes)) {
    if (!['x', 'y', 'width', 'height', 'href', 'xlink:href', 'transform'].includes(name)) frame.setAttribute(name, value)
  }
  // A `<use>` places its target at x,y after its own transform, which is this as one transform.
  const offset = use.hasAttribute('x') || use.hasAttribute('y')
    ? `translate(${use.getAttribute('x') ?? 0} ${use.getAttribute('y') ?? 0})`
    : ''
  const transform = `${use.getAttribute('transform') ?? ''} ${offset}`.trim()
  if (transform) frame.setAttribute('transform', transform)

  const href = use.getAttribute('xlink:href') ?? use.getAttribute('href') ?? ''
  const target = byId.get(href.replace(/^#/, ''))
  // The copy keeps its id, because a style rule may be what paints or clips it.
  if (target && !target.contains(use)) frame.appendChild(target.cloneNode(true))
  return frame
}

/**
 * Put a numbered copy of a clip path in the coordinate system of the element it trims.
 *
 * A container takes the copy as a child. A shape cannot, so the copy sits beside it inside a group
 * carrying the shape's own transform, which is the same coordinate system.
 */
function placeClipCopy(doc: Document, element: Element, clip: Element, use: number): void {
  const copy = clip.cloneNode(true) as Element
  copy.removeAttribute('id')
  copy.setAttribute(CLIP_USE_ATTRIBUTE, String(use))
  element.setAttribute(CLIP_USE_ATTRIBUTE, String(use))
  if (CONTAINER_ELEMENTS.has(element.localName)) {
    element.appendChild(copy)
    return
  }
  const frame = doc.createElementNS(SVG_NAMESPACE, 'g')
  const transform = element.getAttribute('transform')
  if (transform) frame.setAttribute('transform', transform)
  frame.appendChild(copy)
  element.parentNode?.insertBefore(frame, element.nextSibling)
}

/**
 * Triangulate a path's outlines into pieces that cover its filled area once.
 *
 * A path's shapes can overlap each other (two subpaths under the nonzero rule), and overlapping
 * pieces would extrude as two solids in one place, so each shape keeps only what earlier ones left.
 */
export function shapesToPieces(shapes: readonly THREE.Shape[], curveSegments: number, budget: PlanarClipBudget): ConvexPiece[] {
  const sets = shapes.map((shape) => trianglesOfShape(shape, curveSegments)).filter((set) => set.length > 0)
  return sets.length === 1 ? sets[0]! : disjointPieces(sets, budget)
}

/** Drop the repeated closing point a closed path carries, which the triangulator must not see. */
function openRing(points: THREE.Vector2[]): THREE.Vector2[] {
  const last = points[points.length - 1]
  return points.length > 1 && last!.equals(points[0]!) ? points.slice(0, -1) : points
}

function trianglesOfShape(shape: THREE.Shape, curveSegments: number): ConvexPiece[] {
  const extracted = shape.extractPoints(curveSegments)
  const contour = openRing(extracted.shape)
  const holes = extracted.holes.map(openRing).filter((hole) => hole.length >= 3)
  if (contour.length < 3) return []
  // The triangulator wants the outline one way round and the holes the other.
  if (THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
  for (const hole of holes) if (!THREE.ShapeUtils.isClockWise(hole)) hole.reverse()

  const points = [contour, ...holes].flat()
  const pieces: ConvexPiece[] = []
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, holes)) {
    const piece = trianglePiece(points[a!]!.x, points[a!]!.y, points[b!]!.x, points[b!]!.y, points[c!]!.x, points[c!]!.y)
    if (piece) pieces.push(piece)
  }
  return pieces
}

type LoaderPath = ReturnType<SVGLoader['parse']>['paths'][number]

/** The source element the loader read a path from. */
function nodeOf(path: LoaderPath): Element | null {
  const node = (path.userData as { node?: unknown } | undefined)?.node
  return node != null && typeof (node as Element).getAttribute === 'function' ? node as Element : null
}

/** What trimming did to one piece of artwork. */
export interface SvgClipResult {
  /** The pieces to keep. Empty when the clip leaves nothing, so the shape is not drawn at all. */
  pieces: ConvexPiece[]
  /** True when a clip applied and `pieces` differ from what went in. */
  trimmed: boolean
}

/** The clips of one parsed document, ready to trim its artwork. */
export interface SvgClips {
  /** Whether a path is a clip path's own shape, which is never artwork. */
  isClipShape: (path: LoaderPath) => boolean
  /** Whether a path is one this module added to the document, rather than one the file has. */
  isAddedCopy: (path: LoaderPath) => boolean
  /** Whether any clip applies to this path, so untrimmed artwork can skip triangulation. */
  appliesTo: (path: LoaderPath) => boolean
  /** Whether the path names a clip this import cannot apply. */
  isSkipped: (path: LoaderPath) => boolean
  /** Keep only what is inside every clip on the path and its ancestors. */
  trim: (path: LoaderPath, pieces: readonly ConvexPiece[]) => SvgClipResult
}

/** The clip copy an element sits in, if any: its number, or -1 for a clip path nothing uses. */
function owningClip(node: Element | null): number | null {
  for (let at = node; at; at = at.parentElement) {
    if (at.localName !== 'clipPath') continue
    const use = at.getAttribute(CLIP_USE_ATTRIBUTE)
    return use == null ? -1 : Number(use)
  }
  return null
}

/** Numbers of the clips on an element and its ancestors, nearest first. */
function clipUses(node: Element | null): number[] {
  const uses: number[] = []
  for (let at = node; at; at = at.parentElement) {
    const use = at.getAttribute(CLIP_USE_ATTRIBUTE)
    if (use != null) uses.push(Number(use))
  }
  return uses
}

/** Whether an element or an ancestor names a clip that was left unapplied. */
function hasSkippedClip(node: Element | null): boolean {
  for (let at = node; at; at = at.parentElement) {
    if (at.hasAttribute(CLIP_SKIPPED_ATTRIBUTE)) return true
  }
  return false
}

/**
 * Gather the clip regions from a document parsed out of {@link prepareSvgClipMarkup}'s markup.
 *
 * A clip region is the area its shapes enclose, whatever their paint: a clip shape is normally
 * drawn with no fill at all.
 */
export function readSvgClips(paths: readonly LoaderPath[], curveSegments: number, budget: PlanarClipBudget): SvgClips {
  const shapeSets = new Map<number, LoaderPath[]>()
  for (const path of paths) {
    const use = owningClip(nodeOf(path))
    if (use == null || use < 0) continue
    const sets = shapeSets.get(use)
    if (sets) sets.push(path)
    else shapeSets.set(use, [path])
  }
  const regions = new Map<number, ConvexPiece[]>()
  for (const [use, clipPaths] of shapeSets) {
    try {
      const sets = clipPaths.map((path) => shapesToPieces(SVGLoader.createShapes(path as THREE.ShapePath), curveSegments, budget))
      // Several shapes in one clip path clip to their union, which must cover its area once.
      const region = disjointPieces(sets.filter((set) => set.length > 0), budget)
      if (region.length > 0) regions.set(use, region)
    } catch (error) {
      // Too intricate to read: the artwork under it stays whole, which `isSkipped` reports.
      if (!(error instanceof PlanarClipBudgetError)) throw error
    }
  }

  const applicable = (path: LoaderPath) => clipUses(nodeOf(path)).filter((use) => regions.has(use))
  return {
    isClipShape: (path) => owningClip(nodeOf(path)) != null,
    isAddedCopy: (path) => (owningClip(nodeOf(path)) ?? -1) >= 0,
    appliesTo: (path) => applicable(path).length > 0,
    isSkipped: (path) => hasSkippedClip(nodeOf(path)) || clipUses(nodeOf(path)).some((use) => !regions.has(use)),
    trim: (path, pieces) => {
      const uses = applicable(path)
      let kept = [...pieces]
      for (const use of uses) kept = intersectPieces(kept, regions.get(use)!, budget)
      return { pieces: kept, trimmed: uses.length > 0 }
    }
  }
}

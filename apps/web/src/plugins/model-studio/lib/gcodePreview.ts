/**
 * The layered toolpath of a sliced plate, as the G-code preview shows it (#28).
 *
 * Renders the toolpath the way Bambu Studio's preview does: every extrusion as a solid 3D
 * ribbon at its real width (`; LINE_WIDTH:`) and layer height (`; LAYER_HEIGHT:`), coloured by
 * feature type (`; FEATURE:`: outer wall, infill, ...), plus thin travel and wipe lines and point
 * markers. Moves are grouped BY LAYER so the preview can scrub the print without rebuilding.
 *
 * This module owns what is shown: layers, the move slider, colour schemes, travel, wipes and
 * markers. The beads themselves are drawn by one of two views behind `gcodeBeadView.ts`, picked by
 * plate size. `gcodeParse.ts` reads the file and `gcodePreviewData.ts` prepares the beads, both in
 * a worker.
 *
 * Coordinates stay in raw G-code millimetres (printer Z-up); the caller orients the group into
 * the viewer the same way it does for `GCodeLoader` output.
 */
import * as THREE from 'three'
import type { GcodeValueRanges } from './gcodeParse'
import { layerTimeValueRange, type GcodeValueRange } from './gcodeValueRange'
import {
  gcodeObjectColor,
  gcodeViewModeMetric,
  rangeColorAt,
  GCODE_MARKER_COLORS,
  GCODE_RANGE_OUT_OF_RANGE_COLOR,
  GCODE_TRAVEL_COLORS,
  GCODE_WIPE_COLOR,
  type GcodeMarkerKind,
  type GcodeViewMetric,
  type GcodeViewMode
} from './gcodeViewModes'
import { createBeadMeshView } from './gcodeBeadMeshView'
import { createBeadRecordsView } from './gcodeBeadRecordsView'
import { freeAfterUpload, type RenderPreviewFrame } from './gcodeBeadView'
import { beadPitchOf, linearColor, LINEAR_FEATURE_COLORS } from './gcodeBeadShape'
import { buildGcodeMarkerGeometry } from './gcodeMarkers'
import { readSegmentEnd } from './gcodeMovePoints'
import { GCODE_NO_NOZZLE } from './gcodeNozzles'
import type { GcodePreviewData } from './gcodePreviewData'

/**
 * Width and height (mm) BambuStudio forces onto every wipe move (`GCodeProcessor.cpp:86-87`),
 * plus the half-height lift its renderers apply so a wipe floats above the bead it retraces
 * instead of z-fighting it (`LegacyRenderer.cpp:1465`).
 */
const WIPE_LINE_SIZE = 0.05

/**
 * Which point/path markers the legend has switched on.
 *
 * All default to false: this preview shipped without markers, so turning one on by default would
 * change what every existing user sees. (BambuStudio defaults Seam on, `LegacyRenderer.cpp:270`.)
 */
export interface GcodeMarkerVisibility {
  retract?: boolean
  unretract?: boolean
  seam?: boolean
  wipe?: boolean
}

/** sRGB colour by 0-based project filament; one without a colour draws grey. */
export type GcodeFilamentColors = Readonly<Record<number, number>>

/** Printed lines switched off in the legend. A line is hidden when either set names it. */
export interface GcodeHiddenLines {
  /** Feature roles (`gcodeFeatureRoles.ts`). */
  features?: ReadonlySet<number>
  /** 0-based project filaments. */
  filaments?: ReadonlySet<number>
}

/** One drawn move, as the readout under the move slider shows it. Lengths in mm, speed in mm/s. */
export interface GcodeMoveInfo {
  kind: 'extrusion' | 'travel' | 'wipe'
  /** Where the move ends, to about 0.005 mm (see `gcodeMovePoints.ts`). */
  x: number
  y: number
  z: number
  /** Null for a wipe, whose speed is not kept. */
  speed: number | null
  /** The rest describe a printed line, and are null for travel and wipes. */
  role: number | null
  layerHeight: number | null
  width: number | null
  /** Volumetric flow in mm3/s. */
  flow: number | null
  /** 0-based project filament. */
  filament: number | null
  /** The nozzle number (see `gcodeNozzles.ts`), or null when the file does not say. */
  nozzle: number | null
}

export interface LayeredGcodePreview {
  /** Group holding the extrusion mesh + travel line segments (raw G-code mm, Z-up). */
  object: THREE.Group
  layerCount: number
  /**
   * Show the print up to `topLayer` (0-based, inclusive), from `bottomLayer` when given (the same
   * layer for just one). `moveEnd` truncates the topmost visible layer after its first N visible path segments
   * (1-based; omitted/clamped = the whole layer) for Bambu-style chronological scrubbing.
   * O(1) after the visible move list has been cached: only adjusts geometry draw ranges.
   */
  setVisibleLayers: (
    topLayer: number,
    options?: {
      bottomLayer?: number
      showTravel?: boolean
      moveEnd?: number
      markers?: GcodeMarkerVisibility
      /** Draw the toolhead pointer on the move the slider rests on. */
      toolhead?: boolean
    }
  ) => void
  /**
   * Recolour every bead (and every travel line) for a colour scheme.
   *
   * Repaints the kept colour attributes in place and flags them for re-upload; the geometry is
   * untouched, so this costs one pass over the segments rather than a rebuild. `showTravel`
   * selects which Speed range applies (see `GcodeValueRanges.feedrateWithTravel`), so callers
   * must pass the same value they pass to {@link setVisibleLayers}.
   */
  setViewMode: (mode: GcodeViewMode, options?: { showTravel?: boolean; filamentColors?: GcodeFilamentColors }) => void
  /**
   * Replace the layer times the Layer time view paints with the ones to show (`gcodeLayerSeconds`),
   * so its colours and the legend's labels come from the same numbers. Until called, the view uses
   * the parser's own estimate. Repaint with {@link setViewMode} afterwards.
   */
  setLayerTimes: (layerSeconds: readonly number[]) => void
  /**
   * Take line types or filaments off the screen, replacing whatever was hidden before. Hidden lines
   * leave the move slider too, as in BambuStudio. Follow it with {@link setVisibleLayers}, whose
   * draw ranges are worked out from the moves that remain.
   */
  setHidden: (hidden: GcodeHiddenLines) => void
  /** Number of chronological path segments currently represented by the move slider. */
  moveCount: (layer: number, options?: { showTravel?: boolean; markers?: GcodeMarkerVisibility }) => number
  /**
   * What the move slider rests on: the last move drawn on `layer` for the same options
   * {@link setVisibleLayers} takes. Null when the layer shows no move. Two binary searches over the
   * cached move list, so it is safe to call on every slider step.
   */
  moveAt: (
    layer: number,
    options?: { showTravel?: boolean; moveEnd?: number; markers?: GcodeMarkerVisibility }
  ) => GcodeMoveInfo | null
  /** The layer's print Z in mm (its top): what a layer pause or filament change keys on. */
  layerZ: (layer: number) => number
  /**
   * Draw one frame of the scene this preview is in, to the canvas.
   *
   * The caller renders through this rather than `renderer.render`, because a heavy plate has to
   * find out mid-frame which of its beads are hidden. Returns whether the picture is final; when it
   * is not, the caller draws once more even if nothing changes.
   */
  renderFrame: RenderPreviewFrame
  /** Put the plate on the graphics chip, before its first frame. Throws when it does not fit. */
  attach: (renderer: THREE.WebGLRenderer) => void
  dispose: () => void
}

/**
 * Just the per-segment arrays a colour repaint reads, and nothing else.
 *
 * A named subset rather than `ParsedGcodeLayers` so the preview's long-lived closures CANNOT
 * capture the position arrays by accident: the type is what enforces the memory contract, since
 * holding the whole parse type-checks perfectly and only shows up as a leak on a real plate.
 */
export interface GcodeMetricSource {
  extrusionRoles: Uint8Array
  extrusionWidths: Float32Array
  extrusionHeights: Float32Array
  extrusionFeedrates: Float32Array
  extrusionVolumetric: Float32Array
  extrusionFanSpeeds: Uint8Array
  extrusionAuxFanSpeeds: Uint8Array
  extrusionFilaments: Uint8Array
  extrusionObjectIds: Int32Array
  objectLabelIds: readonly number[]
  extrusionTemperatures: Uint16Array
  travelFeedrates: Float32Array
  travelKinds: Uint8Array
  /** Cumulative extrusion vertex count at the end of each layer, to find a segment's layer. */
  extrusionLayerEnd: readonly number[]
  /** Seconds per layer: the parser's estimate until `setLayerTimes` supplies the times to show. */
  layerSeconds: readonly number[]
  /** Each segment's layer time, built the first time the Layer time view is painted. */
  layerSecondsBySegment?: Float32Array
  ranges: GcodeValueRanges
}

/**
 * Each segment's layer time, spread from the per-layer list.
 *
 * Built on first use and kept (4 bytes a segment), so a file whose Layer time view is never opened
 * pays nothing, and the repaint loop reads it like any other per-segment metric.
 */
function layerSecondsBySegment(source: GcodeMetricSource): Float32Array {
  if (source.layerSecondsBySegment) return source.layerSecondsBySegment
  const values = new Float32Array(source.extrusionRoles.length)
  let start = 0
  for (let layer = 0; layer < source.extrusionLayerEnd.length; layer++) {
    const end = source.extrusionLayerEnd[layer]! / 2
    values.fill(source.layerSeconds[layer] ?? 0, start, end)
    start = end
  }
  source.layerSecondsBySegment = values
  return values
}

/**
 * The per-segment source array a range view reads, or null for the categorical feature view.
 *
 * One switch, so adding a metric to `GcodeViewMetric` is a case here and a row in
 * `GCODE_VIEW_MODES` rather than a branch in the repaint, the legend and the range lookup.
 */
function metricValues(parsed: GcodeMetricSource, metric: GcodeViewMetric): ArrayLike<number> {
  switch (metric) {
    case 'layerTime': return layerSecondsBySegment(parsed)
    case 'feedrate': return parsed.extrusionFeedrates
    case 'layerHeight': return parsed.extrusionHeights
    case 'lineWidth': return parsed.extrusionWidths
    case 'volumetric': return parsed.extrusionVolumetric
    case 'fanSpeed': return parsed.extrusionFanSpeeds
    case 'auxFanSpeed': return parsed.extrusionAuxFanSpeeds
    case 'temperature': return parsed.extrusionTemperatures
  }
}

/**
 * The whole-print range a metric is coloured against.
 *
 * Speed is the one metric with two ranges: which one applies depends on whether travel moves are
 * on screen, because BambuStudio folds travel feedrates into the ramp only while they are shown
 * (`BaseRenderer.cpp:1311`, and its Travel checkbox calls `refresh()` at `:2099`).
 */
export function gcodeMetricRange(
  ranges: GcodeValueRanges,
  metric: GcodeViewMetric,
  showTravel: boolean
): GcodeValueRange {
  switch (metric) {
    case 'feedrate': return showTravel ? ranges.feedrateWithTravel : ranges.feedrate
    case 'layerHeight': return ranges.layerHeight
    case 'lineWidth': return ranges.lineWidth
    case 'volumetric': return ranges.volumetric
    case 'fanSpeed': return ranges.fanSpeed
    case 'auxFanSpeed': return ranges.auxFanSpeed
    case 'layerTime': return ranges.layerTime
    case 'temperature': return ranges.temperature
  }
}

/**
 * What a categorical view reads per segment, and each value's colour packed linear; a value without
 * one draws grey.
 */
function categoryColors(
  source: GcodeMetricSource,
  mode: GcodeViewMode,
  filamentColors: GcodeFilamentColors
): { values: ArrayLike<number>; colors: ReadonlyMap<number, number> } {
  if (mode === 'filament') {
    return {
      values: source.extrusionFilaments,
      colors: new Map(Object.entries(filamentColors).map(([filament, hex]) => [Number(filament), linearColor(hex)]))
    }
  }
  if (mode === 'object') {
    const ids = source.objectLabelIds
    return { values: source.extrusionObjectIds, colors: new Map(ids.map((id, index) => [id, linearColor(gcodeObjectColor(index, ids.length))])) }
  }
  return { values: source.extrusionRoles, colors: new Map(LINEAR_FEATURE_COLORS.map((color, role) => [role, color])) }
}

/**
 * A segment's colour, looked up from its value.
 *
 * Neighbouring segments usually share a value (a whole layer has one layer time, a whole feature one
 * fan speed), so `colorOfValue` is asked only when the value changes. Measured on 2.94 M segments:
 * Layer time, whose ramp takes two logarithms, repaints in under half the time.
 */
function segmentColors(values: ArrayLike<number>, colorOfValue: (value: number) => number): (segment: number) => number {
  let lastValue = Number.NaN
  let lastColor = 0
  return (segment) => {
    const value = values[segment]!
    if (value !== lastValue) {
      lastValue = value
      lastColor = colorOfValue(value)
    }
    return lastColor
  }
}

/** Height and radius of the toolhead pointer, in mm: small beside a part, findable on a full plate. */
const TOOLHEAD_POINTER_HEIGHT = 6
const TOOLHEAD_POINTER_RADIUS = 1.6

/**
 * The pointer that marks the move under the slider: a cone whose tip rests on the move's end.
 *
 * Drawn over the print (no depth test) because the move it marks is usually inside the part, where a
 * depth-tested pointer would be buried by the layers around it. Hidden until the readout asks for it.
 */
function buildToolheadPointer(): THREE.Mesh {
  const geometry = new THREE.ConeGeometry(TOOLHEAD_POINTER_RADIUS, TOOLHEAD_POINTER_HEIGHT, 16)
  // A cone points along +Y; the print's up is +Z. Turn the tip down and lift it onto the origin.
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(0, 0, TOOLHEAD_POINTER_HEIGHT / 2)
  // An EMPTY bounding box on purpose: the caller frames the camera on this group's bounds, and a
  // pointer waiting at the origin must not stretch them toward the plate's corner.
  geometry.boundingBox = new THREE.Box3()
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), TOOLHEAD_POINTER_HEIGHT)
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false })
  const pointer = new THREE.Mesh(geometry, material)
  pointer.renderOrder = 10
  pointer.frustumCulled = false
  pointer.visible = false
  return pointer
}

/**
 * Build the whole preview from a parsed plate and its prepared beads.
 *
 * Travel moves stay thin lines, hidden by default.
 *
 * Memory contract: MOST CPU-side buffer arrays are FREED after the renderer uploads them:
 * callers must do any bounds or raycast work that reads vertex data before the first render, and a
 * lost WebGL context must be recovered by rebuilding the preview, not by three's automatic restore
 * (which would re-upload from the freed arrays). Colours are the exception, kept along with the
 * parse's per-segment metric arrays (roles, widths, heights, speeds, flow, fan, temperature) so
 * {@link LayeredGcodePreview.setViewMode} can repaint in place: about 20 MiB on a real 6.6h plate
 * (460k segments), against a rebuild that would need the positions kept and cost far more time.
 */
export function buildLayeredGcodePreview({ parsed, beads, moveEnds }: GcodePreviewData): LayeredGcodePreview {
  const group = new THREE.Group()
  const pitch = beadPitchOf(parsed)
  const beadView = beads.kind === 'mesh'
    ? createBeadMeshView(beads, parsed.extrusionRoles, pitch)
    : createBeadRecordsView(beads, parsed.extrusionLayerEnd, pitch)

  const travelGeometry = new THREE.BufferGeometry()
  travelGeometry.setAttribute('position', new THREE.BufferAttribute(parsed.travelPositions, 3))
  // Travel is vertex-coloured rather than one flat colour, because it carries two different
  // meanings: normally BambuStudio's Move/Extrude/Retract triple (by the sign of the move's E
  // delta), but in the Speed view the feedrate ramp, like extrusions (`LegacyRenderer.cpp:2009`).
  const travelColors = new Uint8Array((parsed.travelPositions.length / 3) * 3)
  const travelColorAttribute = new THREE.BufferAttribute(travelColors, 3, true)
  travelGeometry.setAttribute('color', travelColorAttribute)
  const travel = new THREE.LineSegments(
    travelGeometry,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45 })
  )
  travel.frustumCulled = false

  // Wipe moves are their own path, not travel: BambuStudio classifies any move inside a
  // `;WIPE_START`/`;WIPE_END` region as a Wipe whatever its E sign, and gives it its own colour
  // and its own toggle. They are lifted half their forced 0.05mm height so a wipe floats above
  // the bead it retraces instead of z-fighting it (`LegacyRenderer.cpp:1465`).
  const wipeGeometry = new THREE.BufferGeometry()
  const liftedWipe = new Float32Array(parsed.wipePositions.length)
  liftedWipe.set(parsed.wipePositions)
  for (let i = 2; i < liftedWipe.length; i += 3) liftedWipe[i] = liftedWipe[i]! + WIPE_LINE_SIZE * 0.5
  wipeGeometry.setAttribute('position', new THREE.BufferAttribute(liftedWipe, 3))
  const wipe = new THREE.LineSegments(
    wipeGeometry,
    new THREE.LineBasicMaterial({ color: GCODE_WIPE_COLOR, transparent: true, opacity: 0.9 })
  )
  wipe.frustumCulled = false
  wipe.visible = false

  // One mesh per marker kind: a legend checkbox hides a kind, the layer slider hides a Z range,
  // and the two are independent. See `gcodeMarkers.ts`.
  const markerKinds: GcodeMarkerKind[] = [0, 1, 2]
  const markerMeshes = markerKinds.map((kind) => {
    const built = buildGcodeMarkerGeometry(parsed, kind)
    const material = new THREE.MeshStandardMaterial({
      // The bare hex, NOT `.convertSRGBToLinear()`. three ships `ColorManagement.enabled = true`,
      // so `Color` already converts an sRGB hex into the linear working space; converting again
      // roughly halves each channel and the marker renders duller than the legend swatch that
      // names it. (The bead mesh does linearize by hand, but that is different: VERTEX colours
      // bypass colour management entirely, which is why `linearColor` exists for them.)
      color: GCODE_MARKER_COLORS[kind]!,
      side: THREE.FrontSide,
      roughness: 0.6,
      metalness: 0
    })
    const mesh = new THREE.Mesh(built.geometry, material)
    mesh.frustumCulled = false
    mesh.visible = false
    return { kind, mesh, material, layerIndexEnd: built.layerIndexEnd, markerCount: built.markerCount }
  })

  const toolhead = buildToolheadPointer()
  group.add(beadView.object)
  group.add(travel)
  group.add(wipe)
  // The pointer joins the group the first time it is asked for (`setVisibleLayers`), so a preview
  // that never opens the move readout draws and frames exactly what it did before.
  for (const marker of markerMeshes) if (marker.markerCount > 0) group.add(marker.mesh)

  // Copy the small per-layer tables out of `parsed`: the closures below must not reference
  // `parsed` itself, or they'd pin its POSITION arrays (11 MiB of extrusion vertices on a real
  // plate) for the preview's whole lifetime. The per-segment METRIC arrays below are pinned
  // deliberately, because repainting for a colour scheme has to re-read them; positions are not,
  // because nothing re-derives geometry. See the memory contract in the JSDoc above.
  const layerCount = parsed.layerCount
  const layerZ = parsed.layerZ
  const extrusionLayerEnd = parsed.extrusionLayerEnd
  const extrusionMoveIds = parsed.extrusionMoveIds
  const travelLayerEnd = parsed.travelLayerEnd
  const travelMoveIds = parsed.travelMoveIds
  const wipeLayerEnd = parsed.wipeLayerEnd
  const wipeMoveIds = parsed.wipeMoveIds
  // The per-segment METRICS a repaint re-reads, pulled out INDIVIDUALLY. Holding `parsed` itself
  // here (which is what this used to do) captures the position arrays too, which is exactly what
  // the paragraph above says must not happen: they are the 11 MiB the free-on-upload contract
  // exists to release, and pinning them also silently defeats `PreviewView`'s own release of the
  // parse after the conflict scan. Nothing below may reference `parsed`.
  const metricSource: GcodeMetricSource = {
    extrusionRoles: parsed.extrusionRoles,
    extrusionWidths: parsed.extrusionWidths,
    extrusionHeights: parsed.extrusionHeights,
    extrusionFeedrates: parsed.extrusionFeedrates,
    extrusionVolumetric: parsed.extrusionVolumetric,
    extrusionFanSpeeds: parsed.extrusionFanSpeeds,
    extrusionAuxFanSpeeds: parsed.extrusionAuxFanSpeeds,
    extrusionFilaments: parsed.extrusionFilaments,
    extrusionObjectIds: parsed.extrusionObjectIds,
    objectLabelIds: parsed.stats.objectLabelIds,
    extrusionTemperatures: parsed.extrusionTemperatures,
    travelFeedrates: parsed.travelFeedrates,
    travelKinds: parsed.travelKinds,
    extrusionLayerEnd: parsed.extrusionLayerEnd,
    layerSeconds: parsed.stats.layerSeconds,
    ranges: parsed.ranges
  }
  // What the move readout reads beyond the metrics above: the nozzle per segment. Where each move ends
  // is `moveEnds`, packed before the positions go, because those are freed on upload.
  const extrusionNozzles = parsed.extrusionNozzles

  /**
   * Repaint both colour buffers for a scheme. O(segments), no allocation per segment.
   *
   * Feature, filament and object are categorical (a value looks up its colour); every other mode
   * reads its metric and interpolates the range ramp. Travel takes the same ramp ONLY in the Speed view, which is
   * BambuStudio's rule (`LegacyRenderer.cpp:2009-2010`) and the reason travel needs its own colours.
   */
  const paintViewMode = (
    mode: GcodeViewMode,
    showTravel: boolean,
    options?: { extrusion?: boolean; filamentColors?: GcodeFilamentColors }
  ): void => {
    // `extrusion: false` skips the extrusion half. Only the initial build passes it, because the
    // beads were prepared in feature colours; repainting them would be a full pass over every
    // segment plus a needless re-upload, landing on the frame the user is already waiting on.
    const paintExtrusion = options?.extrusion ?? true
    const metric = gcodeViewModeMetric(mode)
    const values = metric ? metricValues(metricSource, metric) : null
    const range = metric ? gcodeMetricRange(metricSource.ranges, metric, showTravel) : null
    if (paintExtrusion) {
      if (values && range) {
        beadView.paint(segmentColors(values, (value) => linearColor(rangeColorAt(range, value))))
      } else {
        const category = categoryColors(metricSource, mode, options?.filamentColors ?? {})
        const unknown = linearColor(GCODE_RANGE_OUT_OF_RANGE_COLOR)
        beadView.paint(segmentColors(category.values, (value) => category.colors.get(value) ?? unknown))
      }
    }

    const travelRange = metric === 'feedrate' ? range : null
    for (let seg = 0; seg < metricSource.travelKinds.length; seg++) {
      const hex = travelRange
        ? rangeColorAt(travelRange, metricSource.travelFeedrates[seg]!)
        : GCODE_TRAVEL_COLORS[metricSource.travelKinds[seg]!] ?? GCODE_TRAVEL_COLORS[0]!
      const color = linearColor(hex)
      // Two vertices per travel segment, laid out exactly like the positions they colour.
      for (let v = seg * 2; v < seg * 2 + 2; v++) {
        const o = v * 3
        travelColors[o] = color >> 16; travelColors[o + 1] = (color >> 8) & 0xff; travelColors[o + 2] = color & 0xff
      }
    }
    travelColorAttribute.needsUpdate = true
  }
  // The beads already carry feature colours, so only travel needs painting here. A later switch must
  // still find both buffers consistent, which is why travel is painted at all rather than left
  // until first use.
  paintViewMode('feature', false, { extrusion: false })

  // Precompute bounds BEFORE registering the onUpload frees below. The renderer's sort
  // pass lazily computes a null boundingSphere during projectObject, AFTER
  // objects.update() has already uploaded and freed the arrays earlier in the same
  // frame, so a lazy compute would read a null array, throw, and kill the render loop
  // on the object's first frame. Precomputed bounds also make the caller's framing
  // (Box3.setFromObject) free.
  // The bead views bring their own bounds and free their own arrays.
  travelGeometry.computeBoundingBox()
  travelGeometry.computeBoundingSphere()
  // Wipe needs the same treatment for the same reason; the marker geometries compute their own
  // inside `buildGcodeMarkerGeometry`. A geometry that reaches the renderer with a null
  // boundingSphere is not a slow path: the sort pass computes it lazily AFTER the upload has
  // freed the array, which throws and kills the render loop on the object's first frame.
  wipeGeometry.computeBoundingBox()
  wipeGeometry.computeBoundingSphere()

  // Free each CPU-side buffer once the renderer has uploaded it: layer/move scrubbing
  // only adjusts draw ranges and nothing raycasts the toolpath mesh, so the arrays are
  // never read back. This halves the preview's steady-state footprint. (See the memory
  // contract in the function JSDoc.)
  //
  // Travel's COLOUR attribute is excluded, because `setViewMode` rewrites it in place and
  // re-uploads. Freeing one is not a slow path, it is a CRASH: three would upload from a null
  // array on the next `needsUpdate`. It is excluded BY IDENTITY rather than by name, so an
  // attribute added later is freed by default and a colour buffer cannot be freed by a typo.
  const uploadOnce = [
    travelGeometry.getAttribute('position'),
    wipeGeometry.getAttribute('position'),
    // Marker meshes are static geometry (a kind's colour lives on its material, not per vertex),
    // so every one of their buffers is freeable.
    ...markerMeshes.flatMap((marker) => [
      ...Object.values(marker.mesh.geometry.attributes),
      marker.mesh.geometry.getIndex()
    ]).filter((attribute): attribute is THREE.BufferAttribute => attribute != null)
  ]
  for (const attribute of uploadOnce) {
    if (attribute !== travelColorAttribute) freeAfterUpload(attribute as THREE.BufferAttribute)
  }

  /** First index whose move id is greater than `cutoff`, within one layer's sorted range. */
  const upperBoundMoveId = (ids: Uint32Array, start: number, end: number, cutoff: number): number => {
    let low = start
    let high = end
    while (low < high) {
      const middle = (low + high) >>> 1
      if (ids[middle]! <= cutoff) low = middle + 1
      else high = middle
    }
    return low
  }

  let hiddenLines: GcodeHiddenLines = {}
  const isSegmentHidden = (segment: number): boolean =>
    (hiddenLines.features?.has(metricSource.extrusionRoles[segment]!) ?? false)
    || (hiddenLines.filaments?.has(metricSource.extrusionFilaments[segment]!) ?? false)

  // BambuStudio's slider is a filtered chronological segment list. Keep one cached list per
  // layer/visibility combination so dragging only performs binary searches and draw-range edits.
  const visibleMoveIds = new Map<string, number[]>()
  const layerMoves = (
    layer: number,
    options?: { showTravel?: boolean; markers?: GcodeMarkerVisibility }
  ): number[] => {
    const clamped = Math.max(0, Math.min(layer, layerCount - 1))
    const includeTravel = options?.showTravel ?? false
    const includeWipe = options?.markers?.wipe ?? false
    const key = `${clamped}:${includeTravel ? 1 : 0}:${includeWipe ? 1 : 0}`
    const cached = visibleMoveIds.get(key)
    if (cached) return cached

    const moves: number[] = []
    const extrusionStart = (clamped > 0 ? extrusionLayerEnd[clamped - 1]! : 0) / 2
    const extrusionEnd = (extrusionLayerEnd[clamped] ?? 0) / 2
    for (let segment = extrusionStart; segment < extrusionEnd; segment++) {
      if (beadView.drawsSegment(segment) && !isSegmentHidden(segment)) moves.push(extrusionMoveIds[segment]!)
    }
    if (includeTravel) {
      const start = (clamped > 0 ? travelLayerEnd[clamped - 1]! : 0) / 2
      const end = (travelLayerEnd[clamped] ?? 0) / 2
      for (let segment = start; segment < end; segment++) moves.push(travelMoveIds[segment]!)
    }
    if (includeWipe) {
      const start = (clamped > 0 ? wipeLayerEnd[clamped - 1]! : 0) / 2
      const end = (wipeLayerEnd[clamped] ?? 0) / 2
      for (let segment = start; segment < end; segment++) moves.push(wipeMoveIds[segment]!)
    }
    moves.sort((a, b) => a - b)
    visibleMoveIds.set(key, moves)
    return moves
  }

  const setHidden: LayeredGcodePreview['setHidden'] = (hidden) => {
    hiddenLines = hidden
    visibleMoveIds.clear()
    beadView.setHidden(isSegmentHidden)
  }

  const layerMoveCount: LayeredGcodePreview['moveCount'] = (layer, options) => layerMoves(layer, options).length

  /** How many of a layer's moves the slider shows: all of them unless `moveEnd` cuts the layer short. */
  const shownMoveCount = (moves: readonly number[], moveEnd: number | undefined): number =>
    moveEnd === undefined ? moves.length : Math.max(0, Math.min(moves.length, Math.floor(moveEnd)))

  /** The segment of a layer's sorted id range that carries `moveId`, or -1. */
  const segmentWithMoveId = (ids: Uint32Array, layerEnd: readonly number[], layer: number, moveId: number): number => {
    const start = (layer > 0 ? layerEnd[layer - 1]! : 0) / 2
    const end = (layerEnd[layer] ?? 0) / 2
    const segment = upperBoundMoveId(ids, start, end, moveId) - 1
    return segment >= start && ids[segment] === moveId ? segment : -1
  }

  const movePoint = { x: 0, y: 0, z: 0 }
  const moveAt: LayeredGcodePreview['moveAt'] = (layer, options) => {
    const clamped = Math.max(0, Math.min(layer, layerCount - 1))
    const moves = layerMoves(clamped, options)
    const moveId = moves[shownMoveCount(moves, options?.moveEnd) - 1]
    if (moveId === undefined) return null

    const extrusion = segmentWithMoveId(extrusionMoveIds, extrusionLayerEnd, clamped, moveId)
    if (extrusion >= 0) {
      readSegmentEnd(moveEnds.extrusion, extrusion, movePoint)
      const nozzle = extrusionNozzles[extrusion]!
      return {
        kind: 'extrusion', x: movePoint.x, y: movePoint.y, z: movePoint.z,
        speed: metricSource.extrusionFeedrates[extrusion]!,
        role: metricSource.extrusionRoles[extrusion]!,
        layerHeight: metricSource.extrusionHeights[extrusion]!,
        width: metricSource.extrusionWidths[extrusion]!,
        flow: metricSource.extrusionVolumetric[extrusion]!,
        filament: metricSource.extrusionFilaments[extrusion]!,
        nozzle: nozzle === GCODE_NO_NOZZLE ? null : nozzle
      }
    }
    const notPrinted = { role: null, layerHeight: null, width: null, flow: null, filament: null, nozzle: null }
    const travelSegment = segmentWithMoveId(travelMoveIds, travelLayerEnd, clamped, moveId)
    if (travelSegment >= 0) {
      readSegmentEnd(moveEnds.travel, travelSegment, movePoint)
      return { kind: 'travel', x: movePoint.x, y: movePoint.y, z: movePoint.z, speed: metricSource.travelFeedrates[travelSegment]!, ...notPrinted }
    }
    const wipeSegment = segmentWithMoveId(wipeMoveIds, wipeLayerEnd, clamped, moveId)
    if (wipeSegment < 0) return null
    readSegmentEnd(moveEnds.wipe, wipeSegment, movePoint)
    return { kind: 'wipe', x: movePoint.x, y: movePoint.y, z: movePoint.z, speed: null, ...notPrinted }
  }

  const setVisibleLayers: LayeredGcodePreview['setVisibleLayers'] = (topLayer, options) => {
    const clamped = Math.max(0, Math.min(topLayer, layerCount - 1))
    const bottom = Math.max(0, Math.min(options?.bottomLayer ?? 0, clamped))
    const moves = layerMoves(clamped, options)
    const requestedMoveEnd = shownMoveCount(moves, options?.moveEnd)
    const toolheadMove = options?.toolhead ? moveAt(clamped, options) : null
    if (toolheadMove && !toolhead.parent) group.add(toolhead)
    toolhead.visible = toolheadMove !== null
    if (toolheadMove) toolhead.position.set(toolheadMove.x, toolheadMove.y, toolheadMove.z)
    const moveCutoff = requestedMoveEnd >= moves.length ? Number.POSITIVE_INFINITY : moves[requestedMoveEnd - 1] ?? -1
    const extrusionSegmentStart = (clamped > 0 ? extrusionLayerEnd[clamped - 1]! : 0) / 2
    const extrusionSegmentEnd = (extrusionLayerEnd[clamped] ?? 0) / 2
    const visibleExtrusionEnd = Number.isFinite(moveCutoff)
      ? upperBoundMoveId(extrusionMoveIds, extrusionSegmentStart, extrusionSegmentEnd, moveCutoff)
      : extrusionSegmentEnd
    // Whole layers from the bottom one up; the top one stops where the within-layer scrub is.
    beadView.setVisible({
      firstLayer: bottom,
      lastLayer: clamped,
      segmentEnd: visibleExtrusionEnd
    })

    if (options?.showTravel) {
      // Travel spans the SAME visible layers as the beads it belongs to, which is BambuStudio's
      // rule (`LegacyRenderer.cpp:1866-1871` tests travel against the full `m_layers_z_range`,
      // not against the top layer). Showing only the top layer's travel, as this did while the
      // flag had no caller, hid the thing travel is looked at for: where the head goes between
      // the parts of a print, which is a question about the print and not about one layer.
      const travelStart = bottom > 0 ? travelLayerEnd[bottom - 1]! : 0
      const fullTravelEnd = travelLayerEnd[clamped] ?? 0
      const topTravelSegmentStart = (clamped > 0 ? travelLayerEnd[clamped - 1]! : 0) / 2
      const topTravelSegmentEnd = fullTravelEnd / 2
      const visibleTravelEnd = Number.isFinite(moveCutoff)
        ? upperBoundMoveId(travelMoveIds, topTravelSegmentStart, topTravelSegmentEnd, moveCutoff) * 2
        : fullTravelEnd
      const travelEnd = Math.max(travelStart, visibleTravelEnd)
      travel.visible = travelEnd > travelStart
      travelGeometry.setDrawRange(travelStart, Math.max(0, travelEnd - travelStart))
    } else {
      travel.visible = false
    }

    // Wipes and markers follow the same visible-layer rule as travel: a checkbox decides whether
    // the kind exists on screen, the slider decides which layers of it are drawn.
    const markers = options?.markers
    if (markers?.wipe) {
      const wipeStart = bottom > 0 ? wipeLayerEnd[bottom - 1]! : 0
      const fullWipeEnd = wipeLayerEnd[clamped] ?? 0
      const topWipeSegmentStart = (clamped > 0 ? wipeLayerEnd[clamped - 1]! : 0) / 2
      const topWipeSegmentEnd = fullWipeEnd / 2
      const visibleWipeEnd = Number.isFinite(moveCutoff)
        ? upperBoundMoveId(wipeMoveIds, topWipeSegmentStart, topWipeSegmentEnd, moveCutoff) * 2
        : fullWipeEnd
      const wipeEnd = Math.max(wipeStart, visibleWipeEnd)
      wipe.visible = wipeEnd > wipeStart
      wipeGeometry.setDrawRange(wipeStart, Math.max(0, wipeEnd - wipeStart))
    } else {
      wipe.visible = false
    }
    for (const marker of markerMeshes) {
      const wanted = marker.kind === 0 ? markers?.retract : marker.kind === 1 ? markers?.unretract : markers?.seam
      if (!wanted || marker.markerCount === 0) {
        marker.mesh.visible = false
        continue
      }
      const markerStart = bottom > 0 ? marker.layerIndexEnd[bottom - 1]! : 0
      const markerEnd = marker.layerIndexEnd[clamped] ?? 0
      marker.mesh.visible = markerEnd > markerStart
      marker.mesh.geometry.setDrawRange(markerStart, Math.max(0, markerEnd - markerStart))
    }
  }
  // Default: whole print, no travel moves.
  setVisibleLayers(layerCount - 1)

  return {
    object: group,
    layerCount,
    setVisibleLayers,
    setViewMode: (mode, options) => paintViewMode(mode, options?.showTravel ?? false, { filamentColors: options?.filamentColors }),
    setLayerTimes: (layerSeconds) => {
      metricSource.layerSeconds = layerSeconds
      // A copy: `parsed.ranges` is also what the caller keeps for its legend.
      metricSource.ranges = { ...metricSource.ranges, layerTime: layerTimeValueRange(layerSeconds) }
      metricSource.layerSecondsBySegment = undefined
    },
    setHidden,
    moveCount: layerMoveCount,
    moveAt,
    layerZ: (layer: number) => layerZ[Math.max(0, Math.min(layer, layerCount - 1))] ?? 0,
    renderFrame: beadView.renderFrame,
    attach: beadView.attach,
    dispose: () => {
      beadView.dispose()
      travelGeometry.dispose()
      wipeGeometry.dispose()
      toolhead.geometry.dispose()
      ;(toolhead.material as THREE.Material).dispose()
      ;(travel.material as THREE.Material).dispose()
      ;(wipe.material as THREE.Material).dispose()
      for (const marker of markerMeshes) {
        marker.mesh.geometry.dispose()
        marker.material.dispose()
      }
    }
  }
}

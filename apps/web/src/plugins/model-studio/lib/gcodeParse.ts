/**
 * Reads plate G-code into per-layer toolpath arrays for the sliced-file preview (#28).
 *
 * Pure: no THREE, no DOM and no wording catalog, because it runs in `gcodePreviewWorker.ts` (a
 * large plate takes seconds, which used to freeze the page). `gcodePreview.ts` draws the result.
 *
 * Bambu emits the bulk of walls as arc moves (G2/G3 arc fitting is on by default), so those are
 * interpolated into segments; without that the preview would draw only the rare straight moves.
 * Coordinates stay in raw G-code millimetres (printer Z-up).
 */
import { GCODE_FEATURE_NAMES, GCODE_FEATURE_ROLES } from './gcodeFeatureRoles'
import {
  addChangeWork,
  changeWorkSeconds,
  createGcodeChangeTracker,
  gcodeChangeTimes,
  noChangeWork,
  type GcodeChangeWork
} from './gcodeFilamentChanges'
import {
  GCODE_NO_NOZZLE,
  GCODE_NOZZLE_HEADER_KEYS,
  gcodeNozzleExtruder,
  gcodeNozzleLayout,
  resolveGcodeMoveNozzle,
  type GcodeNozzleHeaderKey,
  type GcodeNozzleLayout
} from './gcodeNozzles'
import { packSegmentState, unpackSegmentStates } from './gcodeSegmentState'
// The header time line is a BambuStudio contract shared with the slicer service, which reads the
// same line to report a slice's prepare phase. One parser, so the two cannot drift.
import { parseGcodeDuration } from '@printstream/shared'
import { emptyValueRange, layerTimeValueRange, roundToBin, updateValueRange, type GcodeValueRange } from './gcodeValueRange'

/**
 * Map a `; FEATURE:` name to its `GCODE_FEATURE_COLORS` index.
 *
 * DERIVED from the name table rather than a hand-written switch: the switch was a third structure
 * parallel to the names and the colours, so reordering one entry left it mapping a label to the
 * wrong colour with nothing to fail.
 */
function featureRoleIndex(name: string): number {
  return FEATURE_ROLE_BY_NAME.get(name.trim().toLowerCase()) ?? GCODE_FEATURE_ROLES.other
}

const FEATURE_ROLE_BY_NAME = new Map(GCODE_FEATURE_NAMES.map((label, index) => [label.toLowerCase(), index]))
// The one label the engine writes that has no row of its own: BambuStudio books a floating vertical
// shell as internal solid infill (`GCodeProcessor::set_extrusion_role`). In "Other" it was hidden.
FEATURE_ROLE_BY_NAME.set('floating vertical shell', GCODE_FEATURE_ROLES.internalSolidInfill)


/**
 * Print-time/usage stats accumulated while parsing. Move times are the feedrate-based
 * estimate `distance / F` (no acceleration model), so individual numbers run a little
 * low; the preview normalizes the per-feature PROPORTIONS against the slicer's own
 * total (gcode header / slice_info prediction) when one is available.
 */
export interface GcodeStats {
  /**
   * Estimated seconds per feature role (index into {@link GCODE_FEATURE_NAMES}). Like every time
   * here except {@link prepareSeconds}, it counts only what runs once the first layer has begun.
   */
  featureSeconds: number[]
  /** Estimated seconds spent on non-extruding travel moves (excluding wipes). */
  travelSeconds: number
  /**
   * Estimated seconds of everything before the first layer: the printer's own start routine. It
   * belongs to no layer and no line type, as in BambuStudio (`GCodeProcessor.cpp:2857-2860`).
   */
  prepareSeconds: number
  /**
   * Estimated seconds of pushing filament out in place during a filament change, including the
   * virtual flushes (`;VG1`) newer printers write as comments and the waits that go with them (`SYNC`).
   */
  purgeSeconds: number
  /** Estimated seconds of retracting and feeding back in place, outside filament changes. */
  retractSeconds: number
  /** The slicer's print time without the prepare time (`; model printing time:`), when the header has it. */
  headerModelSeconds: number | null
  /**
   * Seconds the printer spends by itself at the filament changes of each preview layer (length =
   * layerCount): unloading, loading and switching nozzles, by the header's own times. The load before
   * the first layer is part of {@link prepareSeconds}. All zero when the header has no such times.
   */
  layerChangeSeconds: number[]
  /** The slicer's own length in mm per 0-based project filament, from the header; empty when absent. */
  headerFilamentMm: number[]
  /** The slicer's own weight in grams per 0-based project filament, from the header; empty when absent. */
  headerFilamentGrams: number[]
  /**
   * Estimated seconds spent wiping (the `;WIPE_START`/`;WIPE_END` regions).
   *
   * Separate from {@link travelSeconds} because wipes render as their own toggleable path, and a
   * legend row must describe the geometry its swatch draws.
   */
  wipeSeconds: number
  /**
   * Estimated seconds of movement per filament, indexed by 0-based project filament, including
   * purging in place. Time before the first tool change counts for the filament it loads, as in
   * BambuStudio's `get_filaments_time`. Shares of the total, not times to show: see
   * `filamentPrintTime.ts`.
   */
  filamentSeconds: number[]
  /** Sum of the estimated move seconds once the first layer has begun (features + travel + wipe). */
  totalSeconds: number
  /** Slicer's own total estimate parsed from the gcode header, when present. */
  headerTotalSeconds: number | null
  /** Every printed object's label id, ascending. The file's object list carries the same ids. */
  objectLabelIds: number[]
  /**
   * Estimated seconds of motion per preview layer (length = layerCount), travel and purging
   * included, the prepare time and the printer's own load and unload not. The same feedrate
   * estimate as {@link featureSeconds}: `gcodeLayerSeconds` turns it into the times to show.
   */
  layerSeconds: number[]
  /**
   * Filament extruded into the print, in mm of filament, by 0-based project filament and then by
   * feature role. A filament the file never loads has no row.
   */
  filamentFeatureMm: number[][]
  /**
   * Filament pushed out without printing a line, in mm by 0-based project filament: purging and
   * priming, net of the retractions that are fed back. Never negative.
   */
  filamentPurgedMm: number[]
  /** How many times the print swaps one filament for another. */
  filamentChanges: number
  /** Density in g/cm3 by 0-based project filament, from the header; empty when it has none. */
  filamentDensities: number[]
  /** Cross-section of the filament in mm2, for turning a length into a volume. */
  filamentAreaMm2: number
  /** The printer's nozzles as the header lists them, for naming the one a move prints with. */
  nozzleLayout: GcodeNozzleLayout
  /** Total extruded filament length (mm of filament E). */
  filamentMm: number
  /** Highest layer (mm): the printed height. Not the highest extrusion, which can be a start routine purging above the bed. */
  maxZ: number
}

/**
 * The whole-print extent of every metric a range view colours by (#92).
 *
 * Accumulated during the parse and never recomputed afterwards, which is BambuStudio's rule
 * (`BaseRenderer.cpp:1278` walks every move; the layer slider does not call it): a ramp that
 * rescaled per visible layer would make one bead change colour as the user scrubs.
 */
export interface GcodeValueRanges {
  /** Speed in mm/s over EXTRUSION moves only. */
  feedrate: GcodeValueRange
  /**
   * Speed in mm/s over extrusion AND travel moves.
   *
   * Two ranges rather than one because BambuStudio folds travel feedrates into the Speed ramp
   * only while travel is being displayed (`BaseRenderer.cpp:1311`, and the Travel checkbox calls
   * `refresh()` at `:2099`). Travels are much faster than extrusions, so including them
   * compresses every printing speed into the ramp's bottom third; precomputing both means the
   * toggle re-picks a range instead of re-walking the file.
   */
  feedrateWithTravel: GcodeValueRange
  /** Layer height in mm, quantised, excluding custom-G-code extrusions. */
  layerHeight: GcodeValueRange
  /** Line width in mm, quantised, excluding custom-G-code extrusions. */
  lineWidth: GcodeValueRange
  /** Volumetric flow in mm3/s, quantised, ignoring segments too short to measure. */
  volumetric: GcodeValueRange
  /** Part-cooling fan duty as a percentage. */
  fanSpeed: GcodeValueRange
  /** Auxiliary (side) fan duty as a percentage. */
  auxFanSpeed: GcodeValueRange
  /** Nozzle temperature in Celsius. */
  temperature: GcodeValueRange
  /** Estimated seconds per layer, ramped logarithmically. Unscaled, like `GcodeStats.layerSeconds`. */
  layerTime: GcodeValueRange
}

export interface ParsedGcodeLayers {
  /** Number of detected print layers (distinct extrusion Z heights). */
  layerCount: number
  /**
   * Each layer's extrusion Z in mm: the layer's top, matching the `top_z` a layer
   * pause or filament change is stored at (length = layerCount).
   */
  layerZ: number[]
  /** Preview-layer indexes carrying the engine's `; PAUSE_PRINTING` reserved tag, in print order. */
  pauseLayers: number[]
  /** Preview-layer indexes carrying the engine's `; COLOR_CHANGE` reserved tag, in print order. */
  filamentChangeLayers: number[]
  /** Flat extrusion vertex positions [x1,y1,z1,x2,y2,z2,...], ordered by layer. */
  extrusionPositions: Float32Array
  /** Cumulative extrusion vertex count at the END of each layer (length = layerCount). */
  extrusionLayerEnd: number[]
  /** Per-segment extrusion width in mm (length = extrusion segment count). */
  extrusionWidths: Float32Array
  /** Per-segment layer height in mm (length = extrusion segment count). */
  extrusionHeights: Float32Array
  /** Per-segment feature index into `GCODE_FEATURE_COLORS` (length = segment count). */
  extrusionRoles: Uint8Array
  /** Chronological rendered-move id for each extrusion segment. */
  extrusionMoveIds: Uint32Array
  /** Per-segment speed in mm/s (length = segment count). */
  extrusionFeedrates: Float32Array
  /** Per-segment volumetric flow in mm3/s (length = segment count). */
  extrusionVolumetric: Float32Array
  /** Per-segment part-cooling fan duty, 0-100 (length = segment count). */
  extrusionFanSpeeds: Uint8Array
  /** Per-segment auxiliary fan duty, 0-100 (length = segment count). */
  extrusionAuxFanSpeeds: Uint8Array
  /** Per-segment 0-based project filament (length = segment count). */
  extrusionFilaments: Uint8Array
  /** Per-segment nozzle number, or `GCODE_NO_NOZZLE` when the file does not say (length = segment count). */
  extrusionNozzles: Uint8Array
  /** Per-segment nozzle temperature in Celsius (length = segment count). */
  extrusionTemperatures: Uint16Array
  /**
   * Per-segment printed-object label id, or -1 outside any object (length = segment count).
   *
   * From `; start printing object, unique label id: N` / `; stop printing object`. Bambu-flavour G-code carries only
   * the NUMBER, never the object's name, so nothing downstream can name an object from the file
   * alone. Used by the toolpath-conflict check to tell one object's paths from another's.
   */
  extrusionObjectIds: Int32Array
  /** Flat travel-move vertex positions, ordered by layer. */
  travelPositions: Float32Array
  /** Cumulative travel vertex count at the END of each layer (length = layerCount). */
  travelLayerEnd: number[]
  /** Per-travel-segment speed in mm/s (length = travel segment count). */
  travelFeedrates: Float32Array
  /**
   * Per-travel-segment `GcodeTravelKind`: 0 move, 1 extruding, 2 retracting
   * (length = travel segment count).
   */
  travelKinds: Uint8Array
  /** Chronological rendered-move id for each travel segment. */
  travelMoveIds: Uint32Array
  /** Flat wipe-move vertex positions, ordered by layer. */
  wipePositions: Float32Array
  /** Cumulative wipe vertex count at the END of each layer (length = layerCount). */
  wipeLayerEnd: number[]
  /** Chronological rendered-move id for each wipe segment. */
  wipeMoveIds: Uint32Array
  /** Point-marker positions [x,y,z,...], ordered by layer. */
  markerPositions: Float32Array
  /** Per-marker `GcodeMarkerKind` (length = marker count). */
  markerKinds: Uint8Array
  /**
   * Per-marker extrusion width and layer height in mm, CARRIED OVER from the last extruding move.
   *
   * A marker sits on a move that extrudes nothing, so it has no size of its own; BambuStudio
   * scales its diamond by 1.5x the processor's still-current `width`/`height`
   * (`LegacyRenderer.cpp:1230-1233`), which are only recomputed on extrusions.
   */
  markerWidths: Float32Array
  markerHeights: Float32Array
  /** Cumulative marker count at the END of each layer (length = layerCount). */
  markerLayerEnd: number[]
  /** Whole-print extent of each range-view metric. */
  ranges: GcodeValueRanges
  /** Time/usage breakdown accumulated during the parse. */
  stats: GcodeStats
}

const Z_EPSILON = 1e-3
/** Bead width (mm) when the G-code has no LINE_WIDTH comments. */
export const DEFAULT_EXTRUSION_WIDTH = 0.42
/** Bead height (mm) when neither a comment nor the layer spacing says otherwise. */
export const DEFAULT_LAYER_HEIGHT = 0.2
/** Max chord deviation (mm) when tessellating an arc into segments. */
const ARC_CHORD_TOLERANCE = 0.08
/**
 * Max chord length (mm) when tessellating an arc. Sag tolerance alone lets large-radius arcs
 * emit multi-millimetre flat chords: visible straight facets that sit out of phase layer to
 * layer because each loop's seam starts at a different angle. Capping chord length keeps the
 * silhouette round regardless of radius.
 */
const ARC_MAX_CHORD = 1.0
const MAX_ARC_SEGMENTS = 720
/** The highest `T<n>` that names a project filament; BambuStudio reserves 255 and up. */
const MAX_FILAMENT_INDEX = 254

/** Stands for "no filament loaded yet" while parsing; above every real filament index. */
const NO_FILAMENT_YET = 255

/** Header lines with the slicer's own totals, one entry per used filament, and the list of those filaments. */
const FILAMENT_TOTALS_LINE = /^\s*(filament|total filament length \[mm\]|total filament weight \[g\])\s*:\s*([\d.,\s]+)$/i

/** Header lines that say how long the printer takes to change filament: see `gcodeChangeTimes`. */
const CHANGE_TIME_LINE = /^\s*(machine_(?:un)?load_filament_time|machine_switch_extruder_time|ams_filament_(?:un)?load_time_\w+|default_ams_type|handle_hotend_as_extruder)\s*=\s*(-?[\d.]+)\s*$/i

/** A header line listing nozzles: `; extruder_nozzle_slot = 0,1,2`. */
const NOZZLE_HEADER_LINE = new RegExp(`^\\s*(${GCODE_NOZZLE_HEADER_KEYS.join('|')})\\s*=\\s*([\\d,\\s]+)$`, 'i')

/** Filament diameter (mm) assumed until the header's `; filament_diameter:` line is read. */
const DEFAULT_FILAMENT_DIAMETER = 1.75
/**
 * Shortest segment (mm) whose volumetric rate is trusted for the FLOW RANGE
 * (BambuStudio's `VOLUMETRIC_RATE_MIN_SEGMENT_LEN`, `BaseRenderer.cpp:96`).
 *
 * Flow is reverse-computed as `filamentArea * dE/dL` from G-code that prints X/Y to 3 decimals,
 * so the relative error grows as the segment shortens. Below this the value is noise, and one
 * noisy sample would set the legend's maximum for the whole plate. The per-segment value is still
 * stored and coloured (as Studio stores it), it just does not get to define the range.
 */
const VOLUMETRIC_RATE_MIN_SEGMENT_LEN = 0.05
/**
 * Feature role for custom G-code, excluded from the layer-height and line-width ranges.
 *
 * Mirrors BambuStudio's `erCustom` exclusion (`BaseRenderer.cpp:1289-1292`): start/end G-code
 * extrudes at wild widths and heights (priming lines, purge), and letting those define the range
 * pushes every real printing value into one stop of the ramp.
 */
const CUSTOM_FEATURE_ROLE = GCODE_FEATURE_ROLES.custom
/** `erExternalPerimeter` / `erOverhangPerimeter`: the roles a seam run is detected across. */
const OUTER_WALL_ROLE = GCODE_FEATURE_ROLES.outerWall
const OVERHANG_WALL_ROLE = GCODE_FEATURE_ROLES.overhangWall
/**
 * How close (squared mm) an outer-wall run's two ends must be to count as a closed loop, and so
 * to earn a seam marker. BambuStudio's own value, and its own comment calls it arbitrary
 * ("the threshold value = 0.0625f == 0.25 * 0.25 is arbitrary", `GCodeProcessor.cpp:4393`).
 */
const SEAM_CLOSE_DISTANCE_SQUARED = 0.0625
/**
 * The numeric words of an already-split G-code line, keyed by their letter.
 *
 * Only for the low-frequency commands (fan, temperature): the move path stays hand-rolled because
 * it runs for every one of a plate's hundreds of thousands of moves. Letters with no number
 * (Bambu's `M104 S140 A`) are dropped rather than recorded as NaN.
 */
function readWords(tokens: string[]): Record<string, number> {
  const words: Record<string, number> = {}
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!
    const axis = token[0]?.toUpperCase()
    if (!axis) continue
    const value = Number.parseFloat(token.slice(1))
    if (!Number.isNaN(value)) words[axis] = value
  }
  return words
}

/**
 * Spread a header list that has an entry per USED filament over all the project's filaments.
 *
 * `; total filament length [mm] : 39.34,49.28` covers the filaments of `; filament: 1,11`, in that
 * order. Without that line the entries are taken in filament order. Two lists that do not match in
 * length cannot be paired, so neither is used.
 *
 * @param usedIds 1-based project filament ids, or empty when the header does not list them.
 */
function headerTotalsByFilament(totals: readonly number[], usedIds: readonly number[]): number[] {
  if (usedIds.length === 0) return [...totals]
  if (usedIds.length !== totals.length) return []
  const byFilament: number[] = []
  usedIds.forEach((id, index) => { if (id >= 1) byFilament[id - 1] = totals[index]! })
  return Array.from(byFilament, (value) => value ?? 0)
}

/**
 * Parse G-code into per-layer extrusion/travel segments with per-segment width, layer height and
 * feature role. When the slicer emits explicit CHANGE_LAYER markers, those markers own the layer
 * boundaries and pre-marker custom extrusion is folded into Layer 1; otherwise a new layer starts
 * whenever an extruding move occurs at a Z that differs from the current layer's Z (so travel
 * z-hops never create phantom layers).
 * Handles G0/G1 linear moves, G2/G3 arc moves (I/J centre form, interpolated),
 * absolute/relative positioning (G90/G91), absolute/relative extrusion (M82/M83), G92 axis resets,
 * and BambuStudio's `; FEATURE:` / `; LINE_WIDTH:` / `; LAYER_HEIGHT:` annotations.
 */
export function parseGcodeLayers(text: string): ParsedGcodeLayers {
  const lines = text.split('\n')
  // Bambu start G-code can extrude a nozzle-load line several millimetres above the plate. It
  // belongs in Layer 1's preview, but must not become a layer boundary. Only recognize an exact
  // emitted marker so marker text quoted inside the CONFIG block cannot change generic G-code.
  const hasExplicitLayerMarkers = lines.some((line) => /^\s*;\s*(?:CHANGE_LAYER|LAYER_CHANGE)\s*$/i.test(line))
  let explicitLayerMarkerSeen = false
  let x = 0
  let y = 0
  let z = 0
  let e = 0
  let absolutePositions = true
  let absoluteExtrusion = true
  let layer = -1
  let currentLayerZ: number | null = null
  // Latest annotated extrusion attributes (BambuStudio writes them just before the moves they cover).
  let curWidth = 0
  let curHeight = 0
  let curRole = 0
  let sawWidth = false
  let sawHeight = false
  // Time/usage accumulation: current feedrate (mm/min, modal) + per-role tallies.
  let feedrate = 0
  const featureSeconds = new Array<number>(GCODE_FEATURE_NAMES.length).fill(0)
  let travelSeconds = 0
  let wipeSeconds = 0
  const filamentSeconds: number[] = []
  let currentFilament: number | null = null
  let secondsBeforeFirstFilament = 0
  const layerSeconds: number[] = []
  // What the printer does by itself at filament changes: per layer, and before the first one.
  const changeTracker = createGcodeChangeTracker()
  const layerChangeWork: Array<GcodeChangeWork | undefined> = []
  const prepareChangeWork = noChangeWork()
  const changeTimeHeader: Record<string, number> = {}
  let hotendsActAsExtruders = false
  let prepareSeconds = 0
  let purgeSeconds = 0
  let retractSeconds = 0
  let headerModelSeconds: number | null = null
  let usedFilamentIds: number[] = []
  let headerFilamentMm: number[] = []
  let headerFilamentGrams: number[] = []
  // Between `M620 S<n>A` and `M621` the printer is changing filament: what it pushes out in place
  // there is purge, anywhere else a retraction being fed back.
  let changingFilament = false
  // Inside `; VFLUSH_START` / `; VFLUSH_END` the purge is written as `;VG1` comments.
  let virtualFlush = false
  // A nozzle announced by `; NOZZLE_CHANGE_START`, waiting for the tool change that puts it to use.
  let announcedNozzle = -1
  // Filament used per filament and feature. Indexed by filament, with `NO_FILAMENT_YET` holding
  // what is extruded before the first tool change until the end says whose it was. The current
  // filament's row is cached because this is touched on every extruding move.
  const featureMmByFilament: Array<Float64Array | undefined> = []
  const otherMmByFilament = new Float64Array(NO_FILAMENT_YET + 1)
  const usageRowFor = (filament: number): Float64Array =>
    (featureMmByFilament[filament] ??= new Float64Array(GCODE_FEATURE_NAMES.length))
  let filamentKey = NO_FILAMENT_YET
  let usageRow = usageRowFor(filamentKey)
  let filamentChanges = 0
  let filamentDensities: number[] = []
  // Which nozzle prints, on a printer with several. See `gcodeNozzles.ts`.
  const nozzleHeader: Partial<Record<GcodeNozzleHeaderKey, number[]>> = {}
  let nozzleLayout = gcodeNozzleLayout(nozzleHeader)
  let namedNozzle = -1
  let currentNozzle = GCODE_NO_NOZZLE
  let filamentMm = 0
  let headerTotalSeconds: number | null = null
  // Machine state the range views colour by. Modal like the feedrate: an M106/M104 holds until
  // the next one, so every segment emitted between them carries the same value.
  let fanPercent = 0
  let auxFanPercent = 0
  let nozzleTemperature = 0
  let filamentArea = Math.PI * (DEFAULT_FILAMENT_DIAMETER / 2) ** 2
  // Per-MOVE derivatives, set before the emit loop so an arc's sub-segments all inherit them
  // (equal sub-chords, so the move's rate is each sub-segment's rate).
  let curFeedrateMmS = 0
  let curMm3PerMm = 0
  const ranges: GcodeValueRanges = {
    feedrate: emptyValueRange(),
    feedrateWithTravel: emptyValueRange(),
    layerHeight: emptyValueRange(),
    lineWidth: emptyValueRange(),
    volumetric: emptyValueRange(),
    fanSpeed: emptyValueRange(),
    auxFanSpeed: emptyValueRange(),
    temperature: emptyValueRange(),
    layerTime: layerTimeValueRange([])
  }

  const extrusionLayers: number[][] = []
  const layerZ: number[] = []
  const pauseLayers: number[] = []
  const filamentChangeLayers: number[] = []
  const pendingLayerEvents: Array<'pause' | 'filamentChange'> = []
  const widthLayers: number[][] = []
  const heightLayers: number[][] = []
  const roleLayers: number[][] = []
  const extrusionMoveIdLayers: number[][] = []
  const feedrateLayers: number[][] = []
  const volumetricLayers: number[][] = []
  /** Both fans, the filament and the nozzle, packed: see `gcodeSegmentState.ts`. */
  const stateLayers: number[][] = []
  const temperatureLayers: number[][] = []
  const travelLayers: number[][] = []
  const travelFeedrateLayers: number[][] = []
  const travelKindLayers: number[][] = []
  const travelMoveIdLayers: number[][] = []
  const wipeLayers: number[][] = []
  const wipeMoveIdLayers: number[][] = []
  const markerLayers: number[][] = []
  const markerKindLayers: number[][] = []
  const markerWidthLayers: number[][] = []
  const markerHeightLayers: number[][] = []
  // Wipe is a comment-delimited REGION, not a property of a move: between `;WIPE_START` and
  // `;WIPE_END` every move is a wipe whatever its E sign or XY motion, because BambuStudio tests
  // `m_wiping` first in its move classifier (`GCodeProcessor.cpp:4050`).
  let wiping = false
  // Seam detection state, porting `SeamsDetector` (`GCodeProcessor.hpp:1002-1021`). A seam is not
  // annotated anywhere in the G-code: it is derived from an outer-wall run that closes on itself.
  let seamFirstVertex: { x: number; y: number; z: number } | null = null
  /** The printed object currently being emitted, or -1 between objects. */
  let currentObjectId = -1
  const objectIdLayers: number[][] = []
  // One id space across every rendered path kind. The move scrubber merges these ids according
  // to the currently visible kinds, preserving the order in which the printer executes them.
  let nextMoveId = 0

  /** Charge time to the loaded filament, holding it until one is loaded. */
  const addFilamentSeconds = (seconds: number) => {
    if (currentFilament === null) {
      secondsBeforeFirstFilament += seconds
      return
    }
    filamentSeconds[currentFilament] = (filamentSeconds[currentFilament] ?? 0) + seconds + secondsBeforeFirstFilament
    secondsBeforeFirstFilament = 0
  }

  /**
   * Whether the print proper has not begun: before the first layer marker, or without markers before
   * the first printed line. Time spent here is the printer's start routine and belongs to no layer.
   */
  const preparing = () => (hasExplicitLayerMarkers ? !explicitLayerMarkerSeen : layer < 0)

  /** Charge time to the layer being printed. Callers keep the prepare time out. */
  const addLayerSeconds = (seconds: number) => {
    const index = layer < 0 ? 0 : layer
    layerSeconds[index] = (layerSeconds[index] ?? 0) + seconds
  }

  /** Charge time spent without moving, as purging or as retraction. */
  const addInPlaceSeconds = (seconds: number, isPurge: boolean) => {
    addFilamentSeconds(seconds)
    if (preparing()) { prepareSeconds += seconds; return }
    if (isPurge) purgeSeconds += seconds
    else retractSeconds += seconds
    addLayerSeconds(seconds)
  }

  /** Time filament pushed or pulled in place, real or virtual: purge during a filament change, retraction otherwise. */
  const addInPlaceExtrusion = (deltaE: number, feedrateMmMin: number) => {
    if (feedrateMmMin > 0) addInPlaceSeconds(Math.abs(deltaE) / (feedrateMmMin / 60), changingFilament)
  }

  /** Note what the printer does by itself to print with a filament on the nozzle just resolved. */
  const recordChangeWork = (filament: number) => {
    // A header that does not list the nozzle still says which extruder the filament is on.
    const extruder = gcodeNozzleExtruder(nozzleLayout, currentNozzle) ?? filamentExtruders[filament] ?? 0
    const work = changeTracker.change(filament, currentNozzle, extruder, hotendsActAsExtruders)
    const index = layer < 0 ? 0 : layer
    addChangeWork(preparing() ? prepareChangeWork : layerChangeWork[index] ??= noChangeWork(), work)
  }

  /**
   * Load a filament, as `T<n>` and `M1020 S<n>` do. Mirrors BambuStudio's `process_filament_change`
   * (`GCodeProcessor.cpp:6130-6159`): the same filament again without a nozzle changes nothing, and
   * a change that names no nozzle forgets the one named before, so the header's map decides.
   *
   * @param nozzle The `H` word: the nozzle to print with, or undefined / negative for none named.
   */
  const loadFilament = (filament: number, nozzle: number | undefined) => {
    const namesNozzle = nozzle !== undefined && nozzle >= 0
    if (filament === currentFilament && !namesNozzle) return
    if (currentFilament !== null && filament !== currentFilament) filamentChanges += 1
    currentFilament = filament
    filamentKey = filament
    usageRow = usageRowFor(filament)
    // The nozzle the change itself names wins, then the one announced for it, then the header's map.
    namedNozzle = namesNozzle ? Math.trunc(nozzle) : announcedNozzle
    announcedNozzle = -1
    currentNozzle = resolveGcodeMoveNozzle(nozzleLayout, namedNozzle, currentFilament)
    recordChangeWork(filament)
    nozzleTemperature = filamentTemperatures.get(filament) ?? nozzleTemperature
  }

  const ensureLayer = (index: number) => {
    while (extrusionLayers.length <= index) {
      extrusionLayers.push([]); widthLayers.push([]); heightLayers.push([]); roleLayers.push([])
      feedrateLayers.push([]); volumetricLayers.push([]); stateLayers.push([]); temperatureLayers.push([])
      extrusionMoveIdLayers.push([])
      objectIdLayers.push([])
    }
    while (travelLayers.length <= index) {
      travelLayers.push([]); travelFeedrateLayers.push([]); travelKindLayers.push([]); travelMoveIdLayers.push([])
      wipeLayers.push([]); wipeMoveIdLayers.push([]); markerLayers.push([]); markerKindLayers.push([])
      markerWidthLayers.push([]); markerHeightLayers.push([])
    }
  }

  // Advance to a new layer when an extruding MOVE's target Z changes: called ONCE per move
  // (not per interpolated arc sub-segment), so a Z-changing arc is one layer, not hundreds.
  const advanceLayerForZ = (targetZ: number) => {
    if (hasExplicitLayerMarkers) {
      // Custom startup extrusion is provisionally assigned to the first layer. Its machine Z is
      // not the print layer's Z, so the first extrusion after CHANGE_LAYER supplies the readout.
      if (layer < 0) layer = 0
      if (explicitLayerMarkerSeen && layerZ[layer] === undefined) layerZ[layer] = targetZ
      return
    }
    if (currentLayerZ === null || Math.abs(targetZ - currentLayerZ) > Z_EPSILON) {
      layer += 1
      currentLayerZ = targetZ
      layerZ[layer] = targetZ
    }
  }

  /** Record one extrusion segment on the current layer, tagged with the active attributes. */
  const emitExtrusion = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    if (layer < 0) advanceLayerForZ(bz) // safety: first extrusion before any layer was opened
    ensureLayer(layer)
    // Custom layer G-code is emitted before that layer's first extrusion. Resolve its reserved
    // tag only now, after the extrusion-based parser has established the true preview-layer index.
    // This keeps sequential prints correct when their Z heights restart for the next object.
    if (pendingLayerEvents.length > 0) {
      for (const event of pendingLayerEvents) {
        if (event === 'pause') pauseLayers.push(layer)
        else filamentChangeLayers.push(layer)
      }
      pendingLayerEvents.length = 0
    }
    const width = curWidth > 0 ? curWidth : DEFAULT_EXTRUSION_WIDTH
    const height = curHeight > 0 ? curHeight : 0
    extrusionLayers[layer]!.push(ax, ay, az, bx, by, bz)
    widthLayers[layer]!.push(width)
    heightLayers[layer]!.push(height)
    roleLayers[layer]!.push(curRole)
    extrusionMoveIdLayers[layer]!.push(nextMoveId++)
    objectIdLayers[layer]!.push(currentObjectId)
    const volumetric = curFeedrateMmS * curMm3PerMm
    feedrateLayers[layer]!.push(curFeedrateMmS)
    volumetricLayers[layer]!.push(volumetric)
    stateLayers[layer]!.push(packSegmentState(fanPercent, auxFanPercent, currentFilament ?? NO_FILAMENT_YET, currentNozzle))
    temperatureLayers[layer]!.push(nozzleTemperature)

    // Ranges are accumulated HERE rather than per G-code move so an arc contributes the same
    // samples its sub-segments render with, which is also what BambuStudio's processor does
    // (it emits one MoveVertex per interpolated arc point).
    // Layer height is deliberately NOT accumulated here: an unannotated segment is 0 at this
    // point and only gets its real value from the backfill below, so the range is taken over the
    // FINAL heights once that has run. Width has no such second pass (it defaults at emit).
    if (curRole !== CUSTOM_FEATURE_ROLE) updateValueRange(ranges.lineWidth, roundToBin(width))
    if (curFeedrateMmS > 0) {
      updateValueRange(ranges.feedrate, curFeedrateMmS)
      updateValueRange(ranges.feedrateWithTravel, curFeedrateMmS)
    }
    updateValueRange(ranges.fanSpeed, fanPercent)
    updateValueRange(ranges.auxFanSpeed, auxFanPercent)
    if (nozzleTemperature > 0) updateValueRange(ranges.temperature, nozzleTemperature)
    if (volumetric > 0 && Math.hypot(bx - ax, by - ay, bz - az) >= VOLUMETRIC_RATE_MIN_SEGMENT_LEN) {
      updateValueRange(ranges.volumetric, roundToBin(volumetric))
    }
  }

  /** Temperature last asked for per filament, because a printer heats the next nozzle while another prints. */
  const filamentTemperatures = new Map<number, number>()
  /** The extruder each filament prints on, and each extruder's number in temperature commands. */
  let filamentExtruders: number[] = []
  let physicalExtruders: number[] = []

  /**
   * Apply a temperature command. One aimed at another filament (`I`) or another extruder (`T`) only
   * pre-heats or cools that nozzle, so the moves being printed keep the temperature they have.
   */
  const setNozzleTemperature = (value: number, target: { filament?: number; physicalExtruder?: number }) => {
    if (target.filament !== undefined) {
      filamentTemperatures.set(target.filament, value)
    } else if (target.physicalExtruder !== undefined && filamentExtruders.length > 0) {
      const extruder = physicalExtruders.indexOf(target.physicalExtruder)
      filamentExtruders.forEach((entry, filament) => {
        if (entry === extruder) filamentTemperatures.set(filament, value)
      })
    } else {
      nozzleTemperature = value
      if (currentFilament != null) filamentTemperatures.set(currentFilament, value)
      return
    }
    if (currentFilament != null) nozzleTemperature = filamentTemperatures.get(currentFilament) ?? nozzleTemperature
  }

  const emitTravel = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, kind: number) => {
    if (layer < 0) return
    ensureLayer(layer)
    travelLayers[layer]!.push(ax, ay, az, bx, by, bz)
    travelFeedrateLayers[layer]!.push(curFeedrateMmS)
    travelKindLayers[layer]!.push(kind)
    travelMoveIdLayers[layer]!.push(nextMoveId++)
    // Travel speeds join the Speed ramp only in the range that includes them: see
    // `GcodeValueRanges.feedrateWithTravel` for why both are kept.
    if (curFeedrateMmS > 0) updateValueRange(ranges.feedrateWithTravel, curFeedrateMmS)
  }

  const emitWipe = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    if (layer < 0) return
    ensureLayer(layer)
    wipeLayers[layer]!.push(ax, ay, az, bx, by, bz)
    wipeMoveIdLayers[layer]!.push(nextMoveId++)
  }

  /** Record a point marker at the head's current position, sized by the last extrusion. */
  const emitMarker = (px: number, py: number, pz: number, kind: number) => {
    if (layer < 0) return
    ensureLayer(layer)
    markerLayers[layer]!.push(px, py, pz)
    markerKindLayers[layer]!.push(kind)
    markerWidthLayers[layer]!.push(curWidth > 0 ? curWidth : DEFAULT_EXTRUSION_WIDTH)
    markerHeightLayers[layer]!.push(curHeight > 0 ? curHeight : DEFAULT_LAYER_HEIGHT)
  }

  for (const rawLine of lines) {
    const semi = rawLine.indexOf(';')
    if (semi >= 0) {
      const comment = rawLine.slice(semi + 1)
      const reservedTag = comment.trim().toUpperCase()
      if (reservedTag === 'CHANGE_LAYER' || reservedTag === 'LAYER_CHANGE') {
        if (explicitLayerMarkerSeen) layer += 1
        else if (layer < 0) layer = 0
        explicitLayerMarkerSeen = true
        currentLayerZ = null
      }
      // Exact whole-comment matches avoid the config block, which quotes these strings inside
      // values on every file whether or not the plate contains a custom layer event.
      if (reservedTag === 'PAUSE_PRINTING' || reservedTag === 'PAUSE_PRINT') pendingLayerEvents.push('pause')
      else if (reservedTag === 'COLOR_CHANGE') pendingLayerEvents.push('filamentChange')
      // `; NOZZLE_CHANGE_START OF0 NF1 ON1 NN0` announces that filament NF will print on nozzle NN.
      // BambuStudio switches the nozzle at this comment (`GCodeProcessor.cpp:3515-3528`), which
      // names the NEW nozzle for the prime-tower lines the OLD filament still prints before the
      // tool change. Here the nozzle changes when the filament does, so a move is always named
      // after the nozzle that physically prints it. Only when the comment keeps the loaded filament
      // (a hotend swap with no tool change) does it take effect at once.
      // The config block never starts a comment with this tag.
      if (reservedTag.startsWith('NOZZLE_CHANGE_')) {
        const announced = /^NOZZLE_CHANGE_(?:START|END)\b.*?NF(\d+).*?NN(\d+)/.exec(reservedTag)
        if (announced) {
          const nozzle = Number.parseInt(announced[2]!, 10)
          if (Number.parseInt(announced[1]!, 10) === currentFilament) {
            namedNozzle = nozzle
            currentNozzle = resolveGcodeMoveNozzle(nozzleLayout, namedNozzle, currentFilament)
          } else {
            announcedNozzle = nozzle
          }
        }
      }
      // What newer printers push out by themselves is written as comments: `;VG1 E41.5 F300`.
      // BambuStudio counts the time of every one, but as filament used only those between
      // `; VFLUSH_START` and `; VFLUSH_END` (`GCodeProcessor.cpp:4591-4740`); the rest pull back and
      // feed again. The tags are matched whole and `VG1` at the start, so the copy of the
      // filament-change G-code quoted in the config block counts for nothing.
      if (reservedTag === 'VFLUSH_START') virtualFlush = true
      else if (reservedTag === 'VFLUSH_END') virtualFlush = false
      else if (reservedTag.startsWith('VG1 ')) {
        const words = readWords(reservedTag.split(/\s+/))
        const pushed = words.E ?? 0
        if (virtualFlush && pushed > 0) otherMmByFilament[filamentKey] = otherMmByFilament[filamentKey]! + pushed
        addInPlaceExtrusion(pushed, words.F ?? feedrate)
      }
      const feature = /^\s*FEATURE:\s*(.+?)\s*$/i.exec(comment)
      if (feature) curRole = featureRoleIndex(feature[1]!)
      // Bambu emits these unspaced (`;WIPE_START`), but the reserved tag it matches carries a
      // leading space, so accept either rather than depending on the writer's spacing.
      if (/^\s*WIPE_START\b/i.test(comment)) wiping = true
      else if (/^\s*WIPE_END\b/i.test(comment)) wiping = false
      // Which printed object the following moves belong to: the start and stop comments, as
      // BambuStudio's processor reads them. NOT `M624`/`M625`: a timelapse photo taken in the
      // middle of an object is wrapped in a pair of its own ("object ids of layer N"), and its
      // `M625` would end an object that goes on printing.
      const objectStart = /^\s*start printing object, unique label id:\s*(-?\d+)/i.exec(comment)
      if (objectStart) currentObjectId = Number.parseInt(objectStart[1]!, 10)
      else if (/^\s*stop printing object\b/i.test(comment)) currentObjectId = -1
      const width = /^\s*LINE_WIDTH:\s*([0-9.]+)/i.exec(comment)
      if (width) { curWidth = Number.parseFloat(width[1]!); sawWidth = true }
      const height = /^\s*LAYER_HEIGHT:\s*([0-9.]+)/i.exec(comment)
      if (height) { curHeight = Number.parseFloat(height[1]!); sawHeight = true }
      // The slicer's own total ("; total estimated time: 1h 2m 3s" / "; estimated
      // printing time (normal mode) = ..."): authoritative when present. Bambu puts
      // it mid-comment after the model time, so the match is not anchored.
      if (headerTotalSeconds === null) {
        const total = /(?:total estimated time|estimated printing time(?:\s*\([^)]*\))?)\s*[:=]\s*([0-9dhms\s]+)/i.exec(comment)
        if (total) headerTotalSeconds = parseGcodeDuration(total[1]!)
        // The same line starts with the time without the printer's start routine.
        const model = /^\s*model printing time\s*:\s*([0-9dhms\s]+)/i.exec(comment)
        if (model) headerModelSeconds = parseGcodeDuration(model[1]!)
      }
      const changeTime = CHANGE_TIME_LINE.exec(comment)
      if (changeTime) {
        const key = changeTime[1]!.toLowerCase()
        const value = Number.parseFloat(changeTime[2]!) || 0
        if (key === 'handle_hotend_as_extruder') hotendsActAsExtruders = value === 1
        else changeTimeHeader[key] = value
      }
      const filamentTotals = FILAMENT_TOTALS_LINE.exec(comment)
      if (filamentTotals) {
        const key = filamentTotals[1]!.toLowerCase()
        const values = filamentTotals[2]!.split(',').map((value) => Number.parseFloat(value) || 0)
        if (key === 'filament') usedFilamentIds = values
        else if (key.startsWith('total filament length')) headerFilamentMm = values
        else headerFilamentGrams = values
      }
      // Volumetric flow is reverse-computed as filamentArea * dE/dL, so it needs the filament's
      // cross-section. Bambu writes `; filament_diameter: 1.75,1.75` in the HEADER (one entry per
      // slot), ahead of every move, so a streaming parse can still use it; the slots are in
      // practice always equal, and a per-slot area would need the tool assignment we do not track.
      const extruderMap = /^\s*(filament_map|physical_extruder_map)\s*=\s*([\d,\s]+)$/i.exec(comment)
      if (extruderMap) {
        const values = extruderMap[2]!.split(',').map(Number)
        if (extruderMap[1]!.toLowerCase() === 'filament_map') filamentExtruders = values.map((value) => value - 1)
        else physicalExtruders = values
      }
      const diameter = /^\s*filament_diameter\s*[:=]\s*([0-9.]+)/i.exec(comment)
      if (diameter) {
        const value = Number.parseFloat(diameter[1]!)
        if (value > 0) filamentArea = Math.PI * (value / 2) ** 2
      }
      const density = /^\s*filament_density\s*[:=]\s*([\d.,\s]+)$/i.exec(comment)
      if (density) filamentDensities = density[1]!.split(',').map((value) => Number.parseFloat(value) || 0)
      const nozzleKey = NOZZLE_HEADER_LINE.exec(comment)
      if (nozzleKey) {
        nozzleHeader[nozzleKey[1]!.toLowerCase() as GcodeNozzleHeaderKey] = nozzleKey[2]!.split(',').map(Number)
        nozzleLayout = gcodeNozzleLayout(nozzleHeader)
        currentNozzle = resolveGcodeMoveNozzle(nozzleLayout, namedNozzle, currentFilament)
      }
    }
    const line = (semi >= 0 ? rawLine.slice(0, semi) : rawLine).trim()
    if (!line) continue
    const tokens = line.split(/\s+/)
    const command = tokens[0]!.toUpperCase()

    if (command === 'G90') { absolutePositions = true; continue }
    if (command === 'G91') { absolutePositions = false; continue }
    if (command === 'M82') { absoluteExtrusion = true; continue }
    if (command === 'M83') { absoluteExtrusion = false; continue }
    // `M620 S<n>A` opens a filament change and `M621 S<n>A` closes it. Other M620 forms configure it.
    if (command === 'M620') { if (/^S\d/i.test(tokens[1] ?? '')) changingFilament = true; continue }
    if (command === 'M621') { changingFilament = false; continue }
    // `SYNC T<seconds>` waits while the printer flushes, unless its `R` word says otherwise
    // (`GCodeProcessor::process_SYNC`).
    if (command === 'SYNC') {
      const words = readWords(tokens)
      if (words.R === undefined || words.R === 1) addInPlaceSeconds(Math.max(0, words.T ?? 0), true)
      continue
    }
    // `T<n>` loads project filament n. Higher numbers (T255, T1000) are machine commands, not filaments.
    // An `H<n>` word names the nozzle to print it with; Bambu writes `H-1` for "not named".
    const tool = /^T(\d+)$/.exec(command)
    if (tool) {
      const filament = Number.parseInt(tool[1]!, 10)
      if (filament <= MAX_FILAMENT_INDEX) loadFilament(filament, tokens.length > 1 ? readWords(tokens).H : undefined)
      continue
    }
    // `M1020 S<n>` is the same change written as a machine command (`GCodeProcessor.cpp:5991`).
    if (command === 'M1020') {
      const words = readWords(tokens)
      if (words.S !== undefined && words.S >= 0 && words.S <= MAX_FILAMENT_INDEX) loadFilament(Math.trunc(words.S), words.H)
      continue
    }
    // Fan and temperature are modal machine state, tracked so the Fan speed and Temperature
    // views have something per segment to colour by. Only the PART-COOLING fan counts: Bambu
    // addresses it as `M106` or `M106 P1`, while P2 and P10 are the auxiliary/side fans and P3 the
    // chamber fan, which is BambuStudio's own split (`MoveVertex::fan_speed` vs
    // `additional_fan_speed`, where the last of the two side fans written wins).
    // Reading every M106 into one number made a chamber fan look like part cooling.
    if (command === 'M106' || command === 'M107') {
      const words = readWords(tokens)
      const port = words.P
      // Duty is 0-255 on the wire and a percentage everywhere a user sees it. Without one the fan
      // runs at full speed.
      const percent = command === 'M107' ? 0 : Math.round(Math.min(255, Math.max(0, words.S ?? 255)) / 2.55)
      if (port === undefined || port === 1) fanPercent = percent
      else if (port === 2 || port === 10) auxFanPercent = percent
      continue
    }
    if (command === 'M104' || command === 'M109') {
      const words = readWords(tokens)
      if (words.S !== undefined && words.S > 0) {
        setNozzleTemperature(Math.round(words.S), { filament: words.I, physicalExtruder: words.T })
      }
      continue
    }
    if (command === 'G92') {
      for (const token of tokens.slice(1)) {
        const axis = token[0]?.toUpperCase()
        const value = Number.parseFloat(token.slice(1))
        if (Number.isNaN(value)) continue
        if (axis === 'X') x = value
        else if (axis === 'Y') y = value
        else if (axis === 'Z') z = value
        else if (axis === 'E') e = value
      }
      continue
    }

    const isArc = command === 'G2' || command === 'G3'
    if (command !== 'G0' && command !== 'G1' && !isArc) continue

    const prevX = x, prevY = y, prevZ = z
    let deltaE = 0
    let movesXY = false
    let iOff = 0, jOff = 0
    for (const token of tokens.slice(1)) {
      const axis = token[0]?.toUpperCase()
      const value = Number.parseFloat(token.slice(1))
      if (Number.isNaN(value)) continue
      if (axis === 'X') { x = absolutePositions ? value : x + value; movesXY = true }
      else if (axis === 'Y') { y = absolutePositions ? value : y + value; movesXY = true }
      else if (axis === 'Z') { z = absolutePositions ? value : z + value }
      else if (axis === 'I') iOff = value
      else if (axis === 'J') jOff = value
      else if (axis === 'F') { if (value > 0) feedrate = value }
      else if (axis === 'E') {
        const next = absoluteExtrusion ? value : e + value
        deltaE = next - e
        e = next
      }
    }
    const extruding = deltaE > 1e-6 && movesXY && !wiping
    // Filament use. What prints a line counts for its feature; everything else (purging, priming,
    // retracting and feeding back) is summed with its sign, so only what really left the nozzle stays.
    if (extruding) usageRow[curRole] = usageRow[curRole]! + deltaE
    else if (deltaE !== 0) otherMmByFilament[filamentKey] = otherMmByFilament[filamentKey]! + deltaE

    // BambuStudio's move classifier (`GCodeProcessor.cpp:4047-4064`), which decides both what is
    // DRAWN and what earns a point marker. Wipe wins over everything, then the sign of E:
    // a negative-E move that also moves is a travel, one that does not is a Retract; a positive-E
    // move with no XY is an Unretract only if Z is also still (a Z-hop makes it a travel).
    const movesZ = prevZ !== z
    const isRetract = !wiping && deltaE < -1e-6 && !movesXY && !movesZ
    const isUnretract = !wiping && deltaE > 1e-6 && !movesXY && !movesZ

    // Seam detection, ported from `GCodeProcessor.cpp:4365-4407`. Note `prevX/prevY/prevZ` is
    // this move's START, which is exactly what Studio reads as `m_result.moves.back().position`
    // (the previous stored move's end) -- using this move's own endpoint instead puts every seam
    // one segment along the wall.
    const isOuterWall = extruding && curRole === OUTER_WALL_ROLE
    const continuesWall = extruding && (curRole === OUTER_WALL_ROLE || curRole === OVERHANG_WALL_ROLE)
    // The first vertex IS the state. Studio keeps `activate()` and `set_first_vertex()` separable
    // and so needs a flag as well, but this port arms and anchors in the same statement and clears
    // both together, so a second variable could only ever agree with this one, and the branch that
    // anchored an already-active run was unreachable.
    if (seamFirstVertex) {
      if (!continuesWall) {
        const dx = prevX - seamFirstVertex.x, dy = prevY - seamFirstVertex.y, dz = prevZ - seamFirstVertex.z
        // Studio's own arbitrary threshold: the run's ends within 0.25mm means it closed a loop.
        if (dx * dx + dy * dy + dz * dz < SEAM_CLOSE_DISTANCE_SQUARED) {
          emitMarker(0.5 * (prevX + seamFirstVertex.x), 0.5 * (prevY + seamFirstVertex.y), 0.5 * (prevZ + seamFirstVertex.z), 2)
        }
        seamFirstVertex = null
      }
    } else if (isOuterWall) {
      seamFirstVertex = { x: prevX, y: prevY, z: prevZ }
    }

    // Purging and retracting happen without motion, so the move times below never see them.
    if (!movesXY && !movesZ && deltaE !== 0) addInPlaceExtrusion(deltaE, feedrate)
    if (isRetract) { emitMarker(x, y, z, 0); continue }
    if (isUnretract) { emitMarker(x, y, z, 1); continue }
    if (!movesXY && !movesZ) continue
    // Stats: feedrate-based move time + per-feature filament usage. Arc length uses the
    // true sweep (computed below for rendering too, but cheap to redo here for clarity).
    let distance = Math.hypot(x - prevX, y - prevY, z - prevZ)
    {
      if (isArc && (iOff !== 0 || jOff !== 0)) {
        const cx = prevX + iOff, cy = prevY + jOff
        const radius = Math.hypot(prevX - cx, prevY - cy)
        if (radius > 1e-4) {
          let sweep = Math.atan2(y - cy, x - cx) - Math.atan2(prevY - cy, prevX - cx)
          if (command === 'G2' && sweep >= 0) sweep -= 2 * Math.PI
          if (command === 'G3' && sweep <= 0) sweep += 2 * Math.PI
          distance = Math.abs(sweep) * radius
        }
      }
      // Open the move's layer BEFORE timing it. Without layer markers a layer begins with its first
      // printed line, and timing that line first charged it to the layer below, which left a
      // one-line top layer with no time at all.
      if (extruding) advanceLayerForZ(z)
      if (feedrate > 0 && distance > 0) {
        const seconds = distance / (feedrate / 60)
        addFilamentSeconds(seconds)
        if (preparing()) {
          prepareSeconds += seconds
        } else {
          // Wipe time is tallied apart from travel, because the legend's Travel row has to describe
          // the travel the legend's Travel swatch actually draws, and wipes are now their own bucket.
          if (extruding) featureSeconds[curRole] = (featureSeconds[curRole] ?? 0) + seconds
          else if (wiping) wipeSeconds += seconds
          else travelSeconds += seconds
          addLayerSeconds(seconds)
        }
      }
      if (extruding) {
        filamentMm += deltaE
      }
    }
    // Per-move derivatives the emitters stamp onto every segment they produce. Flow mirrors
    // BambuStudio's `MoveVertex::volumetric_rate() = feedrate * mm3_per_mm`
    // (`GCodeProcessor.hpp:231`), with `mm3_per_mm` reverse-computed from the G-code the same way
    // its processor does: filament cross-section times filament consumed per mm travelled.
    // An arc's sub-chords are equal length, so the whole move's rate IS each sub-segment's rate.
    curFeedrateMmS = feedrate / 60
    curMm3PerMm = distance > 0 && deltaE > 0 ? (deltaE / distance) * filamentArea : 0
    // Which of the three travel colours this move takes, from the SIGN of its E delta
    // (`LegacyRenderer.cpp:1788-1792`). Exactly zero is a plain move. The Retract colour is
    // reachable only on a NON-wiping travel that also retracts: a pure retract has no XY motion so
    // never becomes a drawn segment, and a wipe is routed to `emitWipe` below, which paints one
    // flat colour and takes no kind at all.
    const travelKind = deltaE < 0 ? 2 : deltaE > 0 ? 1 : 0
    if (isArc && (iOff !== 0 || jOff !== 0)) {
      // Interpolate the arc about its centre (cx,cy) = start + (I,J). Z lerps across the sweep.
      const cx = prevX + iOff, cy = prevY + jOff
      const radius = Math.hypot(prevX - cx, prevY - cy)
      if (radius > 1e-4) {
        const a0 = Math.atan2(prevY - cy, prevX - cx)
        let sweep = Math.atan2(y - cy, x - cx) - a0
        const clockwise = command === 'G2'
        if (clockwise && sweep >= 0) sweep -= 2 * Math.PI
        if (!clockwise && sweep <= 0) sweep += 2 * Math.PI
        const dThetaSag = 2 * Math.acos(Math.max(-1, 1 - ARC_CHORD_TOLERANCE / radius))
        const dThetaMax = Math.min(dThetaSag, ARC_MAX_CHORD / radius)
        const steps = Math.min(MAX_ARC_SEGMENTS, Math.max(1, Math.ceil(Math.abs(sweep) / Math.max(dThetaMax, 1e-3))))
        if (extruding) advanceLayerForZ(z) // one layer for the whole arc, keyed off its target Z
        let px = prevX, py = prevY, pz = prevZ
        for (let k = 1; k <= steps; k++) {
          const t = k / steps
          const ang = a0 + sweep * t
          const nx = cx + radius * Math.cos(ang)
          const ny = cy + radius * Math.sin(ang)
          const nz = prevZ + (z - prevZ) * t
          if (extruding) emitExtrusion(px, py, pz, nx, ny, nz)
          else if (wiping) emitWipe(px, py, pz, nx, ny, nz)
          else emitTravel(px, py, pz, nx, ny, nz, travelKind)
          px = nx; py = ny; pz = nz
        }
        continue
      }
    }

    if (extruding) { advanceLayerForZ(z); emitExtrusion(prevX, prevY, prevZ, x, y, z) }
    else if (wiping) emitWipe(prevX, prevY, prevZ, x, y, z)
    else if (movesXY) emitTravel(prevX, prevY, prevZ, x, y, z, travelKind)
  }

  const layerCount = extrusionLayers.length
  // Both helpers empty the lists they have copied: on a large file the per-layer lists are most of
  // the memory in use, and holding all of them until the last copy is made is what sets the peak.
  const flattenPositions = (layers: number[][]): { positions: Float32Array; layerEnd: number[] } => {
    const layerEnd: number[] = []
    let total = 0
    for (const layerPositions of layers) { total += layerPositions.length / 3; layerEnd.push(total) }
    const positions = new Float32Array(total * 3)
    let offset = 0
    for (const layerPositions of layers) { positions.set(layerPositions, offset); offset += layerPositions.length }
    layers.length = 0
    return { positions, layerEnd }
  }
  const flattenScalar = <T extends Float32Array | Uint8Array | Uint16Array | Uint32Array | Int32Array>(
    layers: number[][],
    TypedArray: { new (length: number): T }
  ): T => {
    let total = 0
    for (const l of layers) total += l.length
    const out = new TypedArray(total)
    let offset = 0
    for (const l of layers) { out.set(l, offset); offset += l.length }
    layers.length = 0
    return out
  }

  const extrusion = flattenPositions(extrusionLayers)
  const travel = flattenPositions(travelLayers)
  const wipe = flattenPositions(wipeLayers)
  // Markers are single POINTS (3 floats each), not segments, so their per-layer ends count
  // markers rather than vertices; `flattenPositions` counts in vertices and suits both.
  const markers = flattenPositions(markerLayers)
  const heights = flattenScalar(heightLayers, Float32Array)
  // Fill in any unannotated layer heights from the Z spacing between layers (older/non-Bambu G-code).
  if (!sawHeight) {
    const estimated = estimateLayerHeight(extrusion.positions, extrusion.layerEnd) || DEFAULT_LAYER_HEIGHT
    for (let i = 0; i < heights.length; i++) if (heights[i] === 0) heights[i] = estimated
  } else {
    for (let i = 0; i < heights.length; i++) if (heights[i] === 0) heights[i] = DEFAULT_LAYER_HEIGHT
  }
  void sawWidth

  const roles = flattenScalar(roleLayers, Uint8Array)
  // Layer-height range over the FINAL heights, so G-code with no `; LAYER_HEIGHT:` annotations
  // still colours (it would otherwise range over the zeros the backfill has just replaced).
  for (let i = 0; i < heights.length; i++) {
    if (roles[i] !== CUSTOM_FEATURE_ROLE && heights[i]! > 0) {
      updateValueRange(ranges.layerHeight, roundToBin(heights[i]!))
    }
  }

  // ensureLayer can open a layer the Z tracker never stamped (safety path); backfill
  // holes from the previous layer so the readout never shows undefined.
  for (let i = 0; i < layerCount; i++) if (layerZ[i] === undefined) layerZ[i] = layerZ[i - 1] ?? 0

  const extrusionObjectIds = flattenScalar(objectIdLayers, Int32Array)
  const states = unpackSegmentStates(stateLayers)
  stateLayers.length = 0
  const extrusionFilaments = states.filaments
  // Anything printed before the first tool change belongs to the filament that change loads, like the
  // time in `filamentSeconds`.
  const firstFilament = extrusionFilaments.find((filament) => filament !== NO_FILAMENT_YET) ?? 0
  const extrusionNozzles = states.nozzles
  const firstNozzle = resolveGcodeMoveNozzle(nozzleLayout, -1, firstFilament)
  for (let i = 0; i < extrusionFilaments.length && extrusionFilaments[i] === NO_FILAMENT_YET; i++) {
    extrusionFilaments[i] = firstFilament
    if (extrusionNozzles[i] === GCODE_NO_NOZZLE) extrusionNozzles[i] = firstNozzle
  }

  // Filament used before the first tool change joins the filament that change loads, like the time.
  const usageBeforeFirstFilament = featureMmByFilament[NO_FILAMENT_YET]
  if (usageBeforeFirstFilament) {
    const row = usageRowFor(firstFilament)
    for (let role = 0; role < row.length; role++) row[role] = row[role]! + usageBeforeFirstFilament[role]!
    otherMmByFilament[firstFilament] = otherMmByFilament[firstFilament]! + otherMmByFilament[NO_FILAMENT_YET]!
  }
  const filamentFeatureMm: number[][] = []
  const filamentPurgedMm: number[] = []
  for (let filament = 0; filament < NO_FILAMENT_YET; filament++) {
    const row = featureMmByFilament[filament]
    if (!row) continue
    filamentFeatureMm[filament] = Array.from(row)
    filamentPurgedMm[filament] = Math.max(0, otherMmByFilament[filament]!)
  }

  for (let i = 0; i < layerCount; i++) layerSeconds[i] = layerSeconds[i] ?? 0
  layerSeconds.length = layerCount
  ranges.layerTime = layerTimeValueRange(layerSeconds)
  const changeTimes = gcodeChangeTimes(changeTimeHeader)
  const layerChangeSeconds = new Array<number>(layerCount).fill(0)
  layerChangeWork.forEach((work, index) => {
    // A change counted past the last printed layer belongs to that layer.
    const target = Math.min(index, layerCount - 1)
    if (work && target >= 0) layerChangeSeconds[target] = layerChangeSeconds[target]! + changeWorkSeconds(work, changeTimes)
  })

  return {
    layerCount,
    layerZ: layerZ.slice(0, layerCount),
    pauseLayers,
    filamentChangeLayers,
    extrusionPositions: extrusion.positions,
    extrusionLayerEnd: extrusion.layerEnd,
    extrusionWidths: flattenScalar(widthLayers, Float32Array),
    extrusionHeights: heights,
    extrusionRoles: roles,
    extrusionMoveIds: flattenScalar(extrusionMoveIdLayers, Uint32Array),
    extrusionFeedrates: flattenScalar(feedrateLayers, Float32Array),
    extrusionVolumetric: flattenScalar(volumetricLayers, Float32Array),
    extrusionFanSpeeds: states.fanSpeeds,
    extrusionAuxFanSpeeds: states.auxFanSpeeds,
    extrusionFilaments,
    extrusionNozzles,
    extrusionTemperatures: flattenScalar(temperatureLayers, Uint16Array),
    extrusionObjectIds,
    travelPositions: travel.positions,
    travelLayerEnd: travel.layerEnd,
    travelFeedrates: flattenScalar(travelFeedrateLayers, Float32Array),
    travelKinds: flattenScalar(travelKindLayers, Uint8Array),
    travelMoveIds: flattenScalar(travelMoveIdLayers, Uint32Array),
    wipePositions: wipe.positions,
    wipeLayerEnd: wipe.layerEnd,
    wipeMoveIds: flattenScalar(wipeMoveIdLayers, Uint32Array),
    markerPositions: markers.positions,
    markerKinds: flattenScalar(markerKindLayers, Uint8Array),
    markerWidths: flattenScalar(markerWidthLayers, Float32Array),
    markerHeights: flattenScalar(markerHeightLayers, Float32Array),
    markerLayerEnd: markers.layerEnd,
    ranges,
    stats: {
      featureSeconds,
      travelSeconds,
      wipeSeconds,
      // Array.from fills the holes; a file that never changes tool prints entirely with the first filament.
      filamentSeconds: currentFilament === null
        ? [secondsBeforeFirstFilament]
        : Array.from(filamentSeconds, (seconds) => seconds ?? 0),
      totalSeconds: featureSeconds.reduce((sum, value) => sum + value, 0) + travelSeconds + wipeSeconds,
      headerTotalSeconds,
      objectLabelIds: [...new Set(extrusionObjectIds)].filter((id) => id >= 0).sort((left, right) => left - right),
      layerSeconds,
      layerChangeSeconds,
      prepareSeconds: prepareSeconds + changeWorkSeconds(prepareChangeWork, changeTimes),
      purgeSeconds,
      retractSeconds,
      headerModelSeconds,
      headerFilamentMm: headerTotalsByFilament(headerFilamentMm, usedFilamentIds),
      headerFilamentGrams: headerTotalsByFilament(headerFilamentGrams, usedFilamentIds),
      // Array.from fills the holes left by filaments the file never loads.
      filamentFeatureMm: Array.from(filamentFeatureMm, (row) => row ?? []),
      filamentPurgedMm: Array.from(filamentPurgedMm, (mm) => mm ?? 0),
      filamentChanges,
      filamentDensities,
      filamentAreaMm2: filamentArea,
      nozzleLayout,
      filamentMm,
      maxZ: layerZ.slice(0, layerCount).reduce((highest, z) => Math.max(highest, z), 0)
    }
  }
}

/** Estimate layer height from the Z of consecutive layers' first extrusion vertex. */
function estimateLayerHeight(positions: Float32Array, layerEnd: number[]): number {
  for (let layer = 1; layer < layerEnd.length; layer++) {
    const prevStart = (layer > 1 ? layerEnd[layer - 2]! : 0) * 3
    const thisStart = layerEnd[layer - 1]! * 3
    const delta = (positions[thisStart + 2] ?? 0) - (positions[prevStart + 2] ?? 0)
    if (delta > 0.01 && delta < 2) return delta
  }
  return DEFAULT_LAYER_HEIGHT
}

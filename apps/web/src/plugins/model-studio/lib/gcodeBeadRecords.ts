/**
 * Every bead of a plate as a few numbers instead of triangles: the shape the preview keeps for
 * plates above the heavy-plate limit (`gcodePreviewData.ts`).
 *
 * A bead is a six-sided tube between two RINGS (its cross-section at each end), and two joined
 * beads share one. The triangle form spends about 270 bytes on what 24 can say, which is why a
 * plate of two million beads could not be allocated at all on a phone. Here each ring is one
 * 16-byte record; `gcodeBeadRecordsView.ts` has the vertex shader look the records up and build the
 * same vertices `gcodeBeadMesh.ts` would have written.
 *
 * Beads are filed in GROUPS of {@link BEADS_PER_GROUP}, the unit the view draws or skips. Each
 * group also carries small boxes hugging its beads, which `gcodeBeadCulling.ts` tests to find out
 * what is hidden behind the rest of the print.
 *
 * Pure: no THREE, because it runs in `gcodePreviewWorker.ts` and its arrays transfer back.
 */
import type { ParsedGcodeLayers } from './gcodeParse'
import {
  beadHeightOf,
  beadWidthOf,
  joinsNextBead,
  liesFlat,
  linearFeatureColor,
  DEGENERATE_SEGMENT_LENGTH,
  type BeadJoint
} from './gcodeBeadShape'

/** Beads drawn or skipped together. Fewer means a longer list per frame, more hides less. */
export const BEADS_PER_GROUP = 4
/** Bead table entry for a slot with nothing to draw (a too-short move, or a layer's padding). */
export const EMPTY_BEAD = 0xffffffff
/** Bead table flag: this bead begins with an open end, which needs a cap. */
export const BEAD_CAP_START = 1 << 28
/** Bead table flag: this bead finishes with an open end, which needs a cap. */
export const BEAD_CAP_END = 1 << 29
/**
 * Bead table flag: this bead is switched off (`setHidden`), so draw nothing. {@link EMPTY_BEAD} has
 * it too, having every flag, so one test covers both.
 */
export const BEAD_HIDDEN = 1 << 30
/** The part of a bead table entry that is its first ring's index; the second ring follows it. */
export const BEAD_RING_MASK = 0x0fffffff

/** Numbers per box in {@link BeadRecords.boxes}: two four-component texels. */
export const BOX_STRIDE = 8
/**
 * Longest stretch of bead (mm) one box covers.
 *
 * A box around a long diagonal bead is mostly empty space, so it reads as visible through gaps the
 * bead itself does not reach. Measured on dense plates: shorter boxes hide no more, longer ones
 * noticeably less.
 */
const BOX_SPAN = 2
/** Most boxes one bead is split into; beyond it a very long bead gets longer boxes. */
const MAX_BOXES_PER_BEAD = 16
/** Slack (mm) around every box, so rounding never leaves a bead poking out of its own box. */
const BOX_SLACK = 1e-4

/** Bits of a ring's top height, bead height and half width; see {@link BeadRecords.rings}. */
const Z_STEPS = (1 << 20) - 1
const HEIGHT_STEPS = (1 << 11) - 1
const WIDTH_STEPS = (1 << 15) - 1
/** Added to a signed half-width step so it stores as an unsigned 16-bit number. */
const WIDTH_BIAS = 1 << 15

/** What one step of each packed number is worth, in mm. */
export interface BeadRecordScale {
  /** Height of a stored top of zero. */
  zBase: number
  zStep: number
  heightStep: number
  widthStep: number
}

/** A plate's beads in record form. All arrays transfer between threads. */
export interface BeadRecords {
  kind: 'records'
  /**
   * One ring per four numbers:
   *  0, 1: centre x and y, as float bits, so they are exactly the G-code's own values;
   *  2: the sideways vector to the bead's edge, x then y, 16 bits each;
   *  3: top height (20 bits), bead height (11 bits), and one bit for "lies flat".
   *
   * The TOP is stored rather than the bottom because neighbouring beads share it: equal tops must
   * decode to exactly equal numbers or a flat surface would shimmer.
   */
  rings: Uint32Array
  /** LINEAR rgb bytes per ring, padded to four. */
  ringColors: Uint8Array
  /** One entry per bead slot: its first ring's index plus cap flags, or {@link EMPTY_BEAD}. */
  beads: Uint32Array
  /** Slot of each layer's first bead; slots within a layer follow its segments one for one. */
  layerSlotStart: number[]
  /** Cumulative group count at the END of each layer. */
  layerGroupEnd: number[]
  /** 1 for a group that is not one unbroken run of joined beads, so needs per-bead lookups. */
  looseGroups: Uint8Array
  /**
   * What the vertex shader is told to draw a group: its first ring when it is one unbroken run
   * (every ring then follows from that), otherwise the group's own number.
   */
  groupInstance: Uint32Array
  /** Where each group's boxes begin, with a final entry holding the total. */
  groupBoxStart: Uint32Array
  /**
   * Eight numbers per box, for a box turned to follow its beads:
   * centre xyz, half height, half length as an x/y vector, half width, group number.
   */
  boxes: Float32Array
  scale: BeadRecordScale
  /** Six numbers per layer (min xyz, max xyz); an empty layer holds an inverted box. */
  layerBounds: Float32Array
}

/** The extremes the packed numbers have to cover. */
function measureScale(parsed: ParsedGcodeLayers): BeadRecordScale {
  let zMin = Infinity
  let zMax = -Infinity
  let maxHeight = 0
  let maxWidth = 0
  for (let segment = 0; segment < parsed.extrusionRoles.length; segment++) {
    const z = parsed.extrusionPositions[segment * 6 + 2]!
    zMin = Math.min(zMin, z)
    zMax = Math.max(zMax, z)
    maxHeight = Math.max(maxHeight, beadHeightOf(parsed, segment))
    maxWidth = Math.max(maxWidth, beadWidthOf(parsed, segment))
  }
  if (!(zMax >= zMin)) return { zBase: 0, zStep: 1, heightStep: 1, widthStep: 1 }
  // A joint ring widens by 1/cos(half the bend), and joints stop at 60 degrees, so by up to 2.
  // The largest possible half width is therefore the largest bead width.
  return {
    zBase: zMin,
    zStep: Math.max(zMax - zMin, 1e-3) / Z_STEPS,
    heightStep: maxHeight / HEIGHT_STEPS,
    widthStep: maxWidth / WIDTH_STEPS
  }
}

/** One decoded ring: centre, sideways half-width vector, and the heights it spans (mm). */
export interface BeadRing {
  x: number
  y: number
  halfX: number
  halfY: number
  bottom: number
  top: number
  flat: boolean
}

/**
 * Read one ring back the way the vertex shader does, into `out`.
 *
 * Boxes are measured from this rather than from the G-code, so they enclose what is really drawn,
 * rounding included.
 */
export function readBeadRing(
  rings: Uint32Array,
  ringFloats: Float32Array,
  scale: BeadRecordScale,
  ring: number,
  out: BeadRing
): BeadRing {
  const o = ring * 4
  const half = rings[o + 2]!
  const heights = rings[o + 3]!
  out.x = ringFloats[o]!
  out.y = ringFloats[o + 1]!
  out.halfX = ((half & 0xffff) - WIDTH_BIAS) * scale.widthStep
  out.halfY = ((half >>> 16) - WIDTH_BIAS) * scale.widthStep
  out.top = (heights & 0xfffff) * scale.zStep + scale.zBase
  out.bottom = out.top - ((heights >>> 20) & 0x7ff) * scale.heightStep
  out.flat = heights >>> 31 === 1
  return out
}

/** Rings a plate needs: one per bead end, minus the ends that joined beads share. */
function countRings(parsed: ParsedGcodeLayers): number {
  const joint: BeadJoint = { px: 0, py: 0, halfWidth: 0 }
  let rings = 0
  forEachBead(parsed, joint, (_segment, _nx, _ny, joinedFromPrevious) => {
    rings += joinedFromPrevious ? 1 : 2
  }, () => undefined)
  return rings
}

/**
 * Walk a plate's segments in order, deciding each joint once.
 *
 * @param joint filled with the shared ring before `onBead` runs for a bead that joins the next.
 * @param onSkip a segment too short to draw; it also breaks the run.
 * @param onLayerEnd after each layer's last segment.
 */
function forEachBead(
  parsed: ParsedGcodeLayers,
  joint: BeadJoint,
  onBead: (segment: number, nx: number, ny: number, joinedFromPrevious: boolean, joinsNext: boolean) => void,
  onSkip: (segment: number) => void,
  onLayerEnd: (layer: number) => void = () => undefined
): void {
  const positions = parsed.extrusionPositions
  for (let layer = 0; layer < parsed.layerCount; layer++) {
    const end = parsed.extrusionLayerEnd[layer]! / 2
    let joined = false
    for (let segment = (layer > 0 ? parsed.extrusionLayerEnd[layer - 1]! : 0) / 2; segment < end; segment++) {
      const o = segment * 6
      const dx = positions[o + 3]! - positions[o]!
      const dy = positions[o + 4]! - positions[o + 1]!
      const length = Math.hypot(dx, dy)
      if (length < DEGENERATE_SEGMENT_LENGTH) {
        joined = false
        onSkip(segment)
        continue
      }
      const nx = -dy / length
      const ny = dx / length
      const joinsNext = joinsNextBead(parsed, segment, end, nx, ny, joint)
      onBead(segment, nx, ny, joined, joinsNext)
      joined = joinsNext
    }
    onLayerEnd(layer)
  }
}

/** Turn a parsed plate into records. Same beads, joints and colours as `buildBeadMeshData`. */
export function buildBeadRecords(parsed: ParsedGcodeLayers): BeadRecords {
  const { extrusionPositions: positions, extrusionRoles: roles, layerCount } = parsed
  const scale = measureScale(parsed)

  const layerSlotStart: number[] = []
  const layerGroupEnd: number[] = []
  let groupCount = 0
  for (let layer = 0; layer < layerCount; layer++) {
    const segments = (parsed.extrusionLayerEnd[layer]! - (layer > 0 ? parsed.extrusionLayerEnd[layer - 1]! : 0)) / 2
    layerSlotStart.push(groupCount * BEADS_PER_GROUP)
    // Whole groups per layer, so showing layers up to N is showing groups up to a number.
    groupCount += Math.ceil(segments / BEADS_PER_GROUP)
    layerGroupEnd.push(groupCount)
  }

  const ringCount = countRings(parsed)
  const rings = new Uint32Array(ringCount * 4)
  const ringFloats = new Float32Array(rings.buffer)
  const ringColors = new Uint8Array(ringCount * 4)
  const beads = new Uint32Array(groupCount * BEADS_PER_GROUP).fill(EMPTY_BEAD)
  const layerBounds = new Float32Array(layerCount * 6)

  let nextRing = 0
  const bounds = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity }
  const decoded: BeadRing = { x: 0, y: 0, halfX: 0, halfY: 0, bottom: 0, top: 0, flat: false }
  const pushRing = (x: number, y: number, z: number, halfX: number, halfY: number, segment: number): number => {
    const o = nextRing * 4
    ringFloats[o] = x
    ringFloats[o + 1] = y
    rings[o + 2] = (Math.round(halfX / scale.widthStep) + WIDTH_BIAS) |
      ((Math.round(halfY / scale.widthStep) + WIDTH_BIAS) << 16)
    rings[o + 3] = Math.round((z - scale.zBase) / scale.zStep) |
      (Math.round(beadHeightOf(parsed, segment) / scale.heightStep) << 20) |
      (liesFlat(roles[segment]!) << 31)
    writeRingColor(ringColors, nextRing, linearFeatureColor(roles[segment]!))

    const ring = readBeadRing(rings, ringFloats, scale, nextRing, decoded)
    bounds.minX = Math.min(bounds.minX, ring.x - Math.abs(ring.halfX))
    bounds.maxX = Math.max(bounds.maxX, ring.x + Math.abs(ring.halfX))
    bounds.minY = Math.min(bounds.minY, ring.y - Math.abs(ring.halfY))
    bounds.maxY = Math.max(bounds.maxY, ring.y + Math.abs(ring.halfY))
    bounds.minZ = Math.min(bounds.minZ, ring.bottom)
    bounds.maxZ = Math.max(bounds.maxZ, ring.top)
    return nextRing++
  }

  const joint: BeadJoint = { px: 0, py: 0, halfWidth: 0 }
  let slot = 0
  let sharedRing = 0
  forEachBead(parsed, joint, (segment, nx, ny, joinedFromPrevious, joinsNext) => {
    const o = segment * 6
    const halfWidth = beadWidthOf(parsed, segment) / 2
    // Beads are flat at the height they START at, as the mesh builder draws them.
    const z = positions[o + 2]!
    let entry = sharedRing
    if (!joinedFromPrevious) {
      entry = pushRing(positions[o]!, positions[o + 1]!, z, nx * halfWidth, ny * halfWidth, segment) | BEAD_CAP_START
    }
    sharedRing = joinsNext
      ? pushRing(positions[o + 3]!, positions[o + 4]!, z, joint.px * joint.halfWidth, joint.py * joint.halfWidth, segment)
      : pushRing(positions[o + 3]!, positions[o + 4]!, z, nx * halfWidth, ny * halfWidth, segment)
    beads[slot++] = joinsNext ? entry : entry | BEAD_CAP_END
  }, () => { slot++ }, (layer) => {
    slot = layerGroupEnd[layer]! * BEADS_PER_GROUP
    layerBounds.set([bounds.minX, bounds.minY, bounds.minZ, bounds.maxX, bounds.maxY, bounds.maxZ], layer * 6)
    bounds.minX = bounds.minY = bounds.minZ = Infinity
    bounds.maxX = bounds.maxY = bounds.maxZ = -Infinity
  })

  if (nextRing !== ringCount) {
    throw new Error(`G-code preview ring mismatch: wrote ${nextRing}, counted ${ringCount}`)
  }

  return {
    kind: 'records',
    rings,
    ringColors,
    beads,
    layerSlotStart,
    layerGroupEnd,
    ...describeGroups(beads),
    ...buildGroupBoxes(beads, rings, ringFloats, scale),
    scale,
    layerBounds
  }
}

/** Store one ring's packed linear colour. */
export function writeRingColor(ringColors: Uint8Array, ring: number, color: number): void {
  const o = ring * 4
  ringColors[o] = color >> 16
  ringColors[o + 1] = (color >> 8) & 0xff
  ringColors[o + 2] = color & 0xff
  ringColors[o + 3] = 255
}

/** Sort groups into unbroken runs and loose ones, and note what each needs to be drawn. */
function describeGroups(beads: Uint32Array): Pick<BeadRecords, 'looseGroups' | 'groupInstance'> {
  const groupCount = beads.length / BEADS_PER_GROUP
  const looseGroups = new Uint8Array(groupCount)
  const groupInstance = new Uint32Array(groupCount)
  for (let group = 0; group < groupCount; group++) {
    const first = group * BEADS_PER_GROUP
    for (let i = first; i < first + BEADS_PER_GROUP; i++) {
      // Any flag, and the empty marker, sits above the ring index.
      if (beads[i]! > BEAD_RING_MASK) looseGroups[group] = 1
    }
    groupInstance[group] = looseGroups[group] ? group : beads[first]!
  }
  return { looseGroups, groupInstance }
}

/** Cover every group's beads in small boxes; see {@link BeadRecords.boxes}. */
function buildGroupBoxes(
  beads: Uint32Array,
  rings: Uint32Array,
  ringFloats: Float32Array,
  scale: BeadRecordScale
): Pick<BeadRecords, 'groupBoxStart' | 'boxes'> {
  const groupCount = beads.length / BEADS_PER_GROUP
  const groupBoxStart = new Uint32Array(groupCount + 1)
  let boxes = new Float32Array(Math.max(1, groupCount) * 2 * BOX_STRIDE)
  let boxCount = 0

  // The cross-sections the box being built must enclose. A run holds at most one group's rings.
  const run: BeadRing[] = Array.from({ length: BEADS_PER_GROUP + 1 }, () => (
    { x: 0, y: 0, halfX: 0, halfY: 0, bottom: 0, top: 0, flat: false }
  ))
  let runLength = 0

  /** Close the current run into one box lying along its overall direction. */
  const closeRun = (group: number): void => {
    if (runLength === 0) return
    const first = run[0]!
    const last = run[runLength - 1]!
    const distance = Math.hypot(last.x - first.x, last.y - first.y)
    const dx = distance > 0 ? (last.x - first.x) / distance : 1
    const dy = distance > 0 ? (last.y - first.y) / distance : 0

    let minAlong = Infinity, maxAlong = -Infinity
    let minAcross = Infinity, maxAcross = -Infinity
    let bottom = Infinity, top = -Infinity
    for (let i = 0; i < runLength; i++) {
      const ring = run[i]!
      const along = ring.x * dx + ring.y * dy
      const across = ring.y * dx - ring.x * dy
      const alongReach = Math.abs(ring.halfX * dx + ring.halfY * dy)
      const acrossReach = Math.abs(ring.halfY * dx - ring.halfX * dy)
      minAlong = Math.min(minAlong, along - alongReach)
      maxAlong = Math.max(maxAlong, along + alongReach)
      minAcross = Math.min(minAcross, across - acrossReach)
      maxAcross = Math.max(maxAcross, across + acrossReach)
      bottom = Math.min(bottom, ring.bottom)
      top = Math.max(top, ring.top)
    }
    runLength = 0

    if ((boxCount + 1) * BOX_STRIDE > boxes.length) {
      const grown = new Float32Array(Math.ceil(boxes.length * 1.5 / BOX_STRIDE) * BOX_STRIDE)
      grown.set(boxes)
      boxes = grown
    }
    const along = (minAlong + maxAlong) / 2
    const across = (minAcross + maxAcross) / 2
    const halfLength = (maxAlong - minAlong) / 2 + BOX_SLACK
    const o = boxCount++ * BOX_STRIDE
    boxes[o] = along * dx - across * dy
    boxes[o + 1] = along * dy + across * dx
    boxes[o + 2] = (bottom + top) / 2
    boxes[o + 3] = (top - bottom) / 2 + BOX_SLACK
    boxes[o + 4] = dx * halfLength
    boxes[o + 5] = dy * halfLength
    boxes[o + 6] = (maxAcross - minAcross) / 2 + BOX_SLACK
    boxes[o + 7] = group
  }

  /** Add the cross-section `t` of the way along the bead that starts at `ring`. */
  const addCrossSection = (ring: number, t: number): void => {
    const target = readBeadRing(rings, ringFloats, scale, ring, run[runLength++]!)
    if (t === 0) return
    const end = readBeadRing(rings, ringFloats, scale, ring + 1, endRing)
    target.x += (end.x - target.x) * t
    target.y += (end.y - target.y) * t
    target.halfX += (end.halfX - target.halfX) * t
    target.halfY += (end.halfY - target.halfY) * t
    target.bottom = Math.min(target.bottom, end.bottom)
    target.top = Math.max(target.top, end.top)
  }
  const endRing: BeadRing = { x: 0, y: 0, halfX: 0, halfY: 0, bottom: 0, top: 0, flat: false }

  for (let group = 0; group < groupCount; group++) {
    groupBoxStart[group] = boxCount
    let covered = 0
    let previousRing = -1
    for (let i = group * BEADS_PER_GROUP; i < (group + 1) * BEADS_PER_GROUP; i++) {
      const entry = beads[i]!
      if (entry === EMPTY_BEAD) {
        closeRun(group)
        previousRing = -1
        continue
      }
      const ring = entry & BEAD_RING_MASK
      const o = ring * 4
      const length = Math.hypot(ringFloats[o + 4]! - ringFloats[o]!, ringFloats[o + 5]! - ringFloats[o + 1]!)

      if (length > BOX_SPAN) {
        closeRun(group)
        const pieces = Math.min(MAX_BOXES_PER_BEAD, Math.ceil(length / BOX_SPAN))
        for (let piece = 0; piece < pieces; piece++) {
          addCrossSection(ring, piece / pieces)
          addCrossSection(ring, (piece + 1) / pieces)
          closeRun(group)
        }
        previousRing = -1
        continue
      }

      // A short bead joins the box of the beads before it while they stay one short run.
      if (ring !== previousRing || covered + length > BOX_SPAN) {
        closeRun(group)
        covered = 0
        addCrossSection(ring, 0)
      }
      addCrossSection(ring, 1)
      covered += length
      previousRing = ring + 1
    }
    closeRun(group)
  }
  groupBoxStart[groupCount] = boxCount
  return { groupBoxStart, boxes: boxes.slice(0, boxCount * BOX_STRIDE) }
}

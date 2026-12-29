/**
 * Turns plate G-code into everything the preview needs before it touches the graphics chip.
 *
 * One function so the worker and its main-thread fallback cannot do different things, and the one
 * place that decides which of the two drawing methods a plate gets.
 */
import { buildBeadMeshData, type BeadMeshData } from './gcodeBeadMesh'
import { buildBeadRecords, type BeadRecords } from './gcodeBeadRecords'
import { BEAD_SIDE_TRIANGLES } from './gcodeBeadShape'
import { packSegmentEnds, type PackedSegmentEnds } from './gcodeMovePoints'
import { parseGcodeLayers, type ParsedGcodeLayers } from './gcodeParse'

/**
 * Plates above this many triangles are kept as records and drawn with hidden beads left out.
 *
 * Below it, plain triangles are the faster method on phones: at 10 million a Pixel 5 takes 61 ms a
 * frame against 111, and it breaks even near 20 million. An integrated Radeon breaks even near 12,
 * a Snapdragon X Elite between 10 and 12. The phone decides, having the least time to spare.
 * Well above it only the records work at all: at 27 million the triangles need 600 MB, which the
 * same phone cannot allocate.
 */
export const HEAVY_PLATE_TRIANGLES = 15_000_000

export type GcodeBeadData = BeadMeshData | BeadRecords

/** Where every drawn move ends, for the move readout. */
export interface GcodeMoveEnds {
  extrusion: PackedSegmentEnds
  travel: PackedSegmentEnds
  wipe: PackedSegmentEnds
}

/** A plate's parsed toolpath and its beads in whichever form it will be drawn from. */
export interface GcodePreviewData {
  parsed: ParsedGcodeLayers
  beads: GcodeBeadData
  /**
   * A packed copy of the end points: 6 bytes a segment instead of pinning the 24 of the positions,
   * which are freed once uploaded.
   */
  moveEnds: GcodeMoveEnds
}

/** Whether a plate is over the limit, counting the sides of its beads (caps add a few percent). */
export function isHeavyPlate(segmentCount: number): boolean {
  return segmentCount * BEAD_SIDE_TRIANGLES > HEAVY_PLATE_TRIANGLES
}

/** Build a parsed plate's beads in the form its size calls for. */
export function buildGcodeBeads(parsed: ParsedGcodeLayers): GcodeBeadData {
  if (isHeavyPlate(parsed.extrusionRoles.length)) return buildBeadRecords(parsed)
  try {
    return buildBeadMeshData(parsed)
  } catch (error) {
    // A device short of memory refuses the triangles' large buffers; records need a fifth of it.
    if (error instanceof RangeError) return buildBeadRecords(parsed)
    throw error
  }
}

/** Read plate G-code and build its beads. Takes seconds on a large plate: call it off the page. */
export function prepareGcodePreview(gcode: Uint8Array): GcodePreviewData {
  const parsed = parseGcodeLayers(new TextDecoder().decode(gcode))
  return { parsed, beads: buildGcodeBeads(parsed), moveEnds: packMoveEnds(parsed) }
}

/** Pack the end point of every printed, travel and wipe segment. */
export function packMoveEnds(parsed: ParsedGcodeLayers): GcodeMoveEnds {
  return {
    extrusion: packSegmentEnds(parsed.extrusionPositions),
    travel: packSegmentEnds(parsed.travelPositions),
    wipe: packSegmentEnds(parsed.wipePositions)
  }
}

/**
 * The buffer of every typed array in the prepared data, for a transfer between threads instead of a
 * copy. Walks nested objects, so an array added anywhere in the data is included by itself.
 */
export function arrayBuffersOf(value: object, buffers = new Set<ArrayBuffer>()): Set<ArrayBuffer> {
  for (const entry of Object.values(value)) {
    if (ArrayBuffer.isView(entry)) buffers.add(entry.buffer as ArrayBuffer)
    else if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) arrayBuffersOf(entry, buffers)
  }
  return buffers
}

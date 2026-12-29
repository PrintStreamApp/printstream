/**
 * Where each drawn move ends, kept small enough to hold for the preview's whole life.
 *
 * The preview frees its position arrays once they are on the GPU (24 bytes a segment), so the move
 * readout has nothing to read a position from. This keeps only each segment's END point, as three
 * 16-bit steps from the smallest value on each axis: 6 bytes a segment. A step is 0.005 mm until an
 * axis spans more than 327 mm, then as fine as 65,535 steps allow, which is still under 0.01 mm on
 * the largest Bambu bed.
 *
 * Pure and THREE-free. Counterparts: `gcodePreviewData.ts`, which packs the extrusion, travel and
 * wipe segments in the worker, and `gcodePreview.ts`, which reads one point per slider step.
 */

/** The finest step kept, in mm: half of the two decimals a position is shown with. */
const FINEST_STEP_MM = 0.005
const MAX_STEPS = 0xffff

export interface PackedSegmentEnds {
  /** Three steps per segment: x, y, z. */
  steps: Uint16Array
  /** The smallest end-point value on each axis, in mm. */
  origin: [number, number, number]
  /** The size of one step on each axis, in mm. */
  stepMm: [number, number, number]
}

/**
 * Pack the end point of every segment.
 *
 * @param positions Flat segment vertices `[x1,y1,z1,x2,y2,z2,...]`, as the parser emits them.
 */
export function packSegmentEnds(positions: Float32Array): PackedSegmentEnds {
  const segmentCount = Math.floor(positions.length / 6)
  const origin: [number, number, number] = [0, 0, 0]
  const stepMm: [number, number, number] = [FINEST_STEP_MM, FINEST_STEP_MM, FINEST_STEP_MM]
  for (let axis = 0; axis < 3; axis++) {
    let min = Number.POSITIVE_INFINITY
    let max = Number.NEGATIVE_INFINITY
    for (let i = 3 + axis; i < positions.length; i += 6) {
      const value = positions[i]!
      if (value < min) min = value
      if (value > max) max = value
    }
    if (segmentCount === 0) continue
    origin[axis] = min
    stepMm[axis] = Math.max(FINEST_STEP_MM, (max - min) / MAX_STEPS)
  }

  const steps = new Uint16Array(segmentCount * 3)
  for (let segment = 0; segment < segmentCount; segment++) {
    const from = segment * 6 + 3
    const to = segment * 3
    steps[to] = Math.round((positions[from]! - origin[0]) / stepMm[0])
    steps[to + 1] = Math.round((positions[from + 1]! - origin[1]) / stepMm[1])
    steps[to + 2] = Math.round((positions[from + 2]! - origin[2]) / stepMm[2])
  }
  return { steps, origin, stepMm }
}

/** Write a segment's end point, in mm, into `out`. Allocates nothing, so it can run per slider step. */
export function readSegmentEnd(packed: PackedSegmentEnds, segment: number, out: { x: number; y: number; z: number }): void {
  const at = segment * 3
  out.x = packed.origin[0] + packed.steps[at]! * packed.stepMm[0]
  out.y = packed.origin[1] + packed.steps[at + 1]! * packed.stepMm[1]
  out.z = packed.origin[2] + packed.steps[at + 2]! * packed.stepMm[2]
}

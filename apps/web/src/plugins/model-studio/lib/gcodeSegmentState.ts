/**
 * The printer state a G-code segment was printed with, packed into one number while parsing.
 *
 * The parser collects each segment's values in plain arrays until the end of the file, which costs
 * 8 bytes a value in a 64-bit engine: on a print of three million moves every separate list is
 * another 25 to 30 MB at the moment memory is tightest. These four values are small and travel
 * together, so they share one entry, and become their own byte arrays once the file is read.
 *
 * Counterpart: `gcodePreview.ts`, which packs a segment as it is emitted and unpacks at the end.
 */

/** One byte per segment for each value, in file order. */
export interface GcodeSegmentStates {
  fanSpeeds: Uint8Array
  auxFanSpeeds: Uint8Array
  filaments: Uint8Array
  nozzles: Uint8Array
}

/**
 * Pack one segment's state. 30 bits in all, which every engine keeps as a small integer inside the
 * array; one bit more and each entry could become an object of its own.
 *
 * @param fan Part-cooling duty, 0-100.
 * @param auxFan Auxiliary fan duty, 0-100.
 * @param filament 0-based project filament, 0-255.
 * @param nozzle Nozzle number, 0-255.
 */
export function packSegmentState(fan: number, auxFan: number, filament: number, nozzle: number): number {
  return (fan << 23) | (auxFan << 16) | (filament << 8) | nozzle
}

/** Split the packed states of every layer into one array per value. */
export function unpackSegmentStates(layers: ReadonlyArray<readonly number[]>): GcodeSegmentStates {
  const count = layers.reduce((sum, layer) => sum + layer.length, 0)
  const states: GcodeSegmentStates = {
    fanSpeeds: new Uint8Array(count),
    auxFanSpeeds: new Uint8Array(count),
    filaments: new Uint8Array(count),
    nozzles: new Uint8Array(count)
  }
  let segment = 0
  for (const layer of layers) {
    for (const packed of layer) {
      states.fanSpeeds[segment] = packed >> 23
      states.auxFanSpeeds[segment] = (packed >> 16) & 0x7f
      states.filaments[segment] = (packed >> 8) & 0xff
      states.nozzles[segment] = packed & 0xff
      segment += 1
    }
  }
  return states
}

/**
 * The storage of a model's source colours: one RGBA byte quadruple per triangle corner.
 *
 * Bytes because nothing downstream is finer than that (the palette is built from 8-bit colours) and
 * a model can have millions of corners: twelve bytes a triangle here, against ninety-six for the
 * same values in a plain array of numbers. Alpha zero marks a corner without a colour.
 */

/** Channels given as 0 to 1, as parsers compute them, to bytes. Out-of-range values are clamped. */
export function sourceColorBytes(values: ArrayLike<number>): Uint8Array {
  const bytes = new Uint8Array(values.length)
  for (let index = 0; index < values.length; index += 1) {
    bytes[index] = Math.round(Math.max(0, Math.min(1, values[index] ?? 0)) * 255)
  }
  return bytes
}

/** Bytes back to the 0 to 1 channels the palette and the previews take. */
export function sourceColorChannels(bytes: Uint8Array): Float32Array {
  const channels = new Float32Array(bytes.length)
  for (let index = 0; index < bytes.length; index += 1) channels[index] = bytes[index]! / 255
  return channels
}

/**
 * One channel of linear light (0 to 1) as the screen colour everything here works in. glTF and FBX
 * state material colours as linear light, while textures and filament colours are screen colours.
 * Out-of-range values are clamped.
 */
export function linearToSrgb(value: number): number {
  const clamped = Math.max(0, Math.min(1, value))
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055
}

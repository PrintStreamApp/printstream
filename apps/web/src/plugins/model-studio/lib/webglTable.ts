/**
 * Flat arrays as textures, for shaders that look records up by number.
 *
 * WebGL2 has no storage buffers, so a table a shader indexes freely has to be a texture. An entry's
 * number becomes a texel by `x = n mod width, y = n / width`, with the width a power of two so the
 * shader needs only a mask and a shift ({@link TABLE_LOOKUP_GLSL}).
 *
 * Raw WebGL calls: a caller working inside three.js must tell it so afterwards
 * (`renderer.resetState()`), because three caches the bindings changed here.
 */

/**
 * 4096 texels per row, so a table of 16 million entries is as tall as it is wide. WebGL2 only
 * promises 2048; {@link tablesFit} checks the device at hand.
 */
const TABLE_WIDTH_BITS = 12
/** Texels per row of every table. */
export const TABLE_WIDTH = 1 << TABLE_WIDTH_BITS

/** `ivec2 tableTexel(int n)`: where entry `n` of a table is. */
export const TABLE_LOOKUP_GLSL = `ivec2 tableTexel(int n) { return ivec2(n & ${TABLE_WIDTH - 1}, n >> ${TABLE_WIDTH_BITS}); }`

/** What one texel of a table holds. */
export type TableFormat = 'rgba32ui' | 'r32ui' | 'rgba8' | 'rgba32f'

interface TableLayout {
  internalFormat: number
  format: number
  type: number
  components: number
}

function tableLayout(gl: WebGL2RenderingContext, format: TableFormat): TableLayout {
  switch (format) {
    case 'rgba32ui': return { internalFormat: gl.RGBA32UI, format: gl.RGBA_INTEGER, type: gl.UNSIGNED_INT, components: 4 }
    case 'r32ui': return { internalFormat: gl.R32UI, format: gl.RED_INTEGER, type: gl.UNSIGNED_INT, components: 1 }
    case 'rgba8': return { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, components: 4 }
    case 'rgba32f': return { internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, components: 4 }
  }
}

/** Whether tables of these lengths (in texels) fit on this device. */
export function tablesFit(gl: WebGL2RenderingContext, ...texelCounts: number[]): boolean {
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
  return TABLE_WIDTH <= limit && texelCounts.every((count) => Math.ceil(count / TABLE_WIDTH) <= limit)
}

/** A texture that is only ever read texel by texel. */
export function createPlainTexture(
  gl: WebGL2RenderingContext,
  internalFormat: number,
  width: number,
  height: number,
  levels = 1
): WebGLTexture {
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texStorage2D(gl.TEXTURE_2D, levels, internalFormat, width, height)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.NEAREST_MIPMAP_NEAREST : gl.NEAREST)
  return texture
}

/** Copy an array into a table's texture, replacing all of it. */
export function writeTable(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  format: TableFormat,
  data: ArrayBufferView & { length: number, subarray: (from: number, to?: number) => ArrayBufferView }
): void {
  const layout = tableLayout(gl, format)
  const texels = data.length / layout.components
  const wholeRows = Math.floor(texels / TABLE_WIDTH)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  // three leaves these set for whichever image it uploaded last.
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0)
  if (wholeRows > 0) {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TABLE_WIDTH, wholeRows, layout.format, layout.type, data)
  }
  const rest = texels - wholeRows * TABLE_WIDTH
  if (rest > 0) {
    const tail = data.subarray(wholeRows * TABLE_WIDTH * layout.components)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, wholeRows, rest, 1, layout.format, layout.type, tail)
  }
}

/** Upload an array as a new table. */
export function createTable(
  gl: WebGL2RenderingContext,
  format: TableFormat,
  data: Parameters<typeof writeTable>[3]
): WebGLTexture {
  const layout = tableLayout(gl, format)
  const rows = Math.max(1, Math.ceil(data.length / layout.components / TABLE_WIDTH))
  const texture = createPlainTexture(gl, layout.internalFormat, TABLE_WIDTH, rows)
  writeTable(gl, texture, format, data)
  return texture
}

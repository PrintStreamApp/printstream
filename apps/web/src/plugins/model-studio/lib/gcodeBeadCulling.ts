/**
 * Finds out which groups of beads are hidden behind the rest of a print, in the middle of a frame.
 *
 * On a dense plate most beads are inside the part, so drawing them all spends most of a frame on
 * things nobody sees. The view (`gcodeBeadRecordsView.ts`) draws the beads that showed in the last
 * frame, then asks here which others the picture so far leaves uncovered, and draws those too. The
 * answer comes from THIS frame's depth, so nothing appears late when the camera turns.
 *
 * One test runs in three steps, all on the graphics chip:
 *  1. the depth drawn so far becomes a PYRAMID, each level holding the farthest depth of four
 *     texels below, so "how deep can I see within this rectangle" takes a handful of reads.
 *     An antialiased picture has several depths per pixel, of which WebGL lets a shader read only
 *     one; `CRACK_FRAGMENT` finds out how much deeper the others see;
 *  2. every box around the beads (`BeadRecords.boxes`) is projected and compared with the pyramid:
 *     it is hidden when its nearest point is behind the farthest depth everywhere it covers;
 *  3. the boxes' answers are merged into one byte per group and read back.
 *
 * Every rounding goes toward "visible". A box called visible by mistake costs a little time; one
 * called hidden by mistake would leave a hole.
 *
 * Raw WebGL, because three.js has no notion of any of this. Callers restore three's view of the
 * context afterwards with `renderer.resetState()`.
 */
import type * as THREE from 'three'
import { BOX_STRIDE, type BeadRecords } from './gcodeBeadRecords'
import { createPlainTexture, createTable, tablesFit, TABLE_LOOKUP_GLSL } from './webglTable'

/** Answers are packed four to a texel, this many texels per row. */
const FLAG_WIDTH = 1024
const FLAGS_PER_ROW = FLAG_WIDTH * 4
/**
 * Most pyramid texels per axis one box compares against. More would pick a finer level and hide
 * slightly more, at a cost that outweighed it on every plate measured.
 */
const MAX_FOOTPRINT = 4
/**
 * A group that showed last frame is retested only every this many frames, a quarter of them at a
 * time. Keeping one that has just been covered costs a few beads; testing them all costs more.
 */
const RETEST_INTERVAL = 4

/** The camera's depth range in millimetres, and whether it is a perspective one. */
export interface CameraLens {
  near: number
  far: number
  perspective: boolean
}

/** Where and what to test. */
export interface BeadCullingInput {
  /** The framebuffer holding the depth drawn so far (multisampled or not). */
  framebuffer: WebGLFramebuffer | null
  width: number
  height: number
  /** From G-code millimetres to clip space. */
  toClip: THREE.Matrix4
  /** How the camera turns distance into depth. */
  lens: CameraLens
  /** Groups to consider, first inclusive, end exclusive. */
  firstGroup: number
  endGroup: number
  /** Skip the test for most groups the previous call found visible (see RETEST_INTERVAL). */
  trustPrevious: boolean
}

export interface BeadCulling {
  /**
   * One byte per group: 1 if any of it may be visible, 0 if it is certainly hidden or outside the
   * range. Valid until the call after next, so a caller can keep the last frame's answer.
   */
  test: (input: BeadCullingInput) => Uint8Array
  dispose: () => void
}

const FULLSCREEN_VERTEX = 'void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }'

/**
 * A first guess at level 0: half the picture's size, each texel the farthest of its 2x2 pixels and
 * the ring of pixels around them. The ring makes this a good guess at what the samples that cannot
 * be read see too; without antialiasing the guess is already the truth.
 */
const PYRAMID_BASE_FRAGMENT = `
uniform sampler2D uDepth;
uniform ivec2 uSize;
out vec4 result;
void main() {
  ivec2 corner = ivec2(gl_FragCoord.xy) * 2;
  float farthest = 0.0;
  if (corner.x < uSize.x && corner.y < uSize.y) {
    for (int y = -1; y < 3; y++) {
      for (int x = -1; x < 3; x++) {
        farthest = max(farthest, texelFetch(uDepth, clamp(corner + ivec2(x, y), ivec2(0), uSize - 1), 0).r);
      }
    }
  }
  result = vec4(farthest);
}`

/**
 * Millimetres past the guess at which gaps between beads are looked for. The first finds every
 * sample that sees deeper than the guess at all; the others find out how much deeper, so that a gap
 * onto the next bead does not count as one right through the print.
 */
const CRACK_DEPTHS = [0, 0.3, 1, 4]

/** The depth-buffer value some millimetres farther from the camera than another. */
const DEPTH_BEYOND_GLSL = `
uniform float uNear, uFar;
uniform bool uPerspective;
float depthBeyond(float depth, float millimetres) {
  if (millimetres == 0.0 || depth >= 1.0) return depth;
  float range = uFar - uNear;
  if (!uPerspective) return min(1.0, depth + millimetres / range);
  float distance = uNear * uFar / (uFar - depth * range);
  return min(1.0, (uFar - uNear * uFar / (distance + millimetres)) / range);
}`

/**
 * Draws at the guessed depth against the picture's own depth buffer. The depth test compares every
 * sample, so it lets through exactly those that see deeper.
 */
const CRACK_FRAGMENT = `
uniform sampler2D uGuess;
uniform float uBeyond;
out vec4 result;
${DEPTH_BEYOND_GLSL}
void main() {
  // Past the depth buffer's own rounding.
  gl_FragDepth = depthBeyond(texelFetch(uGuess, ivec2(gl_FragCoord.xy) >> 1, 0).r, uBeyond) + 1.5 / 16777215.0;
  result = vec4(1.0);
}`

/** Level 0 of an antialiased picture: the guess, moved back to the first depth no sample is past. */
const CRACK_MERGE_FRAGMENT = `
uniform sampler2D uGuess, uCracks;
uniform ivec2 uSize;
out vec4 result;
${DEPTH_BEYOND_GLSL}
void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  ivec2 corner = texel * 2;
  ivec2 last = uSize - 1;
  vec4 found = texelFetch(uCracks, min(corner, last), 0)
    + texelFetch(uCracks, min(corner + ivec2(1, 0), last), 0)
    + texelFetch(uCracks, min(corner + ivec2(0, 1), last), 0)
    + texelFetch(uCracks, min(corner + ivec2(1, 1), last), 0);
  float guess = texelFetch(uGuess, texel, 0).r;
  // Beyond the picture's edge there is nothing to be hidden by, or to hide.
  if (corner.x >= uSize.x || corner.y >= uSize.y) result = vec4(0.0);
  else if (found.r == 0.0) result = vec4(guess);
  else if (found.g == 0.0) result = vec4(depthBeyond(guess, ${CRACK_DEPTHS[1]!.toFixed(1)}) + 2.0 / 16777215.0);
  else if (found.b == 0.0) result = vec4(depthBeyond(guess, ${CRACK_DEPTHS[2]!.toFixed(1)}) + 2.0 / 16777215.0);
  else if (found.a == 0.0) result = vec4(depthBeyond(guess, ${CRACK_DEPTHS[3]!.toFixed(1)}) + 2.0 / 16777215.0);
  else result = vec4(1.0);
}`

/** Every further level: the farthest of the four texels below. */
const PYRAMID_STEP_FRAGMENT = `
uniform sampler2D uFiner;
uniform int uFinerLevel;
out vec4 result;
void main() {
  ivec2 corner = ivec2(gl_FragCoord.xy) * 2;
  ivec2 last = textureSize(uFiner, uFinerLevel) - 1;
  float a = texelFetch(uFiner, min(corner, last), uFinerLevel).r;
  float b = texelFetch(uFiner, min(corner + ivec2(1, 0), last), uFinerLevel).r;
  float c = texelFetch(uFiner, min(corner + ivec2(0, 1), last), uFinerLevel).r;
  float d = texelFetch(uFiner, min(corner + ivec2(1, 1), last), uFinerLevel).r;
  result = vec4(max(max(a, b), max(c, d)));
}`

/** Tests four boxes per pixel. */
const BOX_TEST_FRAGMENT = `
uniform sampler2D uEvenLevels, uOddLevels, uBoxes, uPrevious;
uniform mat4 uToClip;
uniform ivec2 uSize;
uniform int uFirstBox, uEndBox, uTurn;
out vec4 result;
${TABLE_LOOKUP_GLSL}

float farthestAt(ivec2 texel, int level) {
  return (level & 1) == 0 ? texelFetch(uEvenLevels, texel, level).r : texelFetch(uOddLevels, texel, level).r;
}

bool shownBefore(int group) {
  int texel = group >> 2;
  return texelFetch(uPrevious, ivec2(texel & ${FLAG_WIDTH - 1}, texel / ${FLAG_WIDTH}), 0)[group & 3] > 0.0;
}

bool mayShow(int box) {
  if (box < uFirstBox || box >= uEndBox) return false;
  vec4 centre = texelFetch(uBoxes, tableTexel(box * 2), 0);
  vec4 reach = texelFetch(uBoxes, tableTexel(box * 2 + 1), 0);
  int group = int(reach.w);
  if (uTurn >= 0 && ((group >> 6) & ${RETEST_INTERVAL - 1}) != uTurn && shownBefore(group)) return true;

  // The box's three half axes, in clip space.
  vec4 middle = uToClip * vec4(centre.xyz, 1.0);
  vec4 along = uToClip[0] * reach.x + uToClip[1] * reach.y;
  vec4 across = (uToClip[1] * reach.x - uToClip[0] * reach.y) * (reach.z / length(reach.xy));
  vec4 up = uToClip[2] * centre.w;

  vec3 low = vec3(1e9);
  vec3 high = vec3(-1e9);
  float nearestW = 1e9;
  for (int i = 0; i < 8; i++) {
    vec4 corner = middle + ((i & 1) == 0 ? along : -along) + ((i & 2) == 0 ? across : -across) + ((i & 4) == 0 ? up : -up);
    nearestW = min(nearestW, corner.w);
    vec3 projected = corner.xyz / corner.w;
    low = min(low, projected);
    high = max(high, projected);
  }
  // The margin covers this shader and the drawing one rounding differently: about a micron.
  float nearest = low.z * 0.5 + 0.5 - 1e-5;
  // Reaches past the camera or its near plane, where projecting means nothing.
  if (nearestW < 1e-3 || nearest < 0.0) return true;

  // Pixels with a sample the box could cover, with room for the chip's own rounding of positions.
  vec2 size = vec2(uSize);
  ivec2 first = max(ivec2(ceil((low.xy * 0.5 + 0.5) * size - 1.0)), ivec2(0));
  ivec2 last = min(ivec2(floor((high.xy * 0.5 + 0.5) * size)), uSize - 1);
  if (last.x < first.x || last.y < first.y) return false;

  // The finest level at which the rectangle is at most a few texels wide.
  first >>= 1;
  last >>= 1;
  int level = 0;
  while (last.x - first.x >= ${MAX_FOOTPRINT} || last.y - first.y >= ${MAX_FOOTPRINT}) {
    first >>= 1;
    last >>= 1;
    level++;
  }
  float farthest = 0.0;
  for (int y = first.y; y <= last.y; y++) {
    for (int x = first.x; x <= last.x; x++) farthest = max(farthest, farthestAt(ivec2(x, y), level));
  }
  return farthest >= nearest;
}

void main() {
  int box = (int(gl_FragCoord.y) * ${FLAG_WIDTH} + int(gl_FragCoord.x)) * 4;
  result = vec4(mayShow(box), mayShow(box + 1), mayShow(box + 2), mayShow(box + 3));
}`

/** Merges the boxes' answers, four groups per pixel. */
const GROUP_MERGE_FRAGMENT = `
uniform sampler2D uBoxFlags;
uniform highp usampler2D uGroupBoxStart;
uniform int uFirstGroup, uEndGroup;
out vec4 result;
${TABLE_LOOKUP_GLSL}

float flagOf(int group) {
  if (group < uFirstGroup || group >= uEndGroup) return 0.0;
  int box = int(texelFetch(uGroupBoxStart, tableTexel(group), 0).r);
  int end = int(texelFetch(uGroupBoxStart, tableTexel(group + 1), 0).r);
  for (; box < end; box++) {
    int texel = box >> 2;
    if (texelFetch(uBoxFlags, ivec2(texel & ${FLAG_WIDTH - 1}, texel / ${FLAG_WIDTH}), 0)[box & 3] > 0.5) return 1.0 / 255.0;
  }
  return 0.0;
}

void main() {
  int group = (int(gl_FragCoord.y) * ${FLAG_WIDTH} + int(gl_FragCoord.x)) * 4;
  result = vec4(flagOf(group), flagOf(group + 1), flagOf(group + 2), flagOf(group + 3));
}`

/** A compiled fullscreen pass and its uniforms' locations. */
interface Pass {
  program: WebGLProgram
  uniform: (name: string) => WebGLUniformLocation | null
}

/** Compile a pass, or return null where the device refuses it. */
function createPass(gl: WebGL2RenderingContext, fragment: string): Pass | null {
  const program = gl.createProgram()
  const shaders = ([[gl.VERTEX_SHADER, FULLSCREEN_VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const).map(([type, source]) => {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, `#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n${source}`)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    return shader
  })
  gl.linkProgram(program)
  const linked = gl.getProgramParameter(program, gl.LINK_STATUS) as boolean
  const detail = linked ? '' : [...shaders.map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)].filter(Boolean).join('\n')
  for (const shader of shaders) gl.deleteShader(shader)
  if (!linked) {
    gl.deleteProgram(program)
    // No detail means the context is being lost, which reports every program as failed.
    if (detail) console.warn(`G-code preview culling is off, its shader failed: ${detail}`)
    return null
  }

  const locations = new Map<string, WebGLUniformLocation | null>()
  return {
    program,
    uniform: (name) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name))
      return locations.get(name)!
    }
  }
}

/** The textures that depend on the picture's size: a copy of its depth, and the pyramid. */
interface DepthPyramid {
  width: number
  height: number
  depth: WebGLTexture
  depthFramebuffer: WebGLFramebuffer
  /** Null for a picture without antialiasing, whose one depth per pixel is the whole truth. */
  cracks: CrackFinder | null
  /**
   * Even levels in the first texture, odd in the second. Building a level reads the one below it,
   * and a phone's WebView refuses to read and write one texture even at different levels.
   */
  textures: [WebGLTexture, WebGLTexture]
  levels: Array<{ framebuffer: WebGLFramebuffer; width: number; height: number }>
}

/** Where samples that see deeper are marked, and the readable copy of those marks. */
interface CrackFinder {
  /** Level 0 before correcting it. */
  guess: WebGLTexture
  guessTarget: WebGLFramebuffer
  /** One colour channel per entry of CRACK_DEPTHS, tested against the picture's own depth buffer. */
  marks: WebGLRenderbuffer
  marksTarget: WebGLFramebuffer
  resolved: WebGLTexture
  resolvedTarget: WebGLFramebuffer
}

/** Set up for the antialiased depth buffer of the framebuffer now bound, if that is what it has. */
function createCrackFinder(
  gl: WebGL2RenderingContext,
  { width, height, baseWidth, baseHeight }: { width: number; height: number; baseWidth: number; baseHeight: number }
): CrackFinder | null {
  const depthBuffer = gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME) as WebGLRenderbuffer | WebGLTexture | null
  if (!depthBuffer || !gl.isRenderbuffer(depthBuffer)) return null
  gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer)
  const samples = gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_SAMPLES) as number
  if (samples <= 1) return null

  const marks = gl.createRenderbuffer()
  gl.bindRenderbuffer(gl.RENDERBUFFER, marks)
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, width, height)
  const marksTarget = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, marksTarget)
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, marks)
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer)
  const resolved = createPlainTexture(gl, gl.RGBA8, width, height)
  const guess = createPlainTexture(gl, gl.R32F, baseWidth, baseHeight)
  return {
    guess,
    guessTarget: createTarget(gl, gl.COLOR_ATTACHMENT0, guess),
    marks,
    marksTarget,
    resolved,
    resolvedTarget: createTarget(gl, gl.COLOR_ATTACHMENT0, resolved)
  }
}

function powerOfTwoAbove(value: number): number {
  let power = 1
  while (power < value) power *= 2
  return power
}

/** A framebuffer drawing into one level of a texture. */
function createTarget(gl: WebGL2RenderingContext, attachment: number, texture: WebGLTexture, level = 0): WebGLFramebuffer {
  const framebuffer = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, level)
  return framebuffer
}

/** @param framebuffer the picture whose depth it will be built from. */
function createDepthPyramid(gl: WebGL2RenderingContext, framebuffer: WebGLFramebuffer | null, width: number, height: number): DepthPyramid {
  const baseWidth = powerOfTwoAbove(Math.ceil(width / 2))
  const baseHeight = powerOfTwoAbove(Math.ceil(height / 2))
  const levelCount = Math.log2(Math.max(baseWidth, baseHeight)) + 1
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  const cracks = createCrackFinder(gl, { width, height, baseWidth, baseHeight })
  // Must match the format three gives a render target's depth, or the copy is refused.
  const depth = createPlainTexture(gl, gl.DEPTH_COMPONENT24, width, height)
  const textures: [WebGLTexture, WebGLTexture] = [
    createPlainTexture(gl, gl.R32F, baseWidth, baseHeight, levelCount),
    createPlainTexture(gl, gl.R32F, baseWidth, baseHeight, levelCount)
  ]
  return {
    width,
    height,
    cracks,
    depth,
    depthFramebuffer: createTarget(gl, gl.DEPTH_ATTACHMENT, depth),
    textures,
    levels: Array.from({ length: levelCount }, (_, level) => ({
      framebuffer: createTarget(gl, gl.COLOR_ATTACHMENT0, textures[level & 1]!, level),
      width: Math.max(1, baseWidth >> level),
      height: Math.max(1, baseHeight >> level)
    }))
  }
}

function disposeDepthPyramid(gl: WebGL2RenderingContext, pyramid: DepthPyramid): void {
  for (const texture of [pyramid.depth, ...pyramid.textures]) gl.deleteTexture(texture)
  for (const framebuffer of [pyramid.depthFramebuffer, ...pyramid.levels.map((level) => level.framebuffer)]) {
    gl.deleteFramebuffer(framebuffer)
  }
  if (!pyramid.cracks) return
  gl.deleteRenderbuffer(pyramid.cracks.marks)
  gl.deleteTexture(pyramid.cracks.guess)
  gl.deleteTexture(pyramid.cracks.resolved)
  gl.deleteFramebuffer(pyramid.cracks.guessTarget)
  gl.deleteFramebuffer(pyramid.cracks.marksTarget)
  gl.deleteFramebuffer(pyramid.cracks.resolvedTarget)
}

/**
 * Prepare culling for one plate, or return null where the device cannot do it (the view then
 * simply draws everything).
 */
export function createBeadCulling(gl: WebGL2RenderingContext, records: BeadRecords): BeadCulling | null {
  const { groupBoxStart } = records
  const groupCount = groupBoxStart.length - 1
  const boxCount = records.boxes.length / BOX_STRIDE
  if (groupCount === 0 || boxCount === 0) return null
  // Drawing to float textures is optional in WebGL2, though every device tried has it.
  if (!gl.getExtension('EXT_color_buffer_float')) return null
  if (!tablesFit(gl, records.boxes.length / 4, groupBoxStart.length)) return null

  const passes = [PYRAMID_BASE_FRAGMENT, CRACK_FRAGMENT, CRACK_MERGE_FRAGMENT, PYRAMID_STEP_FRAGMENT, BOX_TEST_FRAGMENT, GROUP_MERGE_FRAGMENT]
    .map((fragment) => createPass(gl, fragment))
    .filter((pass) => pass !== null)
  const [pyramidBase, crackSearch, crackMerge, pyramidStep, boxTest, groupMerge] = passes
  if (!pyramidBase || !crackSearch || !crackMerge || !pyramidStep || !boxTest || !groupMerge) {
    for (const pass of passes) gl.deleteProgram(pass.program)
    return null
  }

  const boxTable = createTable(gl, 'rgba32f', records.boxes)
  const groupTable = createTable(gl, 'r32ui', groupBoxStart)
  const groupRows = Math.ceil(groupCount / FLAGS_PER_ROW)
  const boxFlags = createPlainTexture(gl, gl.RGBA8, FLAG_WIDTH, Math.ceil(boxCount / FLAGS_PER_ROW))
  const boxFlagsTarget = createTarget(gl, gl.COLOR_ATTACHMENT0, boxFlags)
  // Two of each: this test's answer and the previous one's.
  const groupFlags = [0, 1].map(() => {
    const texture = createPlainTexture(gl, gl.RGBA8, FLAG_WIDTH, groupRows)
    return {
      texture,
      framebuffer: createTarget(gl, gl.COLOR_ATTACHMENT0, texture),
      bytes: new Uint8Array(groupRows * FLAGS_PER_ROW)
    }
  })
  const vertexArray = gl.createVertexArray()
  let pyramid: DepthPyramid | null = null
  let current = 0
  let turn = 0

  const bind = (pass: Pass, name: string, unit: number, texture: WebGLTexture): void => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform1i(pass.uniform(name), unit)
  }
  const drawInto = (framebuffer: WebGLFramebuffer, width: number, height: number, firstRow = 0, endRow = height): void => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.viewport(0, 0, width, height)
    gl.scissor(0, firstRow, width, endRow - firstRow)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  const setLens = (pass: Pass, { near, far, perspective }: CameraLens): void => {
    gl.uniform1f(pass.uniform('uNear'), near)
    gl.uniform1f(pass.uniform('uFar'), far)
    gl.uniform1i(pass.uniform('uPerspective'), perspective ? 1 : 0)
  }

  /** Turn the guess at level 0 into the truth for every sample; see `CRACK_FRAGMENT`. */
  const correctGuess = ({ width, height, levels }: DepthPyramid, cracks: CrackFinder, lens: CameraLens): void => {
    gl.useProgram(crackSearch.program)
    bind(crackSearch, 'uGuess', 0, cracks.guess)
    setLens(crackSearch, lens)
    gl.bindFramebuffer(gl.FRAMEBUFFER, cracks.marksTarget)
    gl.scissor(0, 0, width, height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LESS)
    gl.depthMask(false)
    for (const [channel, millimetres] of CRACK_DEPTHS.entries()) {
      gl.colorMask(channel === 0, channel === 1, channel === 2, channel === 3)
      gl.uniform1f(crackSearch.uniform('uBeyond'), millimetres)
      drawInto(cracks.marksTarget, width, height)
    }
    gl.colorMask(true, true, true, true)
    gl.disable(gl.DEPTH_TEST)

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, cracks.marksTarget)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, cracks.resolvedTarget)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)

    gl.useProgram(crackMerge.program)
    bind(crackMerge, 'uGuess', 0, cracks.guess)
    bind(crackMerge, 'uCracks', 1, cracks.resolved)
    setLens(crackMerge, lens)
    gl.uniform2i(crackMerge.uniform('uSize'), width, height)
    drawInto(levels[0]!.framebuffer, levels[0]!.width, levels[0]!.height)
  }

  /** Step 1: copy the depth drawn so far and build the pyramid over it. */
  const buildPyramid = ({ framebuffer, width, height, lens }: BeadCullingInput): DepthPyramid => {
    if (pyramid && (pyramid.width !== width || pyramid.height !== height)) {
      disposeDepthPyramid(gl, pyramid)
      pyramid = null
    }
    pyramid ??= createDepthPyramid(gl, framebuffer, width, height)

    gl.disable(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, pyramid.depthFramebuffer)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST)
    gl.enable(gl.SCISSOR_TEST)

    const [base, ...rest] = pyramid.levels
    gl.useProgram(pyramidBase.program)
    bind(pyramidBase, 'uDepth', 0, pyramid.depth)
    gl.uniform2i(pyramidBase.uniform('uSize'), width, height)
    drawInto(pyramid.cracks?.guessTarget ?? base!.framebuffer, base!.width, base!.height)
    if (pyramid.cracks) correctGuess(pyramid, pyramid.cracks, lens)

    gl.useProgram(pyramidStep.program)
    for (const [index, level] of rest.entries()) {
      bind(pyramidStep, 'uFiner', 0, pyramid.textures[index & 1]!)
      gl.uniform1i(pyramidStep.uniform('uFinerLevel'), index)
      drawInto(level.framebuffer, level.width, level.height)
    }
    return pyramid
  }

  return {
    test: (input) => {
      const { firstGroup, endGroup, width, height } = input
      const previous = groupFlags[current]!
      current ^= 1
      const answer = groupFlags[current]!
      turn = (turn + 1) % RETEST_INTERVAL

      gl.bindVertexArray(vertexArray)
      for (const capability of [gl.DEPTH_TEST, gl.CULL_FACE, gl.BLEND, gl.STENCIL_TEST, gl.POLYGON_OFFSET_FILL, gl.SAMPLE_ALPHA_TO_COVERAGE]) {
        gl.disable(capability)
      }
      gl.colorMask(true, true, true, true)
      const { textures } = buildPyramid(input)

      // Step 2. Only the rows holding boxes of the groups asked about.
      const firstBox = groupBoxStart[firstGroup]!
      const endBox = groupBoxStart[endGroup]!
      gl.useProgram(boxTest.program)
      bind(boxTest, 'uEvenLevels', 0, textures[0])
      bind(boxTest, 'uOddLevels', 1, textures[1])
      bind(boxTest, 'uBoxes', 2, boxTable)
      bind(boxTest, 'uPrevious', 3, previous.texture)
      gl.uniformMatrix4fv(boxTest.uniform('uToClip'), false, input.toClip.elements)
      gl.uniform2i(boxTest.uniform('uSize'), width, height)
      gl.uniform1i(boxTest.uniform('uFirstBox'), firstBox)
      gl.uniform1i(boxTest.uniform('uEndBox'), endBox)
      gl.uniform1i(boxTest.uniform('uTurn'), input.trustPrevious ? turn : -1)
      const boxRows = Math.ceil(boxCount / FLAGS_PER_ROW)
      drawInto(boxFlagsTarget, FLAG_WIDTH, boxRows, Math.floor(firstBox / FLAGS_PER_ROW), Math.ceil(endBox / FLAGS_PER_ROW))

      // Step 3. All rows, so groups outside the range read as hidden rather than as left over.
      gl.useProgram(groupMerge.program)
      bind(groupMerge, 'uBoxFlags', 0, boxFlags)
      bind(groupMerge, 'uGroupBoxStart', 1, groupTable)
      gl.uniform1i(groupMerge.uniform('uFirstGroup'), firstGroup)
      gl.uniform1i(groupMerge.uniform('uEndGroup'), endGroup)
      drawInto(answer.framebuffer, FLAG_WIDTH, groupRows)

      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
      gl.readPixels(0, 0, FLAG_WIDTH, groupRows, gl.RGBA, gl.UNSIGNED_BYTE, answer.bytes)
      return answer.bytes
    },

    dispose: () => {
      if (pyramid) disposeDepthPyramid(gl, pyramid)
      for (const texture of [boxTable, groupTable, boxFlags, ...groupFlags.map((flags) => flags.texture)]) gl.deleteTexture(texture)
      for (const framebuffer of [boxFlagsTarget, ...groupFlags.map((flags) => flags.framebuffer)]) gl.deleteFramebuffer(framebuffer)
      for (const pass of passes) gl.deleteProgram(pass.program)
      gl.deleteVertexArray(vertexArray)
    }
  }
}

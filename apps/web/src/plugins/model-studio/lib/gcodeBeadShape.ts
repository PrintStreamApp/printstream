/**
 * The shape and colour rules of one printed bead, shared by both ways the preview draws them.
 *
 * `gcodeBeadMesh.ts` writes every bead out as triangles; `gcodeBeadRecords.ts` stores two points
 * per bead and lets the graphics chip build the same triangles. A plate must look identical either
 * way, so the cross-section, the rule for joining consecutive moves and the palette live here once.
 *
 * Pure: no THREE and no wording catalog, because both builders run in `gcodePreviewWorker.ts`.
 */
import { GCODE_FEATURE_COLORS, GCODE_FEATURE_ROLES } from './gcodeFeatureRoles'
import { DEFAULT_EXTRUSION_WIDTH, DEFAULT_LAYER_HEIGHT, type ParsedGcodeLayers } from './gcodeParse'

/**
 * Feature roles whose beads form vertical surfaces (walls, skirt loops, prime tower sides).
 * Their moire fade targets the layer stacking (vertical repetition -> horizontal macro normal);
 * every other role lies flat (top/bottom surfaces, infill, brim, support) and fades against the
 * in-plane bead repetition toward an upright macro normal. Untagged G-code (role 0) is treated
 * as wall since walls dominate the silhouette.
 */
const WALL_ROLES: ReadonlySet<number> = new Set([
  GCODE_FEATURE_ROLES.other,
  GCODE_FEATURE_ROLES.innerWall,
  GCODE_FEATURE_ROLES.outerWall,
  GCODE_FEATURE_ROLES.overhangWall,
  GCODE_FEATURE_ROLES.skirt,
  GCODE_FEATURE_ROLES.primeTower
])

/** Whether a role's beads lie flat, as 1 or 0, which is how both views hand it to the shader. */
export function liesFlat(role: number): 0 | 1 {
  return WALL_ROLES.has(role) ? 0 : 1
}

/**
 * Bead cross-section swept along each move: a closed rounded profile (flat bottom on the
 * layer below, bevelled/rounded top) defined once as perp offset `u` in [-1,1] x halfWidth,
 * height `v` in [0,1] x layerHeight, plus the outward normal of a matching ellipse. Normals
 * are explicit and SMOOTH: ring vertices shared between welded sections carry the mitered
 * direction, so a curved wall shades continuously like a cylinder instead of showing one
 * facet per G-code segment.
 */
export const BEAD_PROFILE: ReadonlyArray<readonly [u: number, v: number, nu: number, nv: number]> = [
  [-1.0, 0.0, -0.447, -0.894], [1.0, 0.0, 0.447, -0.894], // flat bottom on the layer below
  [0.88, 0.55, 0.975, 0.222], [0.45, 1.0, 0.22, 0.975],   // right wall + right top slope
  [-0.45, 1.0, -0.22, 0.975], [-0.88, 0.55, -0.975, 0.222] // left top slope + left wall
]

/** Triangles in one bead's sides; every open end adds {@link BEAD_CAP_TRIANGLES} more. */
export const BEAD_SIDE_TRIANGLES = BEAD_PROFILE.length * 2
/** Triangles closing one open end of a bead. */
export const BEAD_CAP_TRIANGLES = BEAD_PROFILE.length - 2

/** Endpoints of one path come from the same parsed values, so they agree to within this (mm). */
const WELD_EPSILON = 1e-3
/**
 * Bambu varies LINE_WIDTH slightly between wall moves; welds survive changes below this (mm) by
 * tapering the tube through an averaged joint ring instead of breaking into capped beads.
 */
const WELD_WIDTH_TOLERANCE = 0.1
/** Sharper joints than this fall back to capped ends (the miter offset would spike). */
const MITER_DOT_MIN = 0.5
/** Below this XY length (mm) a segment is degenerate: skipped, and it breaks any weld run. */
export const DEGENERATE_SEGMENT_LENGTH = 1e-4

/** The ring two welded beads share: its unit sideways direction and its half width (mm). */
export interface BeadJoint {
  px: number
  py: number
  halfWidth: number
}

/** A segment's bead width (mm), or the default when the G-code never stated one. */
export function beadWidthOf(parsed: ParsedGcodeLayers, segment: number): number {
  return parsed.extrusionWidths[segment]! || DEFAULT_EXTRUSION_WIDTH
}

/** A segment's bead height (mm), or the default when it is unknown. */
export function beadHeightOf(parsed: ParsedGcodeLayers, segment: number): number {
  return parsed.extrusionHeights[segment]! || DEFAULT_LAYER_HEIGHT
}

/**
 * Does the segment after `segment` continue the same bead?
 *
 * It does with a shared endpoint, the same feature, filament and height, a near width, and a bend
 * shallow enough to miter. The filament counts because a legend row can hide one filament: a ring
 * shared with the next one would stretch between a drawn bead and a hidden one. The shared ring is then emitted once, turned to the bisecting direction, so the
 * tube stays continuous instead of leaving a wedge gap at the bend; a small width change tapers
 * through the averaged ring.
 *
 * @param layerEnd one past the last segment of the layer; beads never join across layers.
 * @param nx unit sideways direction of `segment` in the bed plane.
 * @param joint filled with the shared ring when this returns true; untouched otherwise.
 */
export function joinsNextBead(
  parsed: ParsedGcodeLayers,
  segment: number,
  layerEnd: number,
  nx: number,
  ny: number,
  joint: BeadJoint
): boolean {
  const next = segment + 1
  if (next >= layerEnd) return false

  const { extrusionPositions: pos, extrusionWidths: widths, extrusionHeights: heights, extrusionRoles: roles, extrusionFilaments: filaments } = parsed
  const sameBead = roles[next] === roles[segment] &&
    filaments[next] === filaments[segment] &&
    Math.abs(widths[next]! - widths[segment]!) < WELD_WIDTH_TOLERANCE &&
    Math.abs(heights[next]! - heights[segment]!) < 1e-6
  if (!sameBead) return false

  const end = segment * 6 + 3
  const start = next * 6
  const sharedPoint = Math.abs(pos[start]! - pos[end]!) < WELD_EPSILON &&
    Math.abs(pos[start + 1]! - pos[end + 1]!) < WELD_EPSILON &&
    // Against this segment's START height: a bead is flat at the height it began.
    Math.abs(pos[start + 2]! - pos[segment * 6 + 2]!) < WELD_EPSILON
  if (!sharedPoint) return false

  let nextDx = pos[start + 3]! - pos[start]!
  let nextDy = pos[start + 4]! - pos[start + 1]!
  const nextLength = Math.hypot(nextDx, nextDy)
  if (nextLength < DEGENERATE_SEGMENT_LENGTH) return false
  nextDx /= nextLength
  nextDy /= nextLength

  // Sum of the two unit sideways directions: the bisector the shared ring lies along.
  let mx = nx - nextDy
  let my = ny + nextDx
  const miterLength = Math.hypot(mx, my)
  if (miterLength <= 1e-4) return false
  mx /= miterLength
  my /= miterLength
  const cosHalfAngle = mx * nx + my * ny
  if (cosHalfAngle <= MITER_DOT_MIN) return false

  joint.px = mx
  joint.py = my
  // Widened by 1/cos(half the bend) so the bead walls stay flush through it.
  joint.halfWidth = (beadWidthOf(parsed, segment) + beadWidthOf(parsed, next)) / 4 / cosHalfAngle
  return true
}

/**
 * sRGB byte -> linear byte, one entry per input value.
 *
 * Vertex colours bypass three's sRGB conversion, so the palette has to be linearized by hand.
 * A range view picks a fresh interpolated colour per segment, and doing that through
 * `new THREE.Color(...).convertSRGBToLinear()` would allocate once per segment (460k on a real
 * plate) inside a repaint the user is waiting on. Same transfer function as three's
 * `SRGBToLinear`, so the feature palette's bytes are unchanged from when it did use that.
 */
const SRGB_TO_LINEAR_BYTE = (() => {
  const table = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    const c = i / 255
    const linear = c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4)
    table[i] = Math.round(linear * 255)
  }
  return table
})()

/** An sRGB hex as packed LINEAR 0xRRGGBB, the space vertex colours are read in. */
export function linearColor(hex: number): number {
  return (SRGB_TO_LINEAR_BYTE[(hex >> 16) & 0xff]! << 16) |
    (SRGB_TO_LINEAR_BYTE[(hex >> 8) & 0xff]! << 8) |
    SRGB_TO_LINEAR_BYTE[hex & 0xff]!
}

/** Packed linear colour per feature role; index 0 is the fallback for a role it does not hold. */
export const LINEAR_FEATURE_COLORS: ReadonlyArray<number> = GCODE_FEATURE_COLORS.map(linearColor)

/** The feature-type colour of one role, packed linear. */
export function linearFeatureColor(role: number): number {
  return LINEAR_FEATURE_COLORS[role] ?? LINEAR_FEATURE_COLORS[0]!
}

/** Median of the positive entries of a bounded sample, with a fallback for empty input. */
function medianPositive(values: Float32Array, fallback: number): number {
  if (values.length === 0) return fallback
  const stride = Math.max(1, Math.floor(values.length / 1024))
  const sample: number[] = []
  for (let i = 0; i < values.length; i += stride) {
    if (values[i]! > 0) sample.push(values[i]!)
  }
  if (sample.length === 0) return fallback
  sample.sort((a, b) => a - b)
  return sample[Math.floor(sample.length / 2)]!
}

/**
 * Representative layer pitch (mm) for the moire fade: the median of a bounded sample of the
 * per-segment layer heights, robust to a few adaptive-height outliers. Exported for tests.
 */
export function representativeLayerHeight(heights: Float32Array): number {
  return medianPositive(heights, DEFAULT_LAYER_HEIGHT)
}

/** How often beads repeat (mm), which is what the distance fade in `gcodeBeadShading.ts` works from. */
export interface BeadPitch {
  layerHeight: number
  beadWidth: number
}

/** A print's typical bead spacing. */
export function beadPitchOf(parsed: ParsedGcodeLayers): BeadPitch {
  return {
    layerHeight: representativeLayerHeight(parsed.extrusionHeights),
    beadWidth: medianPositive(parsed.extrusionWidths, DEFAULT_EXTRUSION_WIDTH)
  }
}

/**
 * Folding a scale applied to a text part from OUTSIDE the Text tool into the text's own settings.
 *
 * A text part scaled with the part gizmo is larger on the plate than its record says: the record
 * still names the old size and the difference lives in the part's matrix. The Text tool rebuilds
 * the geometry from the record and, when the text is dragged, replaces the matrix with the
 * placement's own, so the scale was simply lost and the text snapped back to its recorded size.
 *
 * BambuStudio's answer (`GLGizmoText::absorb_text_scale_into_parameters`), kept here: the scale
 * moves into the settings and the matrix goes back to unscaled. Height scales the font size, the
 * text gap and the line gap; depth scales the thickness and the sink depth.
 *
 * **Opening the tool only changes what the panel shows.** The part keeps its scale until a rebuild
 * lands, and the commit takes it out together with the new mesh (`editorHostedTextCommit.ts`), so
 * a session that is closed, or whose rebuild fails, leaves the text exactly as it was.
 *
 * Exact for a uniform scale, which is what the gizmo applies unless an axis is dragged by itself.
 * A lopsided scale is read along the part's own Y (letter height) and Z (depth), which are the
 * text's axes for flat text at angle 0 and only approximate otherwise; a width-only stretch is not
 * a text setting at all, so it is not a user scale and stays in the matrix.
 */
import * as THREE from 'three'
import type { TextInfo } from '@printstream/shared/three-mf'
import type { EditorInstance } from './editorModel'
import { createThreeMfMatrix } from './threeMfScene'
import type { TextToolValue } from './textToolValue'

/** How far from 1 a scale may be and still count as unscaled. Decomposing a matrix is not exact. */
const UNSCALED_TOLERANCE = 1e-3

/** The scale a text part carries beyond its own, along letter height and depth. */
export interface TextUserScale {
  height: number
  depth: number
}

type HostPose = Pick<EditorInstance, 'rotation' | 'scale' | 'exactMatrix'>

/** The two fields of a text record that say how its part's matrix is to be read. */
export type TextRecordOrigin = Pick<TextInfo, 'surfaceType' | 'fontIndex'>

/**
 * Did BambuStudio write this record?
 *
 * Studio stamps `font_index="-1"` on every record it writes (`GLGizmoText.cpp:4130`) and this
 * editor never writes a negative index, so the stamp tells the two apart. It matters because the
 * two lay a text part out differently: Studio's matrix IS the text's frame (X along the reading
 * direction, Y up the letters, Z out of the surface, origin on the surface), while ours keeps the
 * angle in the vertices. A record from a Studio older than 2.0 carries a real index and is read as
 * ours; no file of that age was available to measure.
 */
export function isStudioTextRecord(record: Pick<TextInfo, 'fontIndex'>): boolean {
  return record.fontIndex < 0
}

/** Lengths of a matrix's three basis columns: how much it scales each of its own axes. */
function axisScales(matrix: THREE.Matrix4): THREE.Vector3 {
  const x = new THREE.Vector3()
  const y = new THREE.Vector3()
  const z = new THREE.Vector3()
  matrix.extractBasis(x, y, z)
  return new THREE.Vector3(x.length(), y.length(), z.length())
}

function isOne(value: number): boolean {
  return Math.abs(value - 1) < UNSCALED_TOLERANCE
}

function isUnscaled(scale: THREE.Vector3): boolean {
  return isOne(scale.x) && isOne(scale.y) && isOne(scale.z)
}

function isEven(scale: THREE.Vector3): boolean {
  return isOne(scale.y / scale.x) && isOne(scale.z / scale.x)
}

/**
 * A host's rotation and scale as one matrix, without its position.
 *
 * Object instances compose as translate, scale, rotate, so the rotation is applied first. One whose
 * shape those cannot describe says everything in its exact matrix.
 */
export function hostLinearMatrix(host: HostPose | null): THREE.Matrix4 {
  if (!host) return new THREE.Matrix4()
  if (host.exactMatrix) return createThreeMfMatrix(host.exactMatrix).setPosition(0, 0, 0)
  return new THREE.Matrix4().makeScale(host.scale.x, host.scale.y, host.scale.z)
    .multiply(new THREE.Matrix4().makeRotationFromEuler(host.rotation))
}

/**
 * The scale a user gave a text part, or null when it has none.
 *
 * `partMatrix` is the part's own transform under its host. How it is read depends on who built the
 * text, which `record` says:
 *
 * - **BambuStudio's text** is measured on the plate, host included, as Studio measures it
 *   (`GLGizmoText.cpp:3808`): its matrix carries the inverse of the host's scale.
 * - **Our flat text** is measured the same way, for the same reason. Put on a host that was
 *   stretched and then turned, it carries the inverse in its vertices and is measured by itself:
 *   its own scale is even then, where one that counters such a host never is.
 * - **Our surface text** carries the host's inverse scale in its vertices and an unscaled matrix,
 *   so it is measured by itself. A surface text that could not be seated is built flat and looks
 *   exactly like flat text here, which is why a surface record that is unscaled by EITHER reading
 *   is left alone: the two cannot be told apart from the matrix.
 *
 * Only letter height and depth are text settings. A part stretched along its width alone has no
 * user scale, as in Studio, and opens without changing anything.
 */
export function textPartUserScale(
  partMatrix: THREE.Matrix4,
  host: HostPose | null,
  record: TextRecordOrigin
): TextUserScale | null {
  const alone = axisScales(partMatrix)
  const onPlate = axisScales(hostLinearMatrix(host).multiply(partMatrix))
  const countersHost = !host?.exactMatrix || !isEven(alone)
  const measuredOnPlate = isStudioTextRecord(record) || (record.surfaceType === 'horizontal' && countersHost)
  if (!measuredOnPlate && (isUnscaled(alone) || isUnscaled(onPlate))) return null

  const scale = measuredOnPlate ? onPlate : alone
  if (isOne(scale.y) && isOne(scale.z)) return null
  return { height: scale.y, depth: scale.z }
}

/** The panel value with a user scale folded in, as Studio folds it. */
export function absorbTextScale(value: TextToolValue, scale: TextUserScale): TextToolValue {
  return {
    ...value,
    fontSize: value.fontSize * scale.height,
    textGap: value.textGap * scale.height,
    ...(value.lineGap ? { lineGap: value.lineGap * scale.height } : {}),
    thickness: value.thickness * scale.depth,
    embeddedDepth: value.embeddedDepth * scale.depth
  }
}

/**
 * A part scale with an absorbed user scale taken back out of it.
 *
 * Width is divided by the HEIGHT factor: the font size scales a letter in both of its planar axes,
 * so what remains along X is only the part of a stretch that was not uniform.
 */
export function withoutUserScale(partScale: THREE.Vector3, scale: TextUserScale): THREE.Vector3 {
  return new THREE.Vector3(partScale.x / scale.height, partScale.y / scale.height, partScale.z / scale.depth)
}

/**
 * Builds the text record, standalone mesh, and live added-part record for the editor's Text tool.
 *
 * Hosted text uses textPlacement.ts for geometry. Both paths record the resolved font face,
 * since the requested bold or italic cut may fall back to another face during loading.
 */
import type { Font } from 'opentype.js'
import { threeMfPartSubtypeCarriesFilament } from '@printstream/shared'
import { defaultTextInfo, type TextInfo } from '@printstream/shared/three-mf'
import type { EditorAddedPart } from './editorModel'
import { BUNDLED_FONTS, unitsPerEmForFace, type TextFontFace } from './textFonts'
import { buildTextSoup } from './textGeometry'
import { lineGapMmToFontUnits } from './textLayout'
import { textGeometryOptions, type TextToolValue } from './textToolValue'

/** Longest part or object name a text gives itself. */
const TEXT_PART_NAME_LENGTH = 40

/**
 * The name a text part takes from its text: one line, as BambuStudio names it.
 *
 * Line breaks become spaces because the name is shown in single-line lists and used as a file name
 * when the geometry is staged, and neither can hold a line break.
 */
export function textPartName(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').trim().slice(0, TEXT_PART_NAME_LENGTH)
}

export interface TextSurfaceHit {
  point: { x: number; y: number; z: number }
  normal: { x: number; y: number; z: number }
}

/**
 * Serialize the form with the face actually used. A standalone object has no host surface;
 * only hosted text records a pointed face for BambuStudio's placement gizmo.
 */
export function textInfoForTool(
  value: TextToolValue,
  face: TextFontFace,
  options: { standalone: boolean; hit?: TextSurfaceHit | null }
): TextInfo {
  // Studio re-derives hosted placement from this raycast (`TextInfo::m_rr`). Omitting a
  // known hit makes its gizmo reopen pointing at the origin instead of the chosen surface.
  const hit = options.standalone ? null : options.hit
  // The record stores the gap in the units of the face the text was built in, which is `face`.
  const lineGap = lineGapMmToFontUnits(value.lineGap ?? 0, value.fontSize, unitsPerEmForFace(face))
  return {
    ...defaultTextInfo(value.text, face.family),
    fontSize: value.fontSize,
    thickness: value.thickness,
    textGap: value.textGap,
    rotateAngle: value.rotateAngle,
    // A text that is its own model has no surface to sink into.
    embeddedDepth: options.standalone ? 0 : value.embeddedDepth,
    // Written only when set, as BambuStudio writes them, so a plain text's record stays as it was.
    ...(lineGap !== 0 ? { lineGap } : {}),
    ...(value.charRotation ? { charRotation: value.charRotation } : {}),
    ...(value.horizontalAlign && value.horizontalAlign !== 'center'
      ? { horizontalAlign: value.horizontalAlign }
      : {}),
    ...(value.verticalAlign && value.verticalAlign !== 'middle' ? { verticalAlign: value.verticalAlign } : {}),
    surfaceType: options.standalone ? 'horizontal' : value.surfaceMode,
    bold: value.bold,
    italic: value.italic,
    fontIndex: Math.max(0, BUNDLED_FONTS.findIndex((entry) => entry.id === face.id)),
    ...(hit ? {
      hitPosition: [hit.point.x, hit.point.y, hit.point.z] as [number, number, number],
      hitNormal: [hit.normal.x, hit.normal.y, hit.normal.z] as [number, number, number]
    } : {})
  }
}

/**
 * Make a standalone text object's soup rest on the bed. A hosted part stays centred around
 * its own origin instead, since textPlacement.ts seats that centre on the host surface.
 */
export function standaloneTextSoup(font: Font, value: TextToolValue): Float32Array {
  const soup = buildTextSoup(font, textGeometryOptions({ ...value, embeddedDepth: 0 }))
  if (soup.length === 0) return soup

  let minZ = Infinity
  for (let i = 2; i < soup.length; i += 3) minZ = Math.min(minZ, soup[i]!)
  for (let i = 2; i < soup.length; i += 3) soup[i] = soup[i]! - minZ
  return soup
}

type TextPartPlacement = Pick<EditorAddedPart, 'position' | 'rotation' | 'scale' | 'soup'>

/**
 * Rewrite a live text part with newly staged geometry. A pointer move supplies a complete new
 * placement from the same geometry answer, preventing a drag from swapping soup while keeping
 * an older transform. A form edit without a pointer keeps the part where the user left it.
 *
 * `keptPlacement` is the transform such an edit keeps (`textKeptPose.ts`), without a gizmo scale the
 * panel value has absorbed; null takes the placement's own. It is written here, with the mesh built
 * at the absorbed size, because the two are one fact: either alone shows the wrong size.
 */
export function updateAddedTextPart(options: {
  part: EditorAddedPart
  importId: string
  placement: TextPartPlacement
  value: TextToolValue
  textInfo: TextInfo
  keptPlacement: Omit<TextPartPlacement, 'soup'> | null
}): void {
  const { part, importId, placement, value, textInfo, keptPlacement } = options
  part.importId = importId
  part.soup = placement.soup
  part.subtype = value.operation
  part.name = textPartName(value.text)
  part.textInfo = textInfo
  const { position, rotation, scale } = keptPlacement ?? placement
  part.position.copy(position)
  part.rotation.copy(rotation)
  part.scale.copy(scale)
}

/** Create the first live part, retaining a saved baked part's placement when it is promoted. */
export function createAddedTextPart(options: {
  key: string
  importId: string
  placement: TextPartPlacement
  keptPlacement: Omit<TextPartPlacement, 'soup'> | null
  value: TextToolValue
  textInfo: TextInfo
  filamentId: number | null
}): EditorAddedPart {
  const { key, importId, placement, keptPlacement, value, textInfo, filamentId } = options
  return {
    key,
    importId,
    subtype: value.operation,
    name: textPartName(value.text),
    ...(threeMfPartSubtypeCarriesFilament(value.operation) ? { filamentId } : {}),
    position: keptPlacement?.position ?? placement.position,
    rotation: keptPlacement?.rotation ?? placement.rotation,
    // The computed scale counters the host's scale, keeping text size in plate millimetres.
    scale: keptPlacement?.scale ?? placement.scale,
    soup: placement.soup,
    textInfo
  }
}

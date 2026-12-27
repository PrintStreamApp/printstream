/**
 * The Text tool's panel value: what the user has described, independent of how it is realised.
 *
 * Its own module rather than living beside the panel component, because both the panel and the
 * editor need it and a component file that also exports constants and helpers breaks fast refresh.
 */
import type { SceneEditPartSubtype } from '@printstream/shared'
import {
  TEXT_INFO_DEFAULTS, textThicknessAboveSurface, type TextHorizontalAlign, type TextInfo, type TextSurfaceType, type TextVerticalAlign
} from '@printstream/shared/three-mf'
import { BUNDLED_FAMILIES, isFontFamilyAvailable, unitsPerEmForFamily } from './textFonts'
import type { TextGeometryOptions } from './textGeometry'
import { lineGapFontUnitsToMm } from './textLayout'

export interface TextToolValue {
  text: string
  family: string
  bold: boolean
  italic: boolean
  fontSize: number
  /** How far the letters reach above the surface, or into it for a Cut, mm. The sink depth is extra. */
  thickness: number
  textGap: number
  rotateAngle: number
  /** How far the letters also reach INTO the surface, mm. Studio's `embeded_depth`. */
  embeddedDepth: number
  surfaceMode: TextSurfaceType
  operation: SceneEditPartSubtype
  /**
   * Extra space between lines, mm. Absent means none.
   *
   * Millimetres here although the record stores font units, because that is what the user types and
   * what must stay put when the size changes, as it does in BambuStudio. The conversion happens at
   * the two edges: {@link textToolValueFromInfo} on the way in, `textInfoForTool` on the way out.
   */
  lineGap?: number
  /** Degrees each letter is turned about its own centre. Absent means upright. */
  charRotation?: number
  /** Which edge of every line sits on the text's anchor. Absent means the middle. */
  horizontalAlign?: TextHorizontalAlign
  /**
   * Which line sits on the anchor. Absent means the block is centred on it.
   *
   * Has no control, here or in BambuStudio; it is carried so that editing a record that names one
   * neither moves the text nor writes the default back over it.
   */
  verticalAlign?: TextVerticalAlign
}

/**
 * What a fresh session starts with, as BambuStudio does rather than an empty field.
 *
 * An empty field builds nothing, so the tool would open describing text the user cannot see; a
 * default means there is something on the model to look at and drag from the moment it opens,
 * which is the whole premise of create-then-edit.
 */
export const DEFAULT_TEXT = 'Text'

/**
 * Are two panel values the same text, described the same way?
 *
 * Used to tell a LOAD from an EDIT: the live-rebuild effect cannot otherwise distinguish the panel
 * being populated from a saved record (which must not move the text) from the user changing
 * something (which must).
 */
export function textToolValuesEqual(a: TextToolValue, b: TextToolValue): boolean {
  return a.text === b.text && a.family === b.family && a.bold === b.bold && a.italic === b.italic
    && a.fontSize === b.fontSize && a.thickness === b.thickness && a.textGap === b.textGap
    && a.rotateAngle === b.rotateAngle && a.embeddedDepth === b.embeddedDepth
    && a.surfaceMode === b.surfaceMode && a.operation === b.operation
    // Absent and the default are the same text, so an untouched record does not read as an edit.
    && (a.lineGap ?? 0) === (b.lineGap ?? 0) && (a.charRotation ?? 0) === (b.charRotation ?? 0)
    && (a.horizontalAlign ?? 'center') === (b.horizontalAlign ?? 'center')
    && (a.verticalAlign ?? 'middle') === (b.verticalAlign ?? 'middle')
}

/**
 * What the geometry builders need from the panel value.
 *
 * Their thickness is the whole body, so it is the panel's plus the sink depth, as in BambuStudio
 * (`EmbossJob.cpp:1287`).
 *
 * One mapping for the flat, standalone and surface paths, so a field added to the panel cannot
 * reach one of them and miss another.
 */
export function textGeometryOptions(value: TextToolValue): TextGeometryOptions {
  return {
    text: value.text,
    fontSize: value.fontSize,
    thickness: value.thickness + value.embeddedDepth,
    textGap: value.textGap,
    rotateAngle: value.rotateAngle,
    lineGap: value.lineGap,
    charRotation: value.charRotation,
    horizontalAlign: value.horizontalAlign,
    verticalAlign: value.verticalAlign
  }
}

/** How many lines the text has. A trailing line break counts, as it does in BambuStudio. */
export function textLineCount(text: string): number {
  return text.split('\n').length
}

/**
 * A fresh text's value: the settings the user last worked with, on the default word.
 *
 * A font that is not available here is the exception, since a new text in it could not be built. So
 * is the depth of an earlier text sunk deeper than it was thick, which no new text can have.
 *
 * The vertical alignment is dropped because nothing in the panel can set it back: carried over from
 * a record that named one, it would silently shift every text made afterwards.
 */
export function freshTextToolValue(current: TextToolValue): TextToolValue {
  const { verticalAlign: _verticalAlign, ...remembered } = current
  return {
    ...remembered,
    text: DEFAULT_TEXT,
    family: isFontFamilyAvailable(current.family) ? current.family : BUNDLED_FAMILIES[0]!,
    thickness: current.thickness > 0 ? current.thickness : TEXT_INFO_DEFAULTS.thickness
  }
}

/**
 * Re-open a saved text part in the panel, from the `<text_info>` it carries.
 *
 * The font FAMILY is the one field that can fail to resolve: a file may name a font this browser does
 * not have. The value keeps that name, so nothing is rebuilt in another face unannounced: the editor
 * finds no face for it and leaves the mesh as it is, and the panel says so and asks for a font.
 */
export function textToolValueFromInfo(info: TextInfo, subtype: SceneEditPartSubtype): TextToolValue {
  // For a font that is not here the units are the bundled faces', which most fonts share.
  const unitsPerEm = unitsPerEmForFamily(info.fontName, info.bold, info.italic)
  return {
    text: info.text,
    family: info.fontName,
    bold: info.bold,
    italic: info.italic,
    fontSize: info.fontSize,
    thickness: textThicknessAboveSurface(info),
    textGap: info.textGap,
    rotateAngle: info.rotateAngle,
    embeddedDepth: info.embeddedDepth,
    // `surfaceChar` is not offered (see the tool's development notes), but a file -- ours from before it was
    // withdrawn, or one Studio wrote -- can name it. Coerced to the mode it now behaves as, so the
    // picker shows what the text will actually do rather than blanking on a value it has no option
    // for. The record itself keeps whatever it said; only the panel is coerced.
    surfaceMode: info.surfaceType === 'surfaceChar' ? 'surface' : info.surfaceType,
    operation: subtype,
    ...(info.lineGap ? { lineGap: lineGapFontUnitsToMm(info.lineGap, info.fontSize, unitsPerEm) } : {}),
    ...(info.charRotation ? { charRotation: info.charRotation } : {}),
    ...(info.horizontalAlign ? { horizontalAlign: info.horizontalAlign } : {}),
    ...(info.verticalAlign ? { verticalAlign: info.verticalAlign } : {})
  }
}

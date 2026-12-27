/**
 * Fonts for the editor's Text tool: the bundled set, plus any file the user loads.
 *
 * The tool extrudes real glyph OUTLINES, which is why this fetches font FILES and parses them
 * rather than using the CSS webfonts the rest of the app renders with: a font loaded through CSS
 * exposes no outline data to script at all.
 *
 * The bundled faces are DejaVu subsets built by `scripts/dev/generate-text-tool-fonts.mjs` and
 * served from `public/`, each fetched when a text first uses it. They deliberately cover the Latin,
 * Greek and Cyrillic letters of the European languages and common punctuation only; anything beyond that is what "load your own font" is for, and
 * the panel names the characters a font lacks (`missingCharacters` in `textLayout.ts`).
 *
 * Parsed fonts are cached for the session because parsing is pure work on bytes that never change,
 * and re-parsing on every keystroke of the text field would be absurd.
 */
import { tr } from '../../../localization/i18n'
import opentype, { type Font } from 'opentype.js'

export interface TextFontFace {
  /** Stable id, also what a saved `text_info.font_index` refers to within {@link BUNDLED_FONTS}. */
  id: string
  family: string
  /** Whether this face IS the bold/italic cut, as opposed to being synthesised. */
  bold: boolean
  italic: boolean
  /** Fetch path under `public/`, or absent for a face the user loaded from disk. */
  url?: string
}

/**
 * The bundled faces. Order is a persisted contract in a mild sense: `text_info.font_index` records
 * a position here, so append rather than reorder, or a saved project reopens claiming a different
 * face than it was made with.
 */
export const BUNDLED_FONTS: readonly TextFontFace[] = [
  { id: 'dejavu-sans', family: 'DejaVu Sans', bold: false, italic: false, url: '/fonts/text-tool/dejavu-sans.ttf' },
  { id: 'dejavu-sans-bold', family: 'DejaVu Sans', bold: true, italic: false, url: '/fonts/text-tool/dejavu-sans-bold.ttf' },
  { id: 'dejavu-serif', family: 'DejaVu Serif', bold: false, italic: false, url: '/fonts/text-tool/dejavu-serif.ttf' },
  { id: 'dejavu-serif-bold', family: 'DejaVu Serif', bold: true, italic: false, url: '/fonts/text-tool/dejavu-serif-bold.ttf' },
  { id: 'dejavu-mono', family: 'DejaVu Sans Mono', bold: false, italic: false, url: '/fonts/text-tool/dejavu-mono.ttf' },
  { id: 'dejavu-mono-bold', family: 'DejaVu Sans Mono', bold: true, italic: false, url: '/fonts/text-tool/dejavu-mono-bold.ttf' }
]

/** The families a user picks between; the bold/italic checkboxes then choose the cut. */
export const BUNDLED_FAMILIES: readonly string[] = [...new Set(BUNDLED_FONTS.map((face) => face.family))]

/**
 * The bundled face for a family and weight, falling back to the family's regular cut.
 *
 * There is no synthetic emboldening here: a real bold cut is drawn, not smeared, and faking one by
 * offsetting contours is what BambuStudio's `boldness` slider does to a face that HAS no bold cut.
 * Returning the regular face is honest, and the UI disables the checkbox to say so.
 */
export function bundledFace(family: string, bold: boolean, italic: boolean): TextFontFace | null {
  const inFamily = BUNDLED_FONTS.filter((face) => face.family === family)
  return inFamily.find((face) => face.bold === bold && face.italic === italic)
    ?? inFamily.find((face) => face.bold === bold)
    ?? inFamily.find((face) => !face.bold && !face.italic)
    ?? null
}

/**
 * The face a family and weight resolve to: a face the user loaded under that family name, else the
 * bundled cut. Null when the family is neither.
 */
export function textFaceFor(
  family: string,
  bold: boolean,
  italic: boolean,
  userFaces: readonly TextFontFace[]
): TextFontFace | null {
  return userFaces.find((face) => face.family === family) ?? bundledFace(family, bold, italic)
}

/** Whether a family ships the requested cut, so the UI can disable a checkbox that would do nothing. */
export function hasBundledCut(family: string, bold: boolean, italic: boolean): boolean {
  return BUNDLED_FONTS.some((face) => face.family === family && face.bold === bold && face.italic === italic)
}

const parsed = new Map<string, Font>()
/**
 * Faces loaded from the user's files, by id. Kept for as long as the page is open, so a text made
 * with one finds it again however often the editor or the tool is closed in between.
 */
const userFaces = new Map<string, TextFontFace>()

/** The faces the user has loaded so far, in the order they were loaded. */
export function loadedUserFaces(): TextFontFace[] {
  return [...userFaces.values()]
}

/** Can a text in this family be built here: is it bundled, or has its font file been loaded? */
export function isFontFamilyAvailable(family: string): boolean {
  return BUNDLED_FAMILIES.includes(family) || loadedUserFaces().some((face) => face.family === family)
}

/** Units per em of every bundled face. They are all cuts of DejaVu, which is drawn on 2048. */
export const BUNDLED_UNITS_PER_EM = 2048

/**
 * Units per em of the face a family and weight resolve to, without waiting for a download.
 *
 * A saved line gap is stored in font units and the panel edits millimetres, so reopening text has
 * to convert before any font has been fetched. A face parsed this session answers for itself; a
 * bundled face not yet fetched answers with the bundled constant, which a test checks against the
 * shipped files.
 */
export function unitsPerEmForFamily(family: string, bold: boolean, italic: boolean): number {
  const face = textFaceFor(family, bold, italic, loadedUserFaces())
  return (face ? parsed.get(face.id)?.unitsPerEm : undefined) ?? BUNDLED_UNITS_PER_EM
}

/** Units per em of one resolved face; the bundled constant until its file has been parsed. */
export function unitsPerEmForFace(face: TextFontFace): number {
  return parsed.get(face.id)?.unitsPerEm ?? BUNDLED_UNITS_PER_EM
}

/** Parse font bytes, throwing a message worth showing rather than opentype's internal one. */
function parseFont(bytes: ArrayBuffer, label: string): Font {
  try {
    return opentype.parse(bytes)
  } catch {
    throw new Error(tr('editor.text.font-parse-failed', { family: label }))
  }
}

/** Bundled faces on their way, by id, so the panel and the geometry asking at once fetch one file. */
const loading = new Map<string, Promise<Font>>()

/** Load and parse a bundled face, memoized for the session. A failed load can be tried again. */
export async function loadBundledFont(face: TextFontFace): Promise<Font> {
  const cached = parsed.get(face.id)
  if (cached) return cached
  const pending = loading.get(face.id) ?? fetchBundledFont(face).finally(() => { loading.delete(face.id) })
  loading.set(face.id, pending)
  return pending
}

async function fetchBundledFont(face: TextFontFace): Promise<Font> {
  if (!face.url) throw new Error(tr('editor.text.font-not-bundled', { family: face.family }))
  const response = await fetch(face.url)
  if (!response.ok) throw new Error(tr('editor.text.font-load-failed', { family: face.family, status: response.status }))
  const font = parseFont(await response.arrayBuffer(), face.family)
  parsed.set(face.id, font)
  return font
}

/**
 * Register a font file the user picked from disk. Returns the face to select.
 *
 * The id is derived from the file name and size rather than being random, so re-loading the same
 * file in one session reuses the parse instead of accumulating duplicates in the picker.
 */
export async function loadUserFont(file: File): Promise<TextFontFace> {
  const id = `user:${file.name}:${file.size}`
  const bytes = await file.arrayBuffer()
  const font = parseFont(bytes, file.name)
  parsed.set(id, font)
  // 2.x groups names by platform; there is no top-level `names.fontFamily`.
  const family = font.names.windows?.fontFamily?.en
    ?? font.names.macintosh?.fontFamily?.en
    ?? font.names.unicode?.fontFamily?.en
    ?? file.name.replace(/\.[^.]+$/, '')
  const face: TextFontFace = { id, family, bold: false, italic: false }
  userFaces.set(id, face)
  return face
}

/** A face already parsed this session, bundled or user-loaded. */
export function parsedFont(id: string): Font | null {
  return parsed.get(id) ?? null
}

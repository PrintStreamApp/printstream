/**
 * Names the part whose painting makes an edit too large to send.
 *
 * Saving and slicing from the editor write the project file in the browser, so neither sends the
 * painting as a request. Applying the editor's changes to the slice settings does: that request is
 * refused over a size (`PROJECT_EDIT_JSON_LIMITS`), and the refusal cannot say what caused it.
 */
import {
  exceedsJsonLimits,
  MAX_PAINT_CODE_LENGTH,
  PROJECT_EDIT_JSON_LIMITS,
  type SceneEdit
} from '@printstream/shared'
import { addedPartHostId, addedPartPaintKey, effectiveAddedParts, type EditorState } from './editorModel'
import { TRIANGLE_PAINT_SOURCES } from './meshParseCore'

/** Room for the rest of the request: the target, its presets' names and the setting overrides. */
const REST_OF_REQUEST_BYTES = 256 * 1024

/** What a painted triangle costs beyond its code: its number, the quotes and the separators. */
const CHARACTERS_PER_TRIANGLE = 10

/** The painting of one object or added part. */
interface PaintedPart {
  name: string
  characters: number
  longestCode: number
}

/** Every object and added part on the plates with the painting this session holds for it. */
function paintedParts(state: EditorState): PaintedPart[] {
  const parts = new Map<string, PaintedPart>()
  const add = (id: string, name: string, belongs: (paintKey: string) => boolean) => {
    if (parts.has(id)) return
    const part: PaintedPart = { name, characters: 0, longestCode: 0 }
    for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
      for (const [paintKey, codes] of Object.entries(state[userDataKey] ?? {})) {
        if (!belongs(paintKey)) continue
        for (const code of Object.values(codes)) {
          part.characters += code.length + CHARACTERS_PER_TRIANGLE
          part.longestCode = Math.max(part.longestCode, code.length)
        }
      }
    }
    parts.set(id, part)
  }

  for (const instance of state.plates.flatMap((plate) => plate.instances)) {
    const hostId = addedPartHostId(instance)
    if (hostId != null) add(`object:${hostId}`, instance.name, (paintKey) => paintKey.startsWith(`${hostId}:`))
    for (const part of effectiveAddedParts(state, instance)) {
      add(`part:${part.importId}`, part.name, (paintKey) => paintKey === addedPartPaintKey(part.importId))
    }
  }
  return [...parts.values()].sort((a, b) => b.characters - a.characters)
}

/**
 * The name of the part to blame when `edit` cannot be sent because of its painting, or null when it
 * can be, or when something other than painting is what makes it large.
 */
export function partWithTooMuchPaintToSend(state: EditorState, edit: SceneEdit): string | null {
  const parts = paintedParts(state)
  const overlong = parts.find((part) => part.longestCode > MAX_PAINT_CODE_LENGTH)
  if (overlong) return overlong.name

  const most = parts[0]
  if (!most || most.characters === 0) return null
  const bytes = new TextEncoder().encode(JSON.stringify(edit))
  const room = PROJECT_EDIT_JSON_LIMITS.maxBytes - REST_OF_REQUEST_BYTES
  const isTooLarge = bytes.length > room || exceedsJsonLimits(bytes, PROJECT_EDIT_JSON_LIMITS)
  if (!isTooLarge) return null
  // Blame painting only when the edit would fit without it.
  const painted = parts.reduce((total, part) => total + part.characters, 0)
  return bytes.length - painted <= room ? most.name : null
}

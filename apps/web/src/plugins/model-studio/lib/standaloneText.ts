/**
 * Which objects ARE a text: made by the Text tool with nothing selected, or opened from a file whose
 * object is one text and nothing else. BambuStudio's `is_the_only_one_part`.
 *
 * Such a text is edited as an object, standing on the bed, never as a part of the object it is itself.
 */
import { canonicalThreeMfPartSubtype } from '@printstream/shared'
import type { TextInfo } from '@printstream/shared/three-mf'
import type { EditorInstance } from './editorModel'

/** The 3MF transform's linear part, row by row, of a part that is neither turned nor scaled. */
const UPRIGHT = [1, 0, 0, 0, 1, 0, 0, 0, 1]

/**
 * What the object was typed from, or null when it is not a text of its own.
 *
 * A saved text turned or scaled INSIDE its object, as BambuStudio can write it, is left to the part
 * route, which keeps such a placement; replacing the object's geometry would lose it.
 */
export function standaloneTextInfo(instance: EditorInstance | null | undefined): TextInfo | null {
  if (!instance) return null
  if (instance.textInfo) return instance.textInfo
  if (instance.source.kind !== 'object' || instance.parts.length !== 1) return null

  const [part] = instance.parts
  if (!part?.textInfo || canonicalThreeMfPartSubtype(part.subtype) !== 'normal_part') return null
  const isUpright = UPRIGHT.every((value, index) => Math.abs((part.transform[index] ?? value) - value) < 1e-6)
  return isUpright ? part.textInfo : null
}

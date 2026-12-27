/**
 * Which objects ARE an SVG artwork: added by the SVG tool with nothing selected, or opened from a file
 * whose object prints one artwork and nothing else. BambuStudio's `is_the_only_one_part`, asked of the
 * whole drawing because one drawing can be several parts here.
 *
 * Such an artwork opens from the object itself. It has no surface to lie on and cannot become a cut or
 * a modifier, because nothing would be left to print.
 */
import { canonicalThreeMfPartSubtype, isNonRenderableThreeMfPartSubtype } from '@printstream/shared'
import type { SvgPartRecord } from '@printstream/shared/three-mf'
import { addedPartHostId, type EditorInstance, type EditorState } from './editorModel'

export interface StandaloneArtwork {
  record: SvgPartRecord
  hostId: number
  /** The saved part the record is on, or null for one added this session. */
  savedPartIndex: number | null
}

/** The artwork an object consists of, or null when it prints anything else as well. */
export function standaloneArtwork(
  state: EditorState | null, instance: EditorInstance | null | undefined
): StandaloneArtwork | null {
  const hostId = instance ? addedPartHostId(instance) : null
  if (!instance || hostId == null) return null
  // A mesh that is not listed as a part is the object's body, which is no artwork.
  if (instance.parts.length === 0 && !instance.bodyRemoved) return null

  const printed = [
    ...instance.parts.map((part) => ({ subtype: part.subtype, record: part.svgPart, savedPartIndex: part.partIndex })),
    ...(state?.addedParts?.[hostId] ?? []).map((part) => ({ subtype: part.subtype, record: part.svgPart, savedPartIndex: null }))
  ].filter((part) => !isNonRenderableThreeMfPartSubtype(canonicalThreeMfPartSubtype(part.subtype)))

  const [first] = printed
  if (!first?.record) return null
  const { record, savedPartIndex } = first
  return printed.every((part) => part.record?.entryPath === record.entryPath) ? { record, hostId, savedPartIndex } : null
}

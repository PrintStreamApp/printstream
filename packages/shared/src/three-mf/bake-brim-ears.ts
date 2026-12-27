/**
 * What a bake writes to `Metadata/brim_ear_points.txt`.
 *
 * The file's format and coordinates belong to `brim-ear-points.ts`. This decides WHEN a save writes
 * the ears itself: whenever the edit carries them, and also when the ears the project came with would
 * otherwise land in the wrong place, because an older PrintStream wrote them or because this save
 * changes the parts their position is measured from.
 */
import type { SceneEdit, SceneEditObjectBrimEars } from '../slicing.js'
import type { buildEditedThreeMfDocuments } from './bake-documents.js'
import {
  brimEarOrigin,
  brimEarsNameParts,
  parseBrimEarPoints,
  serializeBrimEarPoints,
  type BrimEarOriginSource
} from './brim-ear-points.js'
import { remapObjectOrdinalSidecar } from './object-ordinal-sidecars.js'
import { parseRootModelComponents, parseRootModelObjectIdOrder } from './scene-parser.js'

type BakedDocuments = ReturnType<typeof buildEditedThreeMfDocuments>

interface BrimEarBake {
  /** The edit with every object copy already resolved to the id it was written as. */
  edit: SceneEdit
  baseModelXml: string
  /** The project's own ears, or null when it has none. */
  baseText: string | null
  documents: BakedDocuments
  subModelEntries: ReadonlyMap<string, string>
}

/**
 * The objects whose mesh a bake has to see to place their ears: those with ears and a single part,
 * or that this edit may leave with a single part.
 */
export function objectsNeedingBrimEarOrigin(edit: SceneEdit, baseModelXml: string, baseText: string | null): Set<number> {
  const withEars = new Set([
    ...(edit.brimEars ?? []).filter((entry) => entry.points.length > 0).map((entry) => entry.objectId),
    ...parseBrimEarPoints(baseText, baseModelXml).keys()
  ])
  const componentsByObjectId = parseRootModelComponents(baseModelXml)
  const losingParts = new Set((edit.removedParts ?? []).map((entry) => entry.objectId))
  return new Set([...withEars].filter((id) => componentsByObjectId.get(id)?.length === 1 || losingParts.has(id)))
}

/**
 * The project's own ears in object coordinates, or null when the file can be carried over as it is.
 * BambuStudio's file can, unless this save changes an object's parts.
 */
function carriedBrimEars({ edit, baseModelXml, baseText, documents }: BrimEarBake): SceneEditObjectBrimEars[] | null {
  if (!baseText) return null
  const namesParts = brimEarsNameParts(baseText)
  const partsChange = Boolean(edit.addedParts?.length || edit.removedParts?.length || edit.partMeshReplacements?.length)
  if (namesParts && !partsChange) return null

  // An ear on a named part follows that part, so it is read against the parts as they are saved.
  // Every other ear is read against the project it was written for.
  const earsByObjectId = namesParts
    ? parseBrimEarPoints(
        remapObjectOrdinalSidecar(
          baseText,
          parseRootModelObjectIdOrder(baseModelXml),
          parseRootModelObjectIdOrder(documents.modelXml),
          'profileText',
          documents.volumeLayouts
        ),
        documents.modelXml
      )
    : parseBrimEarPoints(baseText, baseModelXml)
  return [...earsByObjectId].map(([objectId, points]) => ({ objectId, points }))
}

/** Where to find each saved object's mesh: a file this bake adds, a mesh it replaces, or the project's own. */
function originSource({ documents, subModelEntries }: BrimEarBake): BrimEarOriginSource {
  const added = new Map(documents.partFileEntries.map((entry) => [entry.name, entry.content]))
  return {
    modelXml: documents.modelXml,
    modelSettingsXml: documents.modelSettingsXml,
    subModelXml: (entryPath) => added.get(entryPath) ?? subModelEntries.get(entryPath),
    replacedMeshCentre: (component) => {
      const bounds = documents.partMeshReplacementsByEntry.get(component.entryPath)?.get(component.objectId)?.bounds
      if (!bounds) return undefined
      const middle = (axis: 'x' | 'y' | 'z') => (bounds.min[axis] + bounds.max[axis]) / 2
      return { x: middle('x'), y: middle('y'), z: middle('z') }
    }
  }
}

/** The file's new text, '' to clear it, or null to carry the project's own over. */
export function planBrimEarPoints(bake: BrimEarBake): string | null {
  const { edit, documents } = bake
  // Ears on a not-yet-saved import are keyed by import, so give them the id the import baked as.
  const importEars = (edit.importBrimEars ?? []).flatMap((entry) => {
    const objectId = documents.importIdToObjectId.get(entry.importId)
    return objectId != null ? [{ objectId, points: entry.points }] : []
  })
  // The edit's set is complete, so it replaces the project's. Without one, the project's ears stay.
  const projectEars = edit.brimEars ?? carriedBrimEars(bake)
    ?? (importEars.length > 0 ? [...parseBrimEarPoints(bake.baseText, bake.baseModelXml)].map(([objectId, points]) => ({ objectId, points })) : null)
  if (projectEars === null) return null

  const source = originSource(bake)
  return serializeBrimEarPoints([...projectEars, ...importEars], documents.modelXml, (objectId) => brimEarOrigin(source, objectId))
}

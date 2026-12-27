/**
 * A new object that is nothing but its parts, as every BambuStudio object is.
 *
 * An unsaved object here is an import with one mesh as its body, and a body has no name, placement or
 * authoring record of its own. An object made of parts gets a mesh that counts as removed, and all it
 * shows and saves is added parts, which do have them.
 */
import type { EditorImportStore } from './editorImportStore'
import { instanceFromStagedImport, type EditorInstance } from './editorModel'
import { triangleSoupToBinaryStl } from './meshCut'

/** The smallest closed mesh there is: four triangles, facing outwards. */
const PLACEHOLDER_SOUP = new Float32Array([
  [0, 0, 0, 0, 1, 0, 1, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 0, 1],
  [0, 0, 0, 0, 0, 1, 0, 1, 0],
  [1, 0, 0, 0, 1, 0, 0, 0, 1]
].flat())

/**
 * Stage the import that gives the object its identity before a save and return the object, not yet on
 * a plate. The caller adds its parts under `addedPartHostId`.
 */
export async function stagePartsOnlyObject(
  store: Pick<EditorImportStore, 'stageFile' | 'meshUrl'>, name: string
): Promise<EditorInstance> {
  const file = new File([triangleSoupToBinaryStl(PLACEHOLDER_SOUP)], 'parts.stl', { type: 'application/octet-stream' })
  const object = instanceFromStagedImport(await store.stageFile(file, 'part'), store.meshUrl)
  object.name = name
  object.nameOverridden = true
  object.bodyRemoved = true
  object.parts = []
  return object
}

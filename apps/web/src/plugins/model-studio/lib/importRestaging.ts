/**
 * Stages a second, independent copy of a model that is still an unsaved import.
 *
 * An import's removed parts, part types and paint are all saved against its `importId`, so two
 * objects may only diverge once each has an import of its own. Copying the merged STL is not enough
 * for an assembly: it would come back as ONE solid, and every part ordinal the editor holds would
 * then name nothing. An assembly is therefore staged again solid by solid, in the same order.
 */
import { buildVanillaThreeMfEntries } from '@printstream/shared/three-mf'
import { parseStlGeometryAsync } from './meshParseClient'
import type { EditorImportStore } from './editorImportStore'
import type { EditorInstance } from './editorModel'
import { zipArchiveEntries } from './zipArchiveClient'

type RestagingStore = Pick<EditorImportStore, 'fetchMesh' | 'stageFile'>

/** How many solids the staged import holds, counting parts deleted from the object since. */
export function importSolidCount(instance: EditorInstance, removedPartIndexes: readonly number[] = []): number {
  const indexes = [...instance.parts.map((part) => part.partIndex), ...removedPartIndexes]
  return indexes.length === 0 ? 1 : Math.max(...indexes) + 1
}

/** Read one solid of a staged import back as triangle corners, nine numbers per triangle. */
async function readSolidTriangles(store: RestagingStore, importId: string, partIndex: number): Promise<Float32Array> {
  const bytes = await store.fetchMesh(importId, partIndex)
  const geometry = await parseStlGeometryAsync(new Uint8Array(bytes))
  const flat = geometry.index ? geometry.toNonIndexed() : geometry
  const triangles = Float32Array.from(flat.getAttribute('position').array)

  if (flat !== geometry) flat.dispose()
  geometry.dispose()
  return triangles
}

/**
 * Stage a copy of `instance`'s import and return the copy's import id.
 *
 * Staged as a `part`, which keeps the coordinates the source was staged with, so the copy renders
 * exactly where the source does. Rejects when the source mesh is gone or cannot be staged again.
 */
export async function restageInstanceImport(
  store: RestagingStore,
  instance: EditorInstance,
  removedPartIndexes: readonly number[] = []
): Promise<string> {
  if (instance.source.kind !== 'import') throw new Error('Only an imported model can be staged again')
  const { importId } = instance.source
  const name = instance.name || 'copy'
  const solidCount = importSolidCount(instance, removedPartIndexes)

  if (solidCount < 2) {
    const bytes = await store.fetchMesh(importId)
    const file = new File([bytes], `${name}.stl`, { type: 'application/octet-stream' })
    return (await store.stageFile(file, 'part')).importId
  }

  const solids = await Promise.all(Array.from({ length: solidCount }, async (_unused, index) => ({
    name: instance.parts.find((part) => part.partIndex === index)?.name ?? `${name}_${index + 1}`,
    triangles: await readSolidTriangles(store, importId, index)
  })))
  const encoder = new TextEncoder()
  const entries = Object.fromEntries(Object.entries(buildVanillaThreeMfEntries(solids))
    .map(([entryName, content]) => [entryName, encoder.encode(content)]))
  // The archive only exists for one hop into staging, so compressing it would just cost time.
  const archive = await zipArchiveEntries(entries, 0)
  const file = new File([archive.slice().buffer as ArrayBuffer], `${name}.3mf`, { type: 'application/octet-stream' })
  const staged = await store.stageFile(file, 'part')

  // A dropped solid would shift every later part onto the wrong geometry.
  if (staged.parts.length !== solidCount) throw new Error('The copied model lost some of its parts')
  return staged.importId
}

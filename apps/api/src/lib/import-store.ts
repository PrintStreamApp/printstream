/**
 * Transient, workspace-scoped store for foreign geometry staged by the 3D editor.
 *
 * When a user imports an STL/STEP (from disk or the library), it is parsed to a mesh and held here
 * keyed by a generated `importId`. The editor references the import by id in its `SceneEdit`; the
 * mesh is baked into the output 3MF only when the arrangement is sliced or saved. Entries are
 * deliberately ephemeral (in-memory, LRU + TTL). An editor keeps the file behind everything it
 * stages and puts an import that was dropped here back under the same id, so a restart, the two hours
 * or another large project costs an open session time and no work.
 */
import { randomUUID } from 'node:crypto'
import { MAX_ADDED_PARTS, MemoryLruCache, sceneEditImportIds, type ImportNormalization, type SceneEdit, type StagedImport, type StagedImportFormat, text } from '@printstream/shared'
import { meshVolume, prepareStagedImportMesh, stagedSourceOffset } from '@printstream/shared/three-mf'
import { badRequest } from './http-error.js'
import type { ImportedMesh } from './mesh-import.js'
import type { ImportedObjectInput } from './three-mf.js'

interface StagedImportRecord {
  importId: string
  workspaceId: string
  name: string
  format: StagedImportFormat
  mesh: ImportedMesh
}

/**
 * Splitting or assembling an object stages every piece on its own, and the editor lets one project
 * hold `MAX_ADDED_PARTS` added parts (`lib/addedPartLimit.ts`), so there is room for a few such
 * projects at a time.
 */
const STAGED_IMPORT_MAX_ENTRIES = MAX_ADDED_PARTS * 4
/**
 * What bounds the memory: triangles held in all, over every workspace. A triangle takes about 36
 * bytes in a closed mesh and 96 when no corner is shared, so a full store is about 1.4 GB, and 3.8 GB
 * in the worst case. The newest import always stays.
 */
const STAGED_IMPORT_MAX_TRIANGLES = 40_000_000
const STAGED_IMPORT_TTL_MS = 2 * 60 * 60 * 1000

const store = new MemoryLruCache<string, StagedImportRecord>({
  maxEntries: STAGED_IMPORT_MAX_ENTRIES,
  weight: { max: STAGED_IMPORT_MAX_TRIANGLES, of: (record) => heldTriangles(record.mesh) },
  ttlMs: STAGED_IMPORT_TTL_MS,
  renewOnRead: true
})

/** Triangles an import takes memory for. An assembly holds its solids beside the merged mesh. */
export function heldTriangles(mesh: ImportedMesh): number {
  const meshes = new Set([mesh, ...(mesh.parts ?? []).map((part) => part.mesh)])
  return [...meshes].reduce((total, held) => total + held.indices.length / 3, 0)
}

function toSummary(record: StagedImportRecord): StagedImport {
  // A multi-solid import lists its named solids; a single-solid one lists itself as one
  // part named after the import, so the editor always has a uniform `parts` array.
  const parts = record.mesh.parts && record.mesh.parts.length > 1
    ? record.mesh.parts.map((part) => ({
        name: part.name,
        triangleCount: Math.floor(part.mesh.indices.length / 3),
        bounds: part.mesh.bounds,
        // A 3MF import's helper volumes keep their type so the editor renders them as aids
        // rather than printed geometry (the bake re-reads it from the record, not from here).
        subtype: part.subtype ?? null,
        ...stagedSourceOffset(part.mesh)
      }))
    : [{ name: record.name, triangleCount: Math.floor(record.mesh.indices.length / 3), bounds: record.mesh.bounds, subtype: null, ...stagedSourceOffset(record.mesh) }]
  return {
    importId: record.importId,
    name: record.name,
    format: record.format,
    triangleCount: Math.floor(record.mesh.indices.length / 3),
    bounds: record.mesh.bounds,
    volume: meshVolume(record.mesh),
    ...(record.mesh.triangleCornerColors
      ? { sourceColorMode: record.mesh.sourceColorMode ?? 'vertex' as const }
      : {}),
    parts
  }
}

/** Stage a parsed mesh and return its summary (id + bounds + triangle count). */
export function stageImport(input: {
  workspaceId: string
  name: string
  format: StagedImportFormat
  mesh: ImportedMesh
  /** See {@link ImportNormalization}: only a whole OBJECT is rebased, never a part. */
  normalize: ImportNormalization
  /** The id of an import that was dropped here, to put it back. A new one gets an id of its own. */
  importId?: string
}): StagedImport {
  const known = input.importId === undefined ? undefined : store.get(input.importId)
  if (known && known.workspaceId !== input.workspaceId) throw badRequest(text('validation.request-invalid'))

  // Normalised HERE, before anything can read it, so the editor's mesh fetch and the bake's
  // `resolveSceneEditImports` see the same geometry: rebasing in either reader alone would put the
  // two out of step by the offset. Scoped to `object` because an added PART is centred on every
  // axis by its caller and placed by that point inside its host.
  // The same call also settles a coloured model's triangle list, so the STL the editor fetches,
  // the colour sidecar and the mesh the bake writes count the same triangles.
  prepareStagedImportMesh(input.mesh, input.normalize)
  const record: StagedImportRecord = {
    importId: input.importId ?? randomUUID(),
    workspaceId: input.workspaceId,
    name: input.name,
    format: input.format,
    mesh: input.mesh
  }
  store.set(record.importId, record)
  return toSummary(record)
}

/** Fetch a staged import's full record, scoped to the owning workspace. */
export function getStagedImport(importId: string, workspaceId: string): StagedImportRecord | null {
  const record = store.get(importId)
  if (!record || record.workspaceId !== workspaceId) return null
  return record
}

/** Which of these imports this workspace no longer has here. Those it has live on for longer. */
export function missingStagedImports(importIds: readonly string[], workspaceId: string): string[] {
  return [...new Set(importIds)].filter((importId) => getStagedImport(importId, workspaceId) === null)
}

/**
 * Resolve the unique imports referenced by a scene edit into the mesh inputs the 3MF builder bakes
 * in. Throws `badRequest` if an instance references an import that is missing or expired so the
 * caller fails the save/slice rather than silently dropping geometry.
 */
export function resolveSceneEditImports(workspaceId: string, edit: SceneEdit): ImportedObjectInput[] {
  const resolved: ImportedObjectInput[] = []
  for (const importId of sceneEditImportIds(edit)) {
    const record = getStagedImport(importId, workspaceId)
    if (!record) throw badRequest(text('error.imports.imported-model-no-longer-available'))
    const parts = record.mesh.parts && record.mesh.parts.length > 1 ? record.mesh.parts : undefined
    resolved.push({ importId: record.importId, name: record.name, mesh: record.mesh, parts })
  }
  return resolved
}

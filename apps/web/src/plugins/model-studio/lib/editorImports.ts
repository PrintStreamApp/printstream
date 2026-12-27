/**
 * Client helpers for the editor's foreign-model staging endpoints.
 *
 * Imports are staged server-side: a foreign model is parsed (and STEP
 * tessellated) into a mesh keyed by `importId`. An import-backed editor instance
 * then references that `importId` in the `SceneEdit` it emits; the backend bakes
 * the staged mesh into the output 3MF at save/slice time, so no extra upload is
 * needed later. The server may drop an import before that; the store then stages the same file again
 * under the same id, so nothing that names it has to change.
 *
 * `apiFetch` is JSON-only, so the multipart upload here uses a raw `fetch` that
 * mirrors `apiFetch`'s credentials + workspace-context header handling. The mesh
 * itself is fetched as a binary STL (rendered with `STLLoader.parse`) rather than
 * shipped as JSON. Source colours travel in a separate byte RGBA sidecar because STL cannot
 * represent them; the editor normalizes and quantizes that sidecar into ordinary 3MF colour paint.
 */
import { tr, trText } from '../../../localization/i18n'
import {
  STAGED_IMPORT_FORMATS,
  detectImportFormat,
  extractErrorMessage,
  missingImportsResponseSchema,
  type ImportNormalization,
  type StagedImport
} from '@printstream/shared'
import { parseStlMesh, prepareStagedImportMesh, type ImportedMesh, type ImportedObjectInput } from '@printstream/shared/three-mf'
import type { EditorImportStore } from './editorImportStore'
import { buildApiUrl } from '../../../lib/apiUrl'
import { apiFetchRaw } from '../../../lib/apiFetchRaw'
import { readWorkspaceContextHeader } from '../../../lib/workspaceContext'
import { randomUUID } from '@printstream/shared'
import { ModelFetchStatusError, fetchModelBytes } from './modelFetch'
import { inBatches } from './inBatches'

/**
 * Build the credentialed binary-mesh URL for a staged import (rendered by `STLLoader.parse`).
 * Pass `partIndex` to fetch one solid of a multi-solid import; omit it for the merged mesh.
 */
export function importMeshUrl(importId: string, partIndex?: number): string {
  const base = buildApiUrl(`/api/editor/imports/${encodeURIComponent(importId)}/mesh`)
  if (partIndex == null) return base
  // buildApiUrl may already have added a query (e.g. ?workspace=…), so use the right separator,
  // a second `?` makes the server read `part` as part of the workspace value, so every solid would
  // wrongly fetch the full merged mesh (7× the bytes → the "model download stalled" the user hit).
  const separator = base.includes('?') ? '&' : '?'
  return `${base}${separator}part=${encodeURIComponent(String(partIndex))}`
}

/** Credentialed binary source-colour URL, with the same optional part addressing as the mesh. */
export function importSourceColorsUrl(importId: string, partIndex?: number): string {
  const base = buildApiUrl(`/api/editor/imports/${encodeURIComponent(importId)}/source-colors`)
  if (partIndex == null) return base
  return `${base}${base.includes('?') ? '&' : '?'}part=${encodeURIComponent(String(partIndex))}`
}

/**
 * The workspace-context header on its own, for the ONE call that cannot use {@link apiFetchRaw}:
 * `fetchImportMesh` reads through the stall-guarded `fetchModelBytes`, which owns its own transport
 * and takes an init rather than returning a `Response`. Everything else here goes through the helper.
 */
function workspaceHeaders(): Record<string, string> {
  const workspaceContext = readWorkspaceContextHeader()
  return workspaceContext ? { 'X-PrintStream-Workspace': workspaceContext } : {}
}

async function readImportResponse(response: Response): Promise<StagedImport> {
  const contentType = response.headers.get('content-type') ?? ''
  const payload = contentType.includes('application/json')
    ? await response.json()
    : await response.text()
  if (!response.ok) {
    throw new Error(extractErrorMessage(payload, tr('editor.import.failed-status', { status: response.status }), trText))
  }
  return (payload as { import: StagedImport }).import
}

/**
 * Stage a foreign model from the user's filesystem (multipart, field `file`).
 *
 * @param importId the id of an import the server dropped, to put it back; a new one gets its own
 */
export async function stageImportFromFile(
  file: File,
  normalize: ImportNormalization,
  signal?: AbortSignal,
  companions: readonly File[] = [],
  importId?: string
): Promise<StagedImport> {
  const form = new FormData()
  form.append('file', file)
  for (const companion of companions) form.append('companion', companion)
  // A multipart text field beside the file; the server rebases only an `object` (see
  // `ImportNormalization`), so an added part must reach it as `part` or its Z gets floored.
  form.append('normalize', normalize)
  if (importId !== undefined) form.append('importId', importId)
  const response = await apiFetchRaw('/api/editor/imports', {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: form,
    signal
  })
  return readImportResponse(response)
}

/** Stage a foreign model from an existing library file (optionally a single object). */
export async function stageImportFromLibrary(
  libraryFileId: string,
  normalize: ImportNormalization,
  objectId: number | undefined,
  signal?: AbortSignal,
  importId?: string
): Promise<StagedImport> {
  const response = await apiFetchRaw('/api/editor/imports/from-library', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryFileId, objectId, normalize, importId }),
    signal
  })
  return readImportResponse(response)
}

/**
 * Fetch a staged import's binary STL mesh with credentials (for `STLLoader.parse`). Pass
 * `partIndex` for one solid of a multi-solid import; omit it for the merged mesh.
 */
export async function fetchImportMesh(importId: string, partIndex?: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  // Stall-guarded so a transport that hangs mid-body surfaces an error instead of freezing
  // the editor's geometry build (see `modelFetch`).
  const bytes = await fetchModelBytes(importMeshUrl(importId, partIndex), {
    method: 'GET',
    credentials: 'include',
    headers: workspaceHeaders(),
    signal
  })
  // `fetchModelBytes` returns a tightly-sized Uint8Array backed by a fresh ArrayBuffer.
  return bytes.buffer as ArrayBuffer
}

/** Fetch an API-staged import's optional byte-RGBA sidecar as normalized floats. */
export async function fetchImportSourceColors(
  importId: string,
  partIndex?: number,
  signal?: AbortSignal
): Promise<Float32Array | null> {
  const bytes = await fetchModelBytes(importSourceColorsUrl(importId, partIndex), {
    method: 'GET',
    credentials: 'include',
    headers: workspaceHeaders(),
    signal
  })
  if (bytes.byteLength === 0) return null
  if (bytes.byteLength % 4 !== 0) {
    throw new Error(tr('editor.import.source-colors-corrupt'))
  }
  return Float32Array.from(bytes, (value) => value / 255)
}

/**
 * Rebuild one staged import as the bake's input, from the mesh the server holds.
 *
 * The geometry makes a ROUND TRIP: parsed server-side at stage time, written out as binary STL by
 * `/mesh`, and parsed back here. Two consequences, and only one of them is benign.
 *
 * Benign: STL carries float32, so a STEP or 3MF import is quantised on the way back. At ~7
 * significant digits that is 0.00002mm on a 200mm part, far below anything a printer resolves, and
 * an STL import loses nothing at all because STL is what it already was.
 *
 * NOT benign, and why the triangle count is checked: `weldImportedMeshVertices` merges on an EXACT
 * coordinate match and DROPS any triangle whose vertices coincide once merged. Two vertices that
 * were distinct as doubles can quantise to one float32, collapsing a sliver triangle. Every
 * triangle after it then shifts down one index, and `importPaint` is keyed BY triangle index, so
 * the user's support and seam painting would silently move onto different faces. Staging already
 * reported the count, so a lossy round trip is detectable, and this refuses rather than baking a
 * mesh whose paint no longer describes it.
 */
function meshFromStagedStl(bytes: ArrayBuffer, expectedTriangles: number, label: string): ImportedMesh {
  const mesh = parseStlMesh(new Uint8Array(bytes))
  const triangles = Math.floor(mesh.indices.length / 3)
  if (triangles !== expectedTriangles) {
    throw new Error(
      tr('editor.import.geometry-changed', { name: label, staged: expectedTriangles, read: triangles })
    )
  }
  return mesh
}

/** Where a staged import came from, so that it can be staged again or read without the server. */
interface ImportSource {
  /**
   * Stage the same model again, under the given id. It takes no signal: every reader that misses the
   * import waits for the same upload, so none of them may cancel it.
   */
  restage: (importId: string) => Promise<StagedImport>
  /** The file itself when it is an STL, whose mesh the tab reads exactly as the server does. */
  stl?: { file: File; normalize: ImportNormalization }
}

interface KnownImport {
  descriptor: StagedImport
  source: ImportSource
}

/**
 * Whether a model is still the one that was staged, after it was read again. Painting is kept by
 * triangle number, and a file on disk or in the library may have been replaced since.
 */
function isSameModel(staged: StagedImport, again: Pick<StagedImport, 'triangleCount' | 'bounds' | 'parts'>): boolean {
  const summary = ({ triangleCount, bounds, parts }: typeof again) =>
    JSON.stringify([triangleCount, bounds.min, bounds.max, parts.map((part) => [part.triangleCount, part.bounds.min, part.bounds.max])])
  return summary(staged) === summary(again)
}

/**
 * The mesh of an import whose STL the tab has, or null when it has none or the file cannot be read
 * any more (a file on disk may have been changed or deleted since it was picked).
 */
async function meshFromOwnFile({ descriptor, source }: KnownImport): Promise<ImportedMesh | null> {
  if (!source.stl) return null
  try {
    const mesh = parseStlMesh(new Uint8Array(await source.stl.file.arrayBuffer()))
    prepareStagedImportMesh(mesh, source.stl.normalize)
    const triangleCount = mesh.indices.length / 3
    const isSame = isSameModel(descriptor, { triangleCount, bounds: mesh.bounds, parts: [{ ...descriptor.parts[0]!, triangleCount, bounds: mesh.bounds }] })
    return isSame ? mesh : null
  } catch {
    return null
  }
}

/** Wait for work that others may be waiting for too, and stop waiting, without stopping it, on an abort. */
function untilAborted(work: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return work
  return new Promise((resolve, reject) => {
    const stopWaiting = () => reject(signal.reason)
    if (signal.aborted) stopWaiting()
    signal.addEventListener('abort', stopWaiting, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stopWaiting))
  })
}

/** Ask the server which of these imports it no longer has. */
async function fetchMissingImports(importIds: readonly string[], signal?: AbortSignal): Promise<string[]> {
  const response = await apiFetchRaw('/api/editor/imports/missing', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ importIds }),
    signal
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(extractErrorMessage(payload, tr('editor.import.failed-status', { status: response.status }), trText))
  }
  return missingImportsResponseSchema.parse(payload).missing
}

/**
 * The api-backed {@link EditorImportStore}: geometry is uploaded and parsed server-side, for the
 * viewport to load and for an edit that is sent to the server.
 *
 * One instance per editor session (`createApiImportStore`). It remembers everything the session
 * staged along with the FILE it came from. The bake reads an STL from that file, which covers every
 * mesh the editor makes itself, and reads the rest back from the server. An import the server has
 * dropped is staged again from its file. The files are held until the editor closes, because undo can
 * bring any of them back. A picked file stays on disk. The ones the editor made are 50 bytes a
 * triangle, held by the browser as blobs.
 */
function createStore(): EditorImportStore {
  const known = new Map<string, KnownImport>()
  const restaging = new Map<string, Promise<void>>()
  /**
   * Imports staged again whose model has not been seen to be the same one. The server may hold a
   * changed model under such an id, so having the id is not enough for a read or an edit.
   */
  const unverified = new Set<string>()

  const remember = (descriptor: StagedImport, source: ImportSource): StagedImport => {
    known.set(descriptor.importId, { descriptor, source })
    return descriptor
  }

  /** Put one import back on the server under its own id, once however many readers miss it. */
  const startRestaging = (importId: string): Promise<void> => {
    const entry = known.get(importId)
    if (!entry) return Promise.reject(new Error(tr('editor.import.no-longer-staged', { id: importId })))

    unverified.add(importId)
    const work = entry.source.restage(importId).then((again) => {
      if (!isSameModel(entry.descriptor, again)) {
        throw new Error(tr('editor.import.geometry-changed', {
          name: entry.descriptor.name, staged: entry.descriptor.triangleCount, read: again.triangleCount
        }))
      }
      unverified.delete(importId)
    }).finally(() => { restaging.delete(importId) })
    restaging.set(importId, work)
    return work
  }

  const restage = (importId: string, signal?: AbortSignal): Promise<void> =>
    untilAborted(restaging.get(importId) ?? startRestaging(importId), signal)

  /** Read something of an import, staging it again first when the server does not have that model. */
  const readStaged = async <Result>(importId: string, read: () => Promise<Result>, signal?: AbortSignal): Promise<Result> => {
    if (unverified.has(importId)) await restage(importId, signal)
    try {
      return await read()
    } catch (error) {
      if (!(error instanceof ModelFetchStatusError) || error.status !== 404 || !known.has(importId)) throw error
      await restage(importId, signal)
      return await read()
    }
  }

  const fetchMesh: EditorImportStore['fetchMesh'] = (importId, partIndex, signal) =>
    readStaged(importId, () => fetchImportMesh(importId, partIndex, signal), signal)

  /** One import as the bake's input, read back from the server. */
  const importFromServer = async ({ descriptor }: KnownImport, signal?: AbortSignal): Promise<ImportedObjectInput> => {
    const { importId, name } = descriptor
    const mesh = meshFromStagedStl(await fetchMesh(importId, undefined, signal), descriptor.triangleCount, name)
    // `parts` only for a genuine assembly, matching the server's own gate: a single-solid import
    // gets a synthesized one-entry summary, and passing that through would send the bake down its
    // multi-component path for a model that has exactly one.
    if (descriptor.parts.length <= 1) return { importId, name, mesh }

    const parts: NonNullable<ImportedObjectInput['parts']> = []
    for (const [index, part] of descriptor.parts.entries()) {
      parts.push({
        name: part.name,
        mesh: meshFromStagedStl(await fetchMesh(importId, index, signal), part.triangleCount, part.name),
        ...(part.subtype !== undefined ? { subtype: part.subtype } : {})
      })
    }
    return { importId, name, mesh, parts }
  }

  return {
    supportsLibrarySource: true,
    // Every catalogued format: the server parses STL/OBJ/glTF/AMF/FBX directly, converts STEP through
    // OpenCASCADE and extracts 3MF geometry, so all of them reach the bake. Derived rather than
    // listed because a hand-copied list on each of the two stores is precisely how one host comes to
    // offer a format the other refuses. A host that genuinely CANNOT stage one still narrows here.
    importableFormats: STAGED_IMPORT_FORMATS,
    async stageFile(file, normalize, signal, companions) {
      return remember(await stageImportFromFile(file, normalize, signal, companions), {
        restage: (importId) => stageImportFromFile(file, normalize, undefined, companions, importId),
        ...(detectImportFormat(file.name) === 'stl' ? { stl: { file, normalize } } : {})
      })
    },
    async stageFromLibrary(libraryFileId, normalize, objectId, signal) {
      return remember(await stageImportFromLibrary(libraryFileId, normalize, objectId, signal), {
        restage: (importId) => stageImportFromLibrary(libraryFileId, normalize, objectId, undefined, importId)
      })
    },
    meshUrl: importMeshUrl,
    fetchMesh,
    fetchSourceColors: (importId, partIndex, signal) =>
      readStaged(importId, () => fetchImportSourceColors(importId, partIndex, signal), signal),

    // The server is not told, as with `duplicate`: it gets the file when something asks it for the mesh.
    stageStlBytes(name, bytes) {
      const file = new File([new Uint8Array(bytes)], `${name}.stl`, { type: 'application/octet-stream' })
      const { indices, bounds } = parseStlMesh(bytes)
      const triangleCount = indices.length / 3
      return remember({
        importId: randomUUID(), name, format: 'stl', triangleCount, bounds,
        parts: [{ name, triangleCount, bounds, subtype: null }]
      }, {
        restage: (importId) => stageImportFromFile(file, 'part', undefined, undefined, importId),
        stl: { file, normalize: 'part' }
      })
    },

    // The server is not told: the copy is staged the first time something asks the server for it.
    duplicate(importId) {
      const entry = known.get(importId)
      if (!entry) throw new Error(tr('editor.import.no-longer-staged', { id: importId }))
      const copyId = randomUUID()
      known.set(copyId, { ...entry, descriptor: { ...entry.descriptor, importId: copyId } })
      return copyId
    },

    async ensureStaged(importIds, signal) {
      if (importIds.size === 0) return
      const missing = await fetchMissingImports([...importIds], signal)
      const suspect = [...importIds].filter((importId) => unverified.has(importId))
      await inBatches([...new Set([...missing, ...suspect])], (importId) => restage(importId, signal))
    },

    async importsForBake(signal, referencedIds) {
      // One after another: what has no file of its own is one request PER SOLID, and a project with
      // several assemblies would otherwise open a burst of large downloads at the moment of a save.
      const imports: ImportedObjectInput[] = []
      for (const entry of known.values()) {
        const { importId, name } = entry.descriptor
        // Only what the EDIT still refers to. A session accumulates staged imports it has since
        // discarded: every cut stages two halves plus its connector volumes, and the next cut
        // replaces them. Reading those costs time on every save, and a stale one failing its
        // triangle check would refuse a save of a project it is no longer part of.
        if (referencedIds && !referencedIds.has(importId)) continue
        signal?.throwIfAborted()
        const mesh = await meshFromOwnFile(entry)
        imports.push(mesh ? { importId, name, mesh } : await importFromServer(entry, signal))
      }
      return imports
    },

    dispose() {
      known.clear()
    }
  }
}

/** @returns a store for one editor session. Stateful, so sessions must not share one. */
export function createApiImportStore(): EditorImportStore {
  return createStore()
}

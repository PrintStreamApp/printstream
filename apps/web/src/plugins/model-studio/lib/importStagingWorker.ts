/**
 * Web Worker that turns a picked file into a staged import's geometry, off the main thread.
 *
 * Everything expensive about an import lives here: OCCT tessellating a STEP (WASM, seconds for a
 * real assembly), regex-parsing a 3MF's mesh XML into millions of vertices, the vertex weld, and
 * serializing the result to binary STL. On the main thread that is a frozen tab with a spinner that
 * never paints, the same failure `meshParseWorker.ts` was written for, and the public editor's
 * import path was the one geometry path still doing it inline.
 *
 * The 3MF branch unzips SYNCHRONOUSLY (fflate's sync codec) because it is already off the main
 * thread; that is what `zipArchiveWorker.ts` does for the same reason. It then wraps the entries
 * with the shared `threeMfArchiveFromEntries`, so the archive accessors have one implementation
 * rather than a worker-local copy.
 *
 * Failure semantics matter to the client and are split deliberately:
 *  - `dataError: true`: the FILE is the problem (no geometry, over the triangle cap, not a ZIP,
 *    OCCT refused it). Re-running on the main thread would fail identically, so the client must not.
 *  - `dataError: false`: the MECHANISM failed (module load, OOM). The client falls back to the
 *    main-thread path, which is a brief freeze rather than a failed import.
 *
 * Counterpart: `importStagingClient.ts` (owns the worker lifetime, deadline, and fallback).
 */
/// <reference lib="webworker" />
import { unzipSync } from 'fflate'
import {
  MAX_AMF_SOURCE_BYTES,
  ModelImportError,
  ThreeMfImportError,
  decodeGltfTextureImages,
  extractThreeMfImportMesh,
  isZippedAmf,
  meshToBinaryStl,
  parseAmfMesh,
  parseGltfMesh,
  parseObjMesh,
  parseStlMesh,
  resolveObjMaterials,
  prepareStagedImportMesh,
  stepMeshFromOcctResult,
  type ImportedMesh
} from '@printstream/shared/three-mf'
import { parseFbxMesh } from './fbxImport'
import type { ImportNormalization, LocalizedText, StagedImportFormat } from '@printstream/shared'
import { ThreeMfArchiveError, assertThreeMfSizeWithinLimit, threeMfArchiveFromEntries } from './threeMfArchive'
import { readZippedAmfDocument } from './localAmfImport'
import { threeMfArchiveImportSource } from './localThreeMfImport'
import { loadOcctReader } from './occtLoader'
import { decodeTextureImage } from './textureImage'
import { errorWire, text, withText } from '../../../localization/textError'

export interface ImportStagingRequest {
  id: number
  /**
   * `StagedImportFormat`, not a local union. It was written out by hand here, so the worker's idea
   * of the format set and the catalogue's were two lists -- and a format missing from this one is
   * accepted by the picker, posted to the worker, and falls off the end of the parse dispatch.
   */
  format: StagedImportFormat
  /** Whether the staged geometry is a whole OBJECT (normalised to the editor pivot) or a PART. */
  normalize: ImportNormalization
  buffer: ArrayBuffer
  /** Sidecar resources selected with the model, currently OBJ material libraries. */
  companions: Array<{ name: string; buffer: ArrayBuffer }>
}

export type ImportStagingResponse =
  | {
      id: number
      ok: true
      mesh: ImportedMesh
      /** Binary STL of the merged mesh: what the viewport loads for a single-solid import. */
      stl: Uint8Array
      /**
       * Binary STL per solid, aligned with `mesh.parts`. Serialized HERE rather than by the store:
       * an assembly's parts are the same triangles again, so doing it on the main thread put the
       * whole mesh through a second serialization pass in the middle of the import.
       */
      partStls: Uint8Array[]
    }
  /** `error` is the message for logs; `text`, when present, is what the page shows (`textError.ts`). */
  | { id: number; ok: false; error: string; text?: LocalizedText; dataError: boolean }

const ctx = self as unknown as DedicatedWorkerGlobalScope

/**
 * Errors that describe the FILE rather than the runtime, so the client reports them instead of
 * re-running the parse on the main thread (which would freeze the tab to reach an identical error).
 *
 * ASKED BY TYPE, not by message. Every refusal our own parsers raise is a `ModelImportError`,
 * `ThreeMfImportError` or `ThreeMfArchiveError`, so this cannot fall behind them. It used to match
 * a list of message substrings, which was a contract nobody could see and which was already wrong
 * in both directions: a parser refusal whose wording was not listed got misclassified, and errors
 * the parsers did NOT raise (`atob`'s `DOMException` on a malformed base64 buffer, which in a
 * browser is not even `instanceof Error`) escaped entirely. Those now surface as `ModelImportError`
 * at the point they are raised.
 *
 * A STEP the OpenCASCADE WASM cannot tessellate, or that tessellates to nothing, is refused by the
 * shared `stepMeshFromOcctResult` as a `ModelImportError` too, so the last message pattern (which
 * matched those English sentences, and would have stopped matching once they became catalog text)
 * is gone. An exception OCCT throws itself is a MECHANISM failure and is retried on the main thread.
 */
function isDataError(error: unknown): boolean {
  return error instanceof ModelImportError || error instanceof ThreeMfImportError || error instanceof ThreeMfArchiveError
}

/**
 * Exhaustive over `StagedImportFormat` by construction: no `default` branch, so a format added to
 * the shared catalogue without a parse here fails the typecheck rather than reaching a user as a
 * file the picker offered and the worker then returned nothing for.
 */
async function parseImportMesh(
  format: ImportStagingRequest['format'],
  bytes: Uint8Array,
  normalize: ImportStagingRequest['normalize'],
  companions: ImportStagingRequest['companions']
): Promise<ImportedMesh> {
  switch (format) {
    case 'stl':
      return parseStlMesh(bytes)
    case '3mf': {
      assertThreeMfSizeWithinLimit(bytes.byteLength)
      const archive = threeMfArchiveFromEntries(unzipSync(bytes))
      // Only a whole object's colours are ever mapped; a part takes its host's material.
      return await extractThreeMfImportMesh(threeMfArchiveImportSource(archive), { sourceColors: normalize === 'object' })
    }
    case 'step': {
      const read = await loadOcctReader()
      return stepMeshFromOcctResult(read(bytes))
    }
    case 'obj': {
      const resources = companions.map((companion) => ({
        name: companion.name,
        bytes: new Uint8Array(companion.buffer)
      }))
      return parseObjMesh(bytes, { materials: await resolveObjMaterials(bytes, resources, decodeTextureImage) })
    }
    case 'gltf':
      return parseGltfMesh(bytes, { decodedImages: await decodeGltfTextureImages(bytes, decodeTextureImage) })
    case 'fbx':
      return await parseFbxMesh(bytes)
    case 'amf':
      if (!isZippedAmf(bytes) && bytes.byteLength > MAX_AMF_SOURCE_BYTES) {
        throw withText(new ModelImportError(), text('editor.import.amf-too-large'))
      }
      return parseAmfMesh(isZippedAmf(bytes) ? readZippedAmfDocument(bytes) : new TextDecoder().decode(bytes))
  }
}

async function stage(
  format: ImportStagingRequest['format'],
  bytes: Uint8Array,
  normalize: ImportStagingRequest['normalize'],
  companions: ImportStagingRequest['companions']
): Promise<{ mesh: ImportedMesh; stl: Uint8Array }> {
  const mesh = await parseImportMesh(format, bytes, normalize, companions)
  // Normalise BEFORE serializing, so the viewport's STL and the mesh the bake writes are the same
  // geometry. An STL import used to hand the picked bytes straight back as the viewport's copy,
  // which was free but is no longer possible: rebasing the mesh and not the bytes would render the
  // model at its file coordinates while baking it at the origin. One serialization pass is the cost
  // of the two halves agreeing, and it runs here in the worker rather than on the main thread.
  // It also settles a coloured model's triangle list, so this STL, the colours and the mesh the
  // bake writes count the same triangles.
  prepareStagedImportMesh(mesh, normalize)
  return { mesh, stl: meshToBinaryStl(mesh) }
}

ctx.onmessage = (event: MessageEvent<ImportStagingRequest>) => {
  const { id, format, normalize, buffer, companions } = event.data
  void (async () => {
    try {
      const { mesh, stl } = await stage(format, new Uint8Array(buffer), normalize, companions)
      const partStls = (mesh.parts ?? []).map((part) => meshToBinaryStl(part.mesh))
      // Every STL buffer is transferred (all freshly built here, nothing else references them); the
      // mesh's plain number arrays go by structured clone, which the bake needs them as.
      const transfer = [stl.buffer as ArrayBuffer, ...partStls.map((part) => part.buffer as ArrayBuffer)]
      ctx.postMessage({ id, ok: true, mesh, stl, partStls } satisfies ImportStagingResponse, transfer)
    } catch (error) {
      // Plain fields: an Error's attached catalog text would not survive the structured clone.
      const wire = errorWire(error, text('editor.import.file-failed'))
      ctx.postMessage({
        id,
        ok: false,
        error: wire.message,
        text: wire.text,
        dataError: isDataError(error)
      } satisfies ImportStagingResponse)
    }
  })()
}

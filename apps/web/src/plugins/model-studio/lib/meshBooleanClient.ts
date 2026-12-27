/**
 * Runs a mesh boolean off the main thread, through the shared mesh tool worker.
 *
 * What the worker does with it, and what happens when there is no worker, is `meshToolWorkerClient.ts`.
 */
import {
  evaluateMeshBooleanJob,
  type MeshBooleanPaintJob,
  type MeshBooleanResult
} from './meshBooleanCore'
import type { MeshBooleanOperation } from './meshBoolean'
import { paintSourcesForWorker, runMeshTool, transferableCopy, type MeshToolRunOptions } from './meshToolWorkerClient'

/** What one boolean may ask for beyond the geometry. */
export interface MeshBooleanRunOptions extends MeshToolRunOptions {
  /** The operands' painting and materials, when the result is to keep them. */
  paint?: MeshBooleanPaintJob | null
  /** Which operands, by place in `[...listA, ...listB]`, the user asked to have repaired. */
  repaired?: readonly number[]
}

/**
 * Run one operation over two groups of WORLD-space soups, optionally carrying the operands'
 * painting onto the result, with progress and a way to stop.
 *
 * `listB` is used by `difference` only, and an empty result is a real answer (two shapes that do
 * not touch have no intersection) which the caller must not treat as failure without saying so.
 */
export function runMeshBoolean(
  operation: MeshBooleanOperation,
  listA: Float32Array[],
  listB: Float32Array[] = [],
  { paint = null, repaired = [], onProgress, signal }: MeshBooleanRunOptions = {}
): Promise<MeshBooleanResult> {
  return runMeshTool({
    onProgress,
    signal,
    byteLength: [...listA, ...listB].reduce((total, soup) => total + soup.byteLength, 0),
    onMainThread: () => evaluateMeshBooleanJob(operation, listA, listB, paint, onProgress, repaired),
    message: () => {
      const buffersA = listA.map(transferableCopy)
      const buffersB = listB.map(transferableCopy)
      const sources = paint && paintSourcesForWorker(paint.sources)
      return {
        job: {
          kind: 'boolean',
          operation,
          listA: buffersA,
          listB: buffersB,
          repaired: [...repaired],
          paint: paint && sources && { sources, resultFilamentId: paint.resultFilamentId }
        },
        transfer: [...buffersA, ...buffersB, ...(sources ?? []).map((source) => source.soup)]
      }
    }
  })
}

/** {@link runMeshBoolean} for a caller that wants the geometry alone. */
export async function evaluateMeshBoolean(
  operation: MeshBooleanOperation,
  listA: Float32Array[],
  listB: Float32Array[] = []
): Promise<Float32Array> {
  return (await runMeshBoolean(operation, listA, listB)).soup
}

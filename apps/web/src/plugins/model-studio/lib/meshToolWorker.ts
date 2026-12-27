/**
 * Web Worker for the editor's heavy mesh work: evaluating a mesh boolean, and carrying painting
 * onto the result of a boolean, a cut or an assembly.
 *
 * A union of two real models is seconds of synchronous work: `three-bvh-csg` builds a BVH and a
 * half-edge map per operand, then splits and re-triangulates. Finding each triangle's painting on a
 * dense painted model is seconds more. On the main thread either is a frozen tab in which the tool's
 * own spinner cannot paint, which is the failure `importStaging`, `meshParse` and `zipArchive` all
 * already have workers for.
 *
 * This module owns the wire contract: `meshToolWorkerClient.ts` imports these types rather than
 * redeclaring them, so a change to a message shape cannot land on one side only.
 *
 * Soups cross as transferred `ArrayBuffer`s in both directions (zero-copy). The client sends copies,
 * because transferring detaches the caller's buffers and the operands are the live scene's geometry.
 */
/// <reference lib="webworker" />
import { evaluateMeshBooleanJob, MeshBooleanOpenOperandError, type MeshBooleanProgress } from './meshBooleanCore'
import { reprojectPaint, type PaintByKey, type PaintReprojection, type PaintSource, type RemeshedSurface } from './paintReproject'
import type { LocalizedText } from '@printstream/shared'
import type { MeshBooleanOperation } from './meshBoolean'
import { errorWire, text } from '../../../localization/textError'

/** A painted mesh as it crosses. Every buffer is transferred, so the client sends copies. */
export interface PaintSourceWire {
  soup: ArrayBuffer
  paint: PaintByKey
  filamentId: number
}

/** One run's work, without the id the client gives it. */
export type MeshToolJob =
  | {
    kind: 'boolean'
    operation: MeshBooleanOperation
    listA: ArrayBuffer[]
    listB: ArrayBuffer[]
    /** Which operands, by place in `[...listA, ...listB]`, the user asked to have repaired. */
    repaired: number[]
    /** The operands' painting and materials, when the result is to keep them. */
    paint: { sources: PaintSourceWire[]; resultFilamentId: number } | null
  }
  /** Carry the sources' painting onto a mesh some other step already made out of them. */
  | { kind: 'paint'; result: ArrayBuffer; sources: PaintSourceWire[]; resultFilamentId: number; remeshed?: RemeshedSurface }

/** Client -> worker: one run. */
export type MeshToolRequest = MeshToolJob & { id: number }

/**
 * Worker -> client: exactly one `ready` per worker, then one message per run.
 *
 * `dataError` says the GEOMETRY defeated the work, not that the mechanism failed. The client does
 * NOT retry those on the main thread: the fallback is the same code, so a retry would freeze the tab
 * on its way to the identical message. Mechanism failures never reach here at all -- they are the
 * client noticing that nothing came back.
 *
 * `openOperand` is that same refusal with the one fact an `Error` cannot carry across a structured
 * clone: WHICH operand failed, as an index into `listA` then `listB`. The worker knows the index and
 * not the name; the caller knows the name and not the index.
 */
export type MeshToolResponse =
  | { kind: 'ready' }
  | { kind: 'done'; id: number; soup: ArrayBuffer; paint: PaintByKey; coarsened: boolean }
  /** Any number per run, before its `done`. */
  | { kind: 'progress'; id: number; progress: MeshBooleanProgress }
  /** `message` is for logs; `text`, when present, is what the page shows (`textError.ts`). */
  | { kind: 'dataError'; id: number; message: string; text?: LocalizedText }
  | { kind: 'openOperand'; id: number; operandIndex: number; isRepairable: boolean }

const context = globalThis as unknown as DedicatedWorkerGlobalScope

function sourcesFromWire(sources: readonly PaintSourceWire[]): PaintSource[] {
  return sources.map((source) => ({ ...source, soup: new Float32Array(source.soup) }))
}

/** Do one run's work, reporting progress as it goes. */
async function runJob(job: MeshToolJob, onProgress: (progress: MeshBooleanProgress) => void): Promise<PaintReprojection> {
  if (job.kind === 'paint') {
    return reprojectPaint(new Float32Array(job.result), sourcesFromWire(job.sources), job.resultFilamentId, (fraction) => {
      onProgress({ stage: 'painting', fraction })
    }, job.remeshed)
  }
  return evaluateMeshBooleanJob(
    job.operation,
    job.listA.map((buffer) => new Float32Array(buffer)),
    job.listB.map((buffer) => new Float32Array(buffer)),
    job.paint && { sources: sourcesFromWire(job.paint.sources), resultFilamentId: job.paint.resultFilamentId },
    onProgress,
    job.repaired
  )
}

context.onmessage = (event: MessageEvent<MeshToolRequest>) => {
  const { id } = event.data
  void (async () => {
    try {
      const { soup, paint, coarsened } = await runJob(event.data, (progress) => {
        const update: MeshToolResponse = { kind: 'progress', id, progress }
        context.postMessage(update)
      })
      // `soup.buffer` is this worker's own allocation, so transferring it costs nothing and cannot
      // detach anything the client still holds.
      const response: MeshToolResponse = { kind: 'done', id, soup: soup.buffer as ArrayBuffer, paint, coarsened }
      context.postMessage(response, [soup.buffer as ArrayBuffer])
    } catch (error) {
      // Plain fields: an Error's attached catalog text would not survive the structured clone.
      const wire = errorWire(error, text('editor.boolean.failed'))
      const response: MeshToolResponse = error instanceof MeshBooleanOpenOperandError
        ? { kind: 'openOperand', id, operandIndex: error.operandIndex, isRepairable: error.isRepairable }
        : { kind: 'dataError', id, message: wire.message, text: wire.text }
      context.postMessage(response)
    }
  })()
}

// The handshake the client waits for before dispatching anything. A worker can be constructed
// successfully and then never execute a line (a dev graph that fails to load, a debugger that
// attaches the target and never resumes it), and `onerror` fires for none of those -- so silence
// is the only symptom, and readiness has to be proved rather than assumed. See `meshParseClient`.
const ready: MeshToolResponse = { kind: 'ready' }
context.postMessage(ready)

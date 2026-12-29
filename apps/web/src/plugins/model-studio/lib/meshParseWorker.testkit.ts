/**
 * A stand-in for the mesh workers, for tests of what the page asks them for and does with the answer.
 * `meshParseClient.test.ts` has its own, whose workers also stall and fail.
 */
import type { MeshParseRequest, ParsedMeshEntry } from './meshParseWorker'

/**
 * Replace `Worker` with one that answers every request with `entry`.
 *
 * Install it before the first mesh is read: the client keeps its workers for the life of the module,
 * and gives up on them for good if there are none.
 *
 * @returns the requests received so far, and a function that puts `Worker` back.
 */
export function installMeshWorker(entry: ParsedMeshEntry): { requests: MeshParseRequest[]; restore: () => void } {
  const requests: MeshParseRequest[] = []

  class AnsweringWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null

    constructor() {
      this.answer({ kind: 'ready' })
    }

    postMessage(request: MeshParseRequest): void {
      requests.push(request)
      this.answer({ kind: 'result', id: request.id, entries: [entry] })
    }

    terminate(): void {}

    private answer(data: unknown): void {
      queueMicrotask(() => this.onmessage?.({ data }))
    }
  }

  const globals = globalThis as { Worker?: unknown }
  const original = globals.Worker
  globals.Worker = AnsweringWorker
  return {
    requests,
    restore: () => {
      if (original === undefined) delete globals.Worker
      else globals.Worker = original
    }
  }
}

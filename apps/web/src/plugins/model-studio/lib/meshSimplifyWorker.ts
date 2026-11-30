/** Dedicated worker entry for paint-preserving mesh simplification. */
import type { LocalizedText } from '@printstream/shared'
import { simplifyTriangleSoup, type SimplifyPaint, type SimplifySettings } from './meshSimplify'
import { errorWire, text } from '../../../localization/textError'

export type MeshSimplifyWorkerRequest = {
  id: number
  soup: Float32Array
  paint: SimplifyPaint
  settings: SimplifySettings
}

export type MeshSimplifyWorkerResponse =
  | { kind: 'ready' }
  | { kind: 'result'; id: number; result: Awaited<ReturnType<typeof simplifyTriangleSoup>> }
  /** `message` is for logs; `text`, when present, is what the page shows (`textError.ts`). */
  | { kind: 'error'; id: number; message: string; text?: LocalizedText }

self.postMessage({ kind: 'ready' } satisfies MeshSimplifyWorkerResponse)
self.onmessage = async (event: MessageEvent<MeshSimplifyWorkerRequest>) => {
  const { id, soup, paint, settings } = event.data
  try {
    const result = await simplifyTriangleSoup(soup, paint, settings)
    self.postMessage({ kind: 'result', id, result } satisfies MeshSimplifyWorkerResponse, [result.soup.buffer])
  } catch (error) {
    // Plain fields: an Error's attached catalog text would not survive the structured clone.
    const wire = errorWire(error, text('editor.simplify.failed'))
    self.postMessage({ kind: 'error', id, message: wire.message, text: wire.text } satisfies MeshSimplifyWorkerResponse)
  }
}

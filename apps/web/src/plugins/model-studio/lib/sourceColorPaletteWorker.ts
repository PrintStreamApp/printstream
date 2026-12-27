/** Dedicated worker entry for working out an imported model's colour palette. */
import { computeSourceColorPalette, sourceColorPaletteTransfers, type SourceColorModel, type SourceColorPalette,
  type SourceColorPaletteSettings } from './sourceColorPalette'

export type SourceColorPaletteWorkerRequest = {
  id: number
  model: SourceColorModel
  settings: SourceColorPaletteSettings
}

export type SourceColorPaletteWorkerResponse =
  | { kind: 'ready' }
  | { kind: 'result'; id: number; palette: SourceColorPalette }
  /** `message` is for logs only; the page says its own sentence. */
  | { kind: 'error'; id: number; message: string }

self.postMessage({ kind: 'ready' } satisfies SourceColorPaletteWorkerResponse)
self.onmessage = (event: MessageEvent<SourceColorPaletteWorkerRequest>) => {
  const { id, model, settings } = event.data
  try {
    const palette = computeSourceColorPalette(model, settings)
    self.postMessage({ kind: 'result', id, palette } satisfies SourceColorPaletteWorkerResponse, sourceColorPaletteTransfers(palette))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    self.postMessage({ kind: 'error', id, message } satisfies SourceColorPaletteWorkerResponse)
  }
}

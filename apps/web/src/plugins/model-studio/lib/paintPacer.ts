/**
 * Breaks long main-thread work over many models into slices, so the page keeps painting and
 * answering: the caller awaits the pacer between two pieces, and it only waits when a paint is due.
 */
import { nextPaint } from '../editorGeometry'

/** How long the work may hold the main thread before it lets the page paint, in ms. */
const PAINT_EVERY_MS = 24

/** A pause that only waits for a paint once the main thread has been held for a frame or so. */
export function createPaintPacer(paint: () => Promise<void> = nextPaint): () => Promise<void> {
  let lastPaintAt = performance.now()
  return async () => {
    if (performance.now() - lastPaintAt < PAINT_EVERY_MS) return
    await paint()
    lastPaintAt = performance.now()
  }
}

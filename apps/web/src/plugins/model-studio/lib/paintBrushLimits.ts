/**
 * How large the paint brush and the height band may be, and what they start at: BambuStudio's own
 * numbers (`GLGizmoPainterBase.hpp`, `GLGizmoMmuSegmentation.hpp`), in mm.
 */
import type { TrianglePaintChannel } from './meshParseCore'

export const DEFAULT_BRUSH_RADIUS_MM = 1
export const MAX_BRUSH_RADIUS_MM = 8
export const DEFAULT_HEIGHT_BAND_MM = 0.2
export const MIN_HEIGHT_BAND_MM = 0.1
export const MAX_HEIGHT_BAND_MM = 8

/** Finer than BambuStudio's wheel step of 0.2, so the slider reaches the smallest colour brush. */
export const BRUSH_STEP_MM = 0.1

/** The smallest brush. Colour goes finer than the other layers, for lettering and small details. */
export function minBrushRadius(channel: TrianglePaintChannel): number {
  return channel === 'color' ? 0.1 : 0.4
}

/** The chosen radius as this layer may use it. The choice itself is kept for the layers that allow it. */
export function brushRadiusFor(channel: TrianglePaintChannel | null, radius: number): number {
  return Math.min(MAX_BRUSH_RADIUS_MM, Math.max(channel ? minBrushRadius(channel) : 0, radius))
}

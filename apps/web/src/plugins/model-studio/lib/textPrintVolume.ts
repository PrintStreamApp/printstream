/**
 * The print volume as the Text tool's size limit.
 *
 * BambuStudio caps font size, thickness and sink depth at the largest side of the build volume
 * (`current_print_volume_max_extent`), rather than at a fixed number no printer has.
 */
import type { EditorPlate } from './editorModel'

/** Largest side of the plate's print volume, mm. The height counts only when the machine names one. */
export function plateMaxExtent(bed: EditorPlate['bed']): number {
  return Math.max(bed.maxX - bed.minX, bed.maxY - bed.minY, bed.maxZ ?? 0)
}

/** The SVG tool's panel value, apart from the panel so that the editor's modules can share it. */
import type { SceneEditPartSubtype } from '@printstream/shared'

/** How wide artwork may be, mm. */
export const SVG_WIDTH_LIMITS = { min: 1, max: 1000 } as const

export interface SvgToolValue {
  /** Artwork width on the plate, mm. Height follows the file's aspect. */
  widthMm: number
  /** Extrusion depth, mm. */
  thickness: number
  /** Join / cut / modifier, exactly as an added part. Ignored when there is no host. */
  operation: SceneEditPartSubtype
  /**
   * Whether to bring in a shape that spans the whole artwork.
   *
   * Off by default, and only offered when one is found. A backdrop becomes the imported object's
   * BODY, and a body cannot be deleted without deleting the object and every part with it, so
   * importing one you did not want is not a one-click mistake to undo.
   */
  includeBackground: boolean
  /**
   * Import the artwork as one part per colour instead of one per drawn shape, each on the closest
   * project material (BambuStudio's "Import SVG as color regions"). Never set while re-editing:
   * region parts carry no artwork record.
   */
  colorRegions: boolean
}

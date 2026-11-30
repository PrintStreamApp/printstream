/** Shared constants for the filament-manager web plugin. */

/** At or below this remaining %, a spool's bar turns warning. Mirrors the API. */
export const LOW_REMAIN_PERCENT = 25

export const PLUGIN_NAME = 'filament-manager'

/** Page sizes offered by the spool directory; the toolbar labels them. */
export const PAGE_SIZE_OPTIONS = [
  { value: 24 },
  { value: 48 },
  { value: 96 }
] as const

// Compatibility re-export for filament-manager callers. The values are app-wide
// because calibration and spool editing offer the same filament vocabulary.
export {
  FILAMENT_BRAND_SUGGESTIONS,
  FILAMENT_MATERIAL_SUGGESTIONS,
  FILAMENT_PRODUCT_LINE_SUGGESTIONS
} from '../../lib/filamentSuggestions'

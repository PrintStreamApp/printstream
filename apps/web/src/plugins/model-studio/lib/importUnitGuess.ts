/**
 * Spotting a model drawn in inches or metres. Formats like STL record numbers without saying what they
 * measure, and everything here reads them as millimetres, so such a model arrives as a speck.
 *
 * BambuStudio's rule (`Plater::priv::load_files`): ask when the whole file encloses less than 8 mm3,
 * and take it for metres below a thousandth of that. STEP and 3MF state their unit. An
 * AMF may leave it out, and Studio asks about every small one.
 */
import type { StagedImport } from '@printstream/shared'
import type { ConvertibleModelUnit } from '@printstream/shared/three-mf'

const UNITLESS_FORMATS: ReadonlySet<StagedImport['format']> = new Set(['stl', 'obj', 'amf'])
const SMALLEST_LIKELY_VOLUME = 8
const LIKELY_METRES_VOLUME = 0.008

/** The unit a suspiciously small model was probably drawn in, or null when nothing looks wrong. */
export function likelyImportUnit(staged: Pick<StagedImport, 'format' | 'volume'>): ConvertibleModelUnit | null {
  // A flat or broken mesh encloses nothing, which says nothing about its size.
  if (!UNITLESS_FORMATS.has(staged.format) || !staged.volume) return null
  if (staged.volume >= SMALLEST_LIKELY_VOLUME) return null
  return staged.volume < LIKELY_METRES_VOLUME ? 'meter' : 'inch'
}

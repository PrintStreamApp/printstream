/**
 * Finds the plates of a slice result that print hot and cool materials together, from the materials
 * the result says each plate used, supports included.
 *
 * The rule is `clashingTemperatureTypes`; the editor asks it the same question before slicing
 * (`plugins/model-studio/lib/plateAdvice.ts`). Read from the result rather than stored on it, so a
 * result sliced before this existed is judged too.
 */
import { clashingTemperatureTypes, type SlicingMetadata } from '@printstream/shared'

export interface SliceTemperatureClash {
  /** 1-based plates that clash in the same way, in order. */
  plates: number[]
  /** The materials that clash, cool ones first. */
  materials: string[]
}

/** One entry per different set of clashing materials, so plates with the same problem share a sentence. */
export function findSliceTemperatureClashes(metadata: SlicingMetadata): SliceTemperatureClash[] {
  const clashes = new Map<string, SliceTemperatureClash>()

  for (const plate of metadata?.plates ?? []) {
    const types = (plate.materials ?? []).flatMap((material) => material.type ? [material.type] : [])
    const materials = clashingTemperatureTypes(types)
    if (materials.length === 0) continue

    // Sorted, so the order of the slots does not make two plates look different.
    const key = [...materials].sort().join()
    const clash = clashes.get(key) ?? { plates: [], materials }
    clash.plates.push(plate.index)
    clashes.set(key, clash)
  }

  return [...clashes.values()]
}

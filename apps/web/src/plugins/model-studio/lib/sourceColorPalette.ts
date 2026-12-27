/**
 * Works out the palette of an imported model's colours: the reduced colours, each face's colour,
 * and the plan for merging small areas.
 *
 * Pure and free of anything a worker cannot load, because it runs in one
 * (`sourceColorPaletteWorker.ts`): on a model of a million faces this is seconds of work, which
 * must not hold up the page. Where there is no worker it runs as it is.
 */
import {
  planColorRegionMerges,
  quantizeTriangleCornerColors,
  smoothQuantizedTextureColors,
  type ColorRegionMergePlan,
  type QuantizedSourceColors
} from '@printstream/shared/three-mf'

/** The model as flat typed arrays, which is how it is handed to a worker. */
export interface SourceColorModel {
  positions: Float32Array
  indices: Uint32Array
  /** RGBA per triangle corner, each channel 0 to 1. */
  sourceColors: Float32Array
  /** Whether the colours were sampled from a texture, which is what smoothing is for. */
  isTexture: boolean
}

export interface SourceColorPaletteSettings {
  count: number | 'auto'
  gammaCorrect: boolean
  /** 0 to 10; only applied to a texture. */
  smoothLevel: number
}

export interface SourceColorPalette {
  /** The reduced colours and each corner's colour, after smoothing and before any merging. */
  quantized: QuantizedSourceColors
  /** How many colours "auto" settles on, whatever count was asked for. */
  automaticCount: number
  /** Every small-area merge the dialog can ask for, or null when colours are per corner. */
  mergePlan: ColorRegionMergePlan | null
}

export function computeSourceColorPalette(model: SourceColorModel, settings: SourceColorPaletteSettings): SourceColorPalette {
  const options = { gammaCorrect: settings.gammaCorrect }
  const clustered = quantizeTriangleCornerColors(model.sourceColors, settings.count, options)
  const automaticCount = settings.count === 'auto'
    ? clustered.clusters.length
    : quantizeTriangleCornerColors(model.sourceColors, 'auto', options).clusters.length
  const quantized = model.isTexture ? smoothQuantizedTextureColors(model, clustered, settings.smoothLevel) : clustered
  return { quantized, automaticCount, mergePlan: planColorRegionMerges(model, quantized) }
}

/** The buffers of a palette that can be handed over instead of copied. */
export function sourceColorPaletteTransfers(palette: SourceColorPalette): ArrayBuffer[] {
  const plan = palette.mergePlan
  if (!plan) return []
  return [plan.regionOfFace, plan.regionLabel, plan.mergedRegion, plan.targetRegion, plan.mergeArea]
    .map((array) => array.buffer as ArrayBuffer)
}

/**
 * The observed extent of one toolpath metric over a whole print, and how a sample enters it.
 *
 * Separate from `gcodeViewModes.ts`, which turns a range into colours and a legend, because the
 * G-code reader accumulates ranges in a Web Worker and that module reads the wording catalog
 * (`workerCatalogs.test.ts` keeps catalogs out of worker bundles).
 */

/** A metric's observed extent across the whole print, plus Studio's odd sample counter. */
export interface GcodeValueRange {
  min: number
  max: number
  /**
   * How many samples differed from the running min AND max when they arrived
   * (`BaseRenderer.hpp:396-398`).
   *
   * Not a distinct-value count and not a sample count: it is order-dependent, and it exists only
   * because Studio's legend switches on it (1 sample draws one swatch, 2 draws the two ends, 3+
   * draws all ten). Ported so a range with one real value does not draw ten identical rows.
   */
  count: number
  /**
   * Spread the ramp over the LOGARITHM of the value. Only layer time sets it, as in BambuStudio:
   * most layers take a few seconds and a few take minutes, so a linear ramp would paint nearly
   * the whole print in its first colour.
   */
  log?: boolean
}

/** An empty range: `min`/`max` are seeded inverted so the first sample defines both. */
export function emptyValueRange(): GcodeValueRange {
  return { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY, count: 0 }
}

/**
 * The logarithmic range of a list of layer times. A layer with no time stays out: a logarithmic
 * ramp has no place for zero.
 */
export function layerTimeValueRange(layerSeconds: readonly number[]): GcodeValueRange {
  const range: GcodeValueRange = { ...emptyValueRange(), log: true }
  for (const seconds of layerSeconds) if (seconds > 0) updateValueRange(range, seconds)
  return range
}

/** Whether any sample ever reached this range (an all-travel plate has no extrusion metrics). */
export function hasRangeSamples(range: GcodeValueRange): boolean {
  return range.count > 0 && Number.isFinite(range.min) && Number.isFinite(range.max)
}

/** Fold one sample into a range, mirroring `Range::update_from` (`BaseRenderer.hpp:396-403`). */
export function updateValueRange(range: GcodeValueRange, value: number): void {
  if (!Number.isFinite(value)) return
  if (value !== range.max && value !== range.min) range.count += 1
  if (value < range.min) range.min = value
  if (value > range.max) range.max = value
}

/**
 * Quantise to a bin with at least two digits of resolution, BambuStudio's `round_to_bin`
 * (`BaseRenderer.cpp:97-111`).
 *
 * Applied to layer height, line width and volumetric rate before they enter a range: without it
 * the legend's ten labels report the float dirt of whichever segment happened to be widest.
 *
 * Note the C++ calls itself equivalent to `sprintf("%.2g")`, and that comment is wrong above
 * ~0.095: the scale never coarsens past two DECIMALS, so 123 stays 123 where `%.2g` would give
 * 120. The code is ported, not the comment, because these are the numbers the legend must match.
 */
export function roundToBin(value: number): number {
  const scale = [100, 1000, 10000, 100000, 1000000]
  const invScale = [0.01, 0.001, 0.0001, 0.00001, 0.000001]
  const threshold = [0.095, 0.0095, 0.00095, 0.000095, 0.0000095]
  let i = 0
  while (i < 4 && value < threshold[i]!) i += 1
  return Math.round(value * scale[i]!) * invScale[i]!
}

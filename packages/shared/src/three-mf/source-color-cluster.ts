/**
 * Reduces the colours of an imported model to a palette a printer can load.
 *
 * Follows BambuStudio's texture import (`ColorUtils.cpp`, `cluster_k_means` and
 * `cluster_adaptive`): colours are compared as people see them rather than by their RGB numbers,
 * every distinct colour counts once however much of the model it covers (so an eye survives next to
 * a large coat), and "auto" picks the fewest colours that still leave nearly every original colour
 * close to its replacement.
 *
 * Two deliberate differences keep this fast enough to run while a slider is dragged. Studio
 * measures every step with CIEDE2000; here the grouping itself uses plain distance in Lab and only
 * the "is this close enough" test uses CIEDE2000. And a texture with more distinct colours than
 * {@link MAX_CLUSTER_SAMPLES} is first thinned to its most representative ones.
 */
import { deltaE2000, labToRgb, rgbToLab, type Lab } from '../color-distance.js'

/** BambuStudio's `texture_max_color_count`: one colour per possible material, physical or mixed. */
export const MAX_SOURCE_COLORS = 96

/** At or below this many distinct colours, "auto" keeps them all (`ADAPTIVE_CLUSTER_SKIP_UNIQUE_COUNT`). */
const AUTO_KEEP_ALL_COUNT = 32

/** How far a colour may sit from its replacement in "auto" (`max_color_distance`, CIEDE2000). */
const AUTO_MAX_DISTANCE = 25

/** The share of colours that must be that close (`radius` is taken at the 99th percentile). */
const AUTO_COVERED_SHARE = 0.99

/** BambuStudio stops refining after this many rounds. */
const MAX_ROUNDS = 50

/** Distinct colours grouped directly. Beyond this, near-identical ones are pooled first. */
const MAX_CLUSTER_SAMPLES = 2048

export type Rgb = readonly [number, number, number]

export interface ColorPalette {
  /** Palette colours, 0 to 255 per channel. */
  centers: Rgb[]
  /** Which palette colour each input colour takes, in input order. */
  assignments: number[]
}

function squaredDistance(a: Lab, b: Lab): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
}

function nearestIndex(lab: Lab, centers: readonly Lab[]): number {
  let best = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let index = 0; index < centers.length; index += 1) {
    const distance = squaredDistance(lab, centers[index]!)
    if (distance < bestDistance) {
      best = index
      bestDistance = distance
    }
  }
  return best
}

function meanLab(labs: readonly Lab[]): Lab {
  const sum = [0, 0, 0]
  for (const lab of labs) {
    sum[0]! += lab[0]
    sum[1]! += lab[1]
    sum[2]! += lab[2]
  }
  const count = Math.max(1, labs.length)
  return [sum[0]! / count, sum[1]! / count, sum[2]! / count]
}

/**
 * Pool near-identical colours until few enough remain to group quickly.
 *
 * Each round drops one bit of precision per channel and keeps one colour per bucket, the first
 * seen, so the result does not depend on anything but the input order.
 */
function thinSamples(labs: readonly Lab[], colors: readonly Rgb[]): Lab[] {
  let samples = [...labs]
  let sampleColors = [...colors]
  for (let bits = 7; samples.length > MAX_CLUSTER_SAMPLES && bits >= 3; bits -= 1) {
    const shift = 8 - bits
    const seen = new Set<number>()
    const keptLabs: Lab[] = []
    const keptColors: Rgb[] = []
    for (let index = 0; index < sampleColors.length; index += 1) {
      const [r, g, b] = sampleColors[index]!
      const bucket = ((r >> shift) << 16) | ((g >> shift) << 8) | (b >> shift)
      if (seen.has(bucket)) continue
      seen.add(bucket)
      keptLabs.push(samples[index]!)
      keptColors.push(sampleColors[index]!)
    }
    samples = keptLabs
    sampleColors = keptColors
  }
  return samples
}

/**
 * Starting centres spread as far apart as possible: the colour nearest the middle of them all,
 * then repeatedly the colour farthest from every centre chosen so far.
 */
function spreadCenters(samples: readonly Lab[], count: number): Lab[] {
  const centers: Lab[] = [samples[nearestIndex(meanLab(samples), samples)]!]
  const distanceToCenters = samples.map((sample) => squaredDistance(sample, centers[0]!))

  while (centers.length < count) {
    let farthest = 0
    for (let index = 1; index < samples.length; index += 1) {
      if (distanceToCenters[index]! > distanceToCenters[farthest]!) farthest = index
    }
    const next = samples[farthest]!
    centers.push(next)
    for (let index = 0; index < samples.length; index += 1) {
      distanceToCenters[index] = Math.min(distanceToCenters[index]!, squaredDistance(samples[index]!, next))
    }
  }
  return centers
}

/** Group the samples around `count` centres, refining until nothing moves. */
function refineCenters(samples: readonly Lab[], count: number): Lab[] {
  let centers = spreadCenters(samples, count)
  let assignments: number[] = []

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const next = samples.map((sample) => nearestIndex(sample, centers))
    const isSettled = next.every((cluster, index) => cluster === assignments[index])
    assignments = next
    if (isSettled) break

    const members: Lab[][] = centers.map(() => [])
    samples.forEach((sample, index) => members[assignments[index]!]!.push(sample))
    centers = centers.map((center, cluster) => members[cluster]!.length > 0 ? meanLab(members[cluster]!) : center)
  }
  return centers
}

/** Whether nearly every sample is close enough to its centre for "auto" to accept this palette. */
function coversSamples(samples: readonly Lab[], centers: readonly Lab[]): boolean {
  const distances = samples
    .map((sample) => deltaE2000(sample, centers[nearestIndex(sample, centers)]!))
    .sort((a, b) => a - b)
  const index = Math.min(Math.floor(distances.length * AUTO_COVERED_SHARE), distances.length - 1)
  return distances[index]! <= AUTO_MAX_DISTANCE
}

/** The fewest centres that cover the samples, found by halving the range as BambuStudio does. */
function fewestCoveringCenters(samples: readonly Lab[], limit: number): Lab[] {
  let low = 1
  let high = Math.min(limit, samples.length)
  let best: Lab[] | null = null
  while (low <= high) {
    const count = Math.floor((low + high) / 2)
    const centers = refineCenters(samples, count)
    if (coversSamples(samples, centers)) {
      best = centers
      high = count - 1
    } else {
      low = count + 1
    }
  }
  return best ?? refineCenters(samples, Math.min(limit, samples.length))
}

/**
 * Reduce distinct colours to a palette.
 *
 * @param colors Distinct colours, 0 to 255 per channel. Their order decides ties, so pass a stable one.
 * @param count How many colours to keep, or `'auto'` for the fewest that stay close to the original.
 */
export function clusterColors(colors: readonly Rgb[], count: number | 'auto'): ColorPalette {
  const limit = count === 'auto' ? MAX_SOURCE_COLORS : count
  const keepsAll = colors.length <= (count === 'auto' ? AUTO_KEEP_ALL_COUNT : limit)
  if (keepsAll) return { centers: [...colors], assignments: colors.map((_color, index) => index) }

  const labs = colors.map((color) => rgbToLab(color[0], color[1], color[2]))
  const samples = thinSamples(labs, colors)
  const centers = count === 'auto' ? fewestCoveringCenters(samples, limit) : refineCenters(samples, limit)
  return {
    centers: centers.map((center) => labToRgb(center)),
    assignments: labs.map((lab) => nearestIndex(lab, centers))
  }
}

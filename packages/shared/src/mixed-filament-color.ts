/**
 * Predicts what colour a mixed filament prints, and finds the mix closest to a wanted colour.
 *
 * Mixing is pigment, not light: blue and yellow layers read as green, where averaging their RGB
 * values gives grey. This ports BambuStudio's answer, which has two sources. Bambu printed and
 * measured several hundred mixes of its own colours, and those win where they apply; everything
 * else goes through a fitted pigment model (`generated/filament-mixer-model.generated.ts`).
 *
 * The measurements are Bambu's data and are not part of this code: callers read them from the
 * installed slicer and pass them in as a {@link MeasuredMixTable}. Without them every prediction
 * still works, one step less exact.
 *
 * Ports `FilamentMixer.cpp` (`blend_color_multi`) and `ColorDecomposeRecipe.cpp`. Component ORDER
 * matters to the pigment model, so callers keep the order the mix is stored in.
 */
import { z } from 'zod'
import { FILAMENT_MIXER_INTERCEPT, FILAMENT_MIXER_TERMS } from './generated/filament-mixer-model.generated.js'

type Triple = readonly [number, number, number]

/** A set of base colours Bambu measured mixes of. */
export type MixingKit = 'CMYW' | 'RYBW' | 'CMYKW'

export interface MixRecipeComponent {
  color: string
  /** Share in whole percent. */
  ratio: number
}

/** One printed and measured mix. */
export interface MeasuredMix {
  kit: MixingKit
  /** The filament series it was printed with ("PLA Basic", "PLA Palette"). */
  material: string
  components: MixRecipeComponent[]
  /** The colour it came out as. */
  color: string
  lab: Triple
  /** False for values the table only simulates, which are no better than the model here. */
  isMeasured: boolean
}

interface MeasuredAnchor {
  ratios: number[]
  lab: Triple
  color: string
}

export interface MeasuredMixTable {
  mixes: readonly MeasuredMix[]
  /** Measured mixes by the set of colours they use, whatever order those are given in. */
  byColors: ReadonlyMap<string, readonly MeasuredAnchor[]>
}

/** Shares tried when searching for a mix: 20% to 80% in steps of five. */
const SEARCH_STEP = 5
const SEARCH_MIN_SHARE = 20

/** How many materials the search combines. More would make it slow without finding better mixes. */
const MAX_SEARCH_MATERIALS = 8

const recipeFileSchema = z.object({ entries: z.array(z.unknown()) })
const recipeEntrySchema = z.object({
  mode: z.string().default('CMYW'),
  material: z.string().default(''),
  source: z.string().default(''),
  measured_rgb: z.string().min(1),
  measured_lab: z.tuple([z.number(), z.number(), z.number()]).optional(),
  components: z.array(z.object({ rgb: z.string() })).min(2),
  ratios: z.array(z.number().int())
})

/** Read `#RRGGBB`, ignoring anything after it, or null when it is not a colour. */
function parseColor(color: string): Triple | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color)
  return match ? [Number.parseInt(match[1]!, 16), Number.parseInt(match[2]!, 16), Number.parseInt(match[3]!, 16)] : null
}

function formatColor(rgb: Triple): string {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

const LAB_EPSILON = 216 / 24389
const LAB_KAPPA = 24389 / 27
const WHITE_X = 0.95047
const WHITE_Z = 1.08883

/** sRGB to CIE Lab under D65, with the constants BambuStudio uses so that scores match. */
function rgbToLab(rgb: Triple): Triple {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as unknown as Triple
  const curve = (value: number) => value > LAB_EPSILON ? Math.cbrt(value) : (LAB_KAPPA * value + 16) / 116
  const x = curve((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / WHITE_X)
  const y = curve(0.2126729 * r + 0.7151522 * g + 0.0721750 * b)
  const z = curve((0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / WHITE_Z)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

function labToColor([l, a, b]: Triple): string {
  const uncurve = (value: number) => value ** 3 > LAB_EPSILON ? value ** 3 : (value * 116 - 16) / LAB_KAPPA
  const fy = (l + 16) / 116
  const x = WHITE_X * uncurve(a / 500 + fy)
  const y = uncurve(fy)
  const z = WHITE_Z * uncurve(fy - b / 200)
  const channel = (linear: number) => {
    const value = Math.max(0, Math.min(1, linear))
    return Math.round((value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055) * 255)
  }
  return formatColor([
    channel(3.2406 * x - 1.5372 * y - 0.4986 * z),
    channel(-0.9689 * x + 1.8758 * y + 0.0415 * z),
    channel(0.0557 * x - 0.2040 * y + 1.0570 * z)
  ])
}

/** CIE76, the plain distance BambuStudio ranks mixes by. */
function labDistance(a: Triple, b: Triple): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** The colours of a mix in one fixed order, with their shares moved along. */
function canonicalMix(colors: readonly string[], ratios: readonly number[]): { key: string; ratios: number[] } | null {
  if (colors.length === 0 || colors.length !== ratios.length) return null
  const pairs: Array<{ color: string; ratio: number }> = []
  for (const [index, color] of colors.entries()) {
    const rgb = parseColor(color)
    if (!rgb) return null
    pairs.push({ color: formatColor(rgb), ratio: ratios[index]! })
  }
  pairs.sort((a, b) => a.color < b.color ? -1 : a.color > b.color ? 1 : a.ratio - b.ratio)
  return { key: pairs.map((pair) => pair.color).join(''), ratios: pairs.map((pair) => pair.ratio) }
}

/**
 * Parse the slicer's `filament_mixing/standard_color_recipes.json`.
 *
 * An entry that cannot be read is skipped. Text that is not such a file at all gives an empty
 * table, which leaves the pigment model to answer everything.
 */
export function parseMeasuredMixTable(text: string | null | undefined): MeasuredMixTable {
  const mixes: MeasuredMix[] = []
  const byColors = new Map<string, MeasuredAnchor[]>()
  let file: z.infer<typeof recipeFileSchema> | undefined
  try {
    file = text ? recipeFileSchema.safeParse(JSON.parse(text)).data : undefined
  } catch {
    file = undefined
  }

  for (const raw of file?.entries ?? []) {
    const entry = recipeEntrySchema.safeParse(raw).data
    const rgb = entry ? parseColor(entry.measured_rgb) : null
    if (!entry || !rgb || entry.components.length !== entry.ratios.length) continue

    const isMeasured = entry.source === 'measured' || entry.source === 'interpolated'
    const lab = entry.measured_lab ?? rgbToLab(rgb)
    const color = formatColor(rgb)
    mixes.push({
      kit: entry.mode === 'RYBW' || entry.mode === 'RGBY' ? 'RYBW' : entry.mode === 'CMYKW' ? 'CMYKW' : 'CMYW',
      material: entry.material,
      components: entry.components.map((component, index) => ({ color: component.rgb, ratio: entry.ratios[index]! })),
      color,
      lab,
      isMeasured
    })

    const mix = isMeasured ? canonicalMix(entry.components.map((component) => component.rgb), entry.ratios) : null
    if (mix) byColors.set(mix.key, [...byColors.get(mix.key) ?? [], { ratios: mix.ratios, lab, color }])
  }
  return { mixes, byColors }
}

/** Scale shares to whole percent that add up to 100, giving any rounding error to the largest. */
function toPercentages(ratios: readonly number[]): number[] {
  const total = ratios.reduce((sum, ratio) => sum + ratio, 0)
  if (total <= 0 || total === 100) return [...ratios]
  const scaled = ratios.map((ratio) => Math.round(ratio * 100 / total))
  const largest = scaled.indexOf(Math.max(...scaled))
  scaled[largest]! += 100 - scaled.reduce((sum, ratio) => sum + ratio, 0)
  return scaled
}

/**
 * Two colours: follow the straight line between the neighbouring measurements. Shares just outside
 * the measured range continue the nearest line, so a colour does not jump at its edge.
 */
function interpolatePair(anchors: readonly MeasuredAnchor[], share: number): Triple {
  const sorted = [...anchors].sort((a, b) => a.ratios[0]! - b.ratios[0]!)
  let low = 0
  while (low + 2 < sorted.length && sorted[low + 1]!.ratios[0]! <= share) low += 1
  const from = sorted[low]!
  const to = sorted[low + 1]!
  const span = to.ratios[0]! - from.ratios[0]!
  const t = span > 0 ? (share - from.ratios[0]!) / span : 0
  const at = (axis: 0 | 1 | 2) => from.lab[axis] + t * (to.lab[axis] - from.lab[axis])
  return [at(0), at(1), at(2)]
}

/** Three or more colours: average the three nearest measurements, nearer ones counting for more. */
function interpolateNearest(anchors: readonly MeasuredAnchor[], ratios: readonly number[]): Triple {
  const nearest = anchors
    .map((anchor) => ({ anchor, distance: Math.hypot(ratios[0]! - anchor.ratios[0]!, ratios[1]! - anchor.ratios[1]!) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3)
  if (nearest[0]!.distance === 0) return nearest[0]!.anchor.lab

  const weights = nearest.map(({ distance }) => 1 / distance ** 2)
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const at = (axis: 0 | 1 | 2) => nearest.reduce((sum, { anchor }, index) => sum + weights[index]! * anchor.lab[axis], 0) / total
  return [at(0), at(1), at(2)]
}

/** The measured colour of a mix, or null when Bambu never measured these colours together. */
function measuredMixColor(table: MeasuredMixTable, colors: readonly string[], ratios: readonly number[]): string | null {
  const mix = colors.length >= 2 ? canonicalMix(colors, ratios) : null
  const anchors = mix ? table.byColors.get(mix.key) : undefined
  if (!mix || !anchors) return null

  const shares = toPercentages(mix.ratios)
  const exact = anchors.find((anchor) => anchor.ratios.every((ratio, index) => ratio === shares[index]))
  if (exact) return exact.color
  if (anchors.length < 2) return null
  return labToColor(shares.length === 2 ? interpolatePair(anchors, shares[0]!) : interpolateNearest(anchors, shares))
}

/** Mix two colours with the pigment model. `share` is how much of the result is the second. */
function mixPigments(first: Triple, second: Triple, share: number): Triple {
  if (share <= 0) return first
  if (share >= 1) return second

  const inputs = [...first, ...second, share]
  const sums = [...FILAMENT_MIXER_INTERCEPT]
  for (const term of FILAMENT_MIXER_TERMS) {
    let value = 1
    for (const input of term.inputs) value *= inputs[input]!
    for (let channel = 0; channel < 3; channel += 1) sums[channel]! += value * term.coefficients[channel]!
  }
  // The model was fitted with truncated output, so rounding would shift every colour.
  return sums.map((sum) => Math.max(0, Math.min(255, Math.trunc(sum)))) as unknown as Triple
}

/**
 * The colour a mixed filament prints as.
 *
 * @param ratios Share of each colour, in any unit. Zero leaves a colour out.
 */
export function mixFilamentColors(
  colors: readonly string[],
  ratios: readonly number[],
  table?: MeasuredMixTable | null
): string {
  const measured = table ? measuredMixColor(table, colors, ratios) : null
  if (measured) return measured

  const grey: Triple = [128, 128, 128]
  if (colors.length === 1) return formatColor(parseColor(colors[0]!) ?? grey)
  let mixed: Triple | null = null
  let total = 0
  for (const [index, color] of colors.entries()) {
    const ratio = ratios[index] ?? 0
    if (ratio <= 0) continue
    total += ratio
    const rgb = parseColor(color) ?? grey
    // BambuStudio passes the share as a 32-bit float, and truncation makes that visible.
    mixed = mixed ? mixPigments(mixed, rgb, Math.fround(ratio / total)) : rgb
  }
  return mixed ? formatColor(mixed) : '#000000'
}

/** A material the search may use. */
export interface MixMaterial {
  id: number
  color: string
  /** Material type, with or without its series ("PLA", "PLA Basic"). */
  type: string
}

export interface MixSuggestion {
  components: Array<MixRecipeComponent & { id: number }>
  color: string
  /** Distance from the wanted colour; smaller is closer. */
  distance: number
}

/** Whether two materials can be mixed, which needs the same family: "PLA Basic" and "PLA Palette" do. */
export function canMixMaterialTypes(a: string, b: string): boolean {
  const family = (type: string) => type.trim().split(' ')[0]!
  return family(a) !== '' && family(a) === family(b)
}

/** Every way to share 100% between two or three materials, in the steps the search uses. */
function searchShares(count: 2 | 3): number[][] {
  const shares: number[][] = []
  for (let a = SEARCH_MIN_SHARE; a <= 100 - SEARCH_MIN_SHARE * (count - 1); a += SEARCH_STEP) {
    if (count === 2) {
      shares.push([a, 100 - a])
      continue
    }
    for (let b = SEARCH_MIN_SHARE; b <= 100 - SEARCH_MIN_SHARE - a; b += SEARCH_STEP) shares.push([a, b, 100 - a - b])
  }
  return shares
}

/**
 * Find the mix of two or three materials closest to a colour.
 *
 * Returns a single material at 100% when one already has that colour, and null when there are not
 * two different colours to mix. Callers pass materials that can be mixed together.
 */
export function suggestFilamentMix(
  target: string,
  materials: readonly MixMaterial[],
  table?: MeasuredMixTable | null
): MixSuggestion | null {
  const targetRgb = parseColor(target)
  if (!targetRgb) return null
  const targetLab = rgbToLab(targetRgb)

  // Two spools of one colour are one pigment, so only the first is tried.
  const byColor = new Map<string, MixMaterial & { lab: Triple }>()
  for (const material of materials) {
    const rgb = parseColor(material.color)
    const color = rgb ? formatColor(rgb) : ''
    if (rgb && !byColor.has(color)) byColor.set(color, { ...material, color, lab: rgbToLab(rgb) })
  }
  const same = byColor.get(formatColor(targetRgb))
  if (same) return { components: [{ id: same.id, color: same.color, ratio: 100 }], color: same.color, distance: 0 }

  const all = [...byColor.values()]
  const candidates = all.length <= MAX_SEARCH_MATERIALS ? all
    : all.sort((a, b) => labDistance(targetLab, a.lab) - labDistance(targetLab, b.lab)).slice(0, MAX_SEARCH_MATERIALS)

  let best: MixSuggestion | null = null
  const consider = (group: ReadonlyArray<MixMaterial>, shares: readonly number[]) => {
    const color = mixFilamentColors(group.map((material) => material.color), shares, table)
    const distance = labDistance(targetLab, rgbToLab(parseColor(color)!))
    if (best && distance >= best.distance) return
    best = { components: group.map(({ id, color: own }, index) => ({ id, color: own, ratio: shares[index]! })), color, distance }
  }

  const pairShares = searchShares(2)
  const tripleShares = searchShares(3)
  candidates.forEach((first, i) => candidates.slice(i + 1).forEach((second, offset) => {
    for (const shares of pairShares) consider([first, second], shares)
    for (const third of candidates.slice(i + offset + 2)) {
      for (const shares of tripleShares) consider([first, second, third], shares)
    }
  }))
  return best
}

/** The mix from one of Bambu's kits that came out closest to a colour, or null without its data. */
export function closestKitMix(target: string, kit: MixingKit, table: MeasuredMixTable): MeasuredMix | null {
  const rgb = parseColor(target)
  if (!rgb) return null
  const lab = rgbToLab(rgb)
  let best: { mix: MeasuredMix; distance: number } | null = null
  for (const mix of table.mixes) {
    const distance = mix.kit === kit ? labDistance(lab, mix.lab) : Infinity
    if (distance < (best?.distance ?? Infinity)) best = { mix, distance }
  }
  return best?.mix ?? null
}

/**
 * The base colours of one of Bambu's kits, read from the measured table rather than written down
 * here: the table is the record of what Bambu sells and measured, and it travels with the slicer.
 * Empty without the table, or when it holds nothing for that kit.
 */
export function mixingKitColors(kit: MixingKit, table: MeasuredMixTable | null | undefined): string[] {
  const colors = new Set<string>()
  for (const mix of table?.mixes ?? []) {
    if (mix.kit !== kit) continue
    for (const component of mix.components) {
      const rgb = parseColor(component.color)
      if (rgb) colors.add(formatColor(rgb))
    }
  }
  return [...colors]
}

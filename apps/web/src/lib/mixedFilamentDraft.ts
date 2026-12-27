/**
 * The rules of the colour mixing dialog, apart from its controls: which drafts can be used, how
 * shares are kept at 100%, which mixes are worth suggesting, and how a target colour is matched.
 */
import { formatNozzleDiameterLabel, MIXED_GRADIENT_MAX_RATIO, MIXED_GRADIENT_MIN_RATIO, mixFilamentColors, suggestFilamentMix, type MeasuredMixTable,
  type MixedFilamentConfig } from '@printstream/shared'
import { tr } from '../localization/i18n'
import { findPaletteKit, paletteKitRecipe } from './paletteKit'

/** The least a material may contribute, in percent. Below this the slicer's layers stop blending. */
export const MIN_MIX_SHARE = 10

/** More suggestions than this are noise rather than choice. */
const MAX_SUGGESTIONS = 48

/** A physical material that can go into a mix. */
export interface MixedFilamentComponentOption {
  id: number
  /** Its slot number in the list. */
  number: number
  /** Its number and name together, for a sentence: "Material 2: PLA Basic". */
  label: string
  /** Its name alone, for a list that already shows the number. */
  name: string
  /** Its material type ("PLA"), or the best name there is for it while {@link isTypeKnown} is false. */
  type: string
  /**
   * False when nothing says what the material is made of (no preset chosen, none in the file). Such
   * a material is never judged the wrong type for a mix: a name is not a type. Absent means known.
   */
  isTypeKnown?: boolean
  color: string
  /** The nozzle size it prints with, when the print mixes sizes. */
  nozzleSize?: string | null
  /** Whether it uses the preset of Bambu's PLA Palette mixing kit. */
  isPalette?: boolean
  /** Why colour matching leaves it out, as BambuStudio does; absent when it may be used. */
  matchBlock?: ColorMatchBlock
}

/**
 * Why a material cannot take part in colour matching: the blend is worked out from one opaque
 * colour, which a see-through or multi-coloured filament does not have, and a support material is
 * no colour to print with.
 */
export type ColorMatchBlock = 'support' | 'transparent' | 'multicolor'

/** The most materials the slicer blends into one. */
export const MAX_MIX_COMPONENTS = 3

export interface MixDraft {
  componentIds: number[]
  /** Whole percentages in the same order. */
  shares: number[]
}

export type MixDraftProblem =
  | { kind: 'missing' | 'duplicate' | 'shares' | 'count' }
  | { kind: 'type' | 'size'; first: MixedFilamentComponentOption; second: MixedFilamentComponentOption }

/** Even shares in whole percent, the first taking what does not divide. */
export function evenShares(count: number): number[] {
  const share = Math.floor(100 / count)
  return Array.from({ length: count }, (_unused, index) => index === 0 ? 100 - share * (count - 1) : share)
}

/**
 * Set one material's share and give the rest to the others in the proportions they had, so the
 * shares always make 100% and none drops below the least a mix allows. As in BambuStudio
 * (`MixedFilamentDialog::apply_manual_ratio`).
 */
export function balanceShares(shares: readonly number[], index: number, value: number): number[] {
  const others = shares.flatMap((_share, at) => at === index ? [] : [at])
  if (others.length === 0) return [100]
  const share = Math.min(Math.max(Math.round(value), MIN_MIX_SHARE), 100 - MIN_MIX_SHARE * others.length)
  const remaining = 100 - share
  const othersTotal = others.reduce((sum, at) => sum + shares[at]!, 0)
  const next = [...shares]
  next[index] = share
  for (const at of others) {
    const proportion = othersTotal > 0 ? shares[at]! / othersTotal : 1 / others.length
    next[at] = Math.max(Math.round(remaining * proportion), MIN_MIX_SHARE)
  }

  // Rounding and the minimum can miss 100 by a little: the largest of the others takes it up. The
  // bound on `share` above guarantees it has enough to give.
  let excess = next.reduce((sum, entry) => sum + entry, 0) - 100
  while (excess !== 0) {
    const largest = others.reduce((best, at) => next[at]! > next[best]! ? at : best, others[0]!)
    next[largest]! -= Math.sign(excess)
    excess -= Math.sign(excess)
  }
  return next
}

/** Stored fractions as whole percentages that add up to 100. */
export function sharesFromRatios(ratios: readonly number[] | undefined, count: number): number[] {
  if (ratios?.length !== count) return evenShares(count)
  const shares = ratios.map((ratio) => Math.round(ratio * 100))
  shares[count - 1]! += 100 - shares.reduce((sum, share) => sum + share, 0)
  return shares
}

/** A draft as the project stores a plain mix: shares as fractions, no gradient. */
export function mixConfigFromDraft(draft: MixDraft): MixedFilamentConfig {
  return {
    componentIds: [...draft.componentIds],
    ratios: draft.shares.map((share) => share / 100),
    gradient: false,
    gradientRange: [MIXED_GRADIENT_MIN_RATIO, MIXED_GRADIENT_MAX_RATIO],
    gradientCurve: null,
    gradientPerPart: false,
    issues: []
  }
}

/** The materials of a draft, leaving out any that are gone. */
export function draftMaterials(draft: MixDraft, materials: readonly MixedFilamentComponentOption[]): MixedFilamentComponentOption[] {
  return draft.componentIds.flatMap((id) => materials.find((material) => material.id === id) ?? [])
}

/**
 * Everything wrong with a draft, in the order the dialog would have it put right. A missing
 * material is reported alone, because nothing else can be judged until it is chosen.
 */
export function findMixDraftProblems(draft: MixDraft, materials: readonly MixedFilamentComponentOption[]): MixDraftProblem[] {
  const selected = draftMaterials(draft, materials)
  const [first] = selected
  if (!first || selected.length < 2 || selected.length !== draft.componentIds.length) return [{ kind: 'missing' }]

  const problems: MixDraftProblem[] = []
  // Replacing a material in a mix can leave it with more parts than the mixing dialogs make.
  if (selected.length > MAX_MIX_COMPONENTS) problems.push({ kind: 'count' })
  if (new Set(draft.componentIds).size !== draft.componentIds.length) problems.push({ kind: 'duplicate' })

  // A material of unknown type is given the benefit of the doubt, as BambuStudio gives it.
  const known = selected.filter((material) => material.isTypeKnown !== false)
  const otherType = known.find((material) => material.type !== known[0]!.type)
  if (otherType) problems.push({ kind: 'type', first: known[0]!, second: otherType })
  const otherSize = selected.find((material) => (material.nozzleSize ?? null) !== (first.nozzleSize ?? null))
  if (otherSize) problems.push({ kind: 'size', first, second: otherSize })

  const areSharesValid = draft.shares.length === selected.length
    && draft.shares.every((share) => Number.isInteger(share) && share >= MIN_MIX_SHARE)
    && draft.shares.reduce((sum, share) => sum + share, 0) === 100
  if (!areSharesValid) problems.push({ kind: 'shares' })
  return problems
}

/** The first thing that stops a draft from being used, or null when it is fine. */
export function findMixDraftProblem(draft: MixDraft, materials: readonly MixedFilamentComponentOption[]): MixDraftProblem | null {
  return findMixDraftProblems(draft, materials)[0] ?? null
}

/** Whether two materials are of one type, as far as is known: a name never counts against either. */
export function areTypesCompatible(a: MixedFilamentComponentOption, b: MixedFilamentComponentOption): boolean {
  return a.isTypeKnown === false || b.isTypeKnown === false || a.type === b.type
}

/** The type a mix of these materials has: the first one known, or the best name there is. */
export function mixMaterialType(materials: readonly MixedFilamentComponentOption[]): string | undefined {
  return (materials.find((material) => material.isTypeKnown !== false) ?? materials[0])?.type
}

/**
 * The materials sorted into groups that can print together: one nozzle size and one type each. A
 * material of unknown type can go with any type, so it is in every group of its nozzle size.
 */
function mixableGroups(materials: readonly MixedFilamentComponentOption[]): MixedFilamentComponentOption[][] {
  const canPrintTogether = (a: MixedFilamentComponentOption, b: MixedFilamentComponentOption) =>
    (a.nozzleSize ?? null) === (b.nozzleSize ?? null) && areTypesCompatible(a, b)
  // Known types first: an unknown one only starts a group where its nozzle size has no known type.
  const isUnknown = (material: MixedFilamentComponentOption) => material.isTypeKnown === false
  const leaders: MixedFilamentComponentOption[] = []
  for (const material of [...materials.filter((entry) => !isUnknown(entry)), ...materials.filter(isUnknown)]) {
    if (!leaders.some((leader) => canPrintTogether(leader, material))) leaders.push(material)
  }
  return leaders.map((leader) => materials.filter((material) => canPrintTogether(leader, material)))
}

/** Whether two materials can share a mix: one type, one nozzle size, two different colours. */
function canPair(a: MixedFilamentComponentOption, b: MixedFilamentComponentOption): boolean {
  return areTypesCompatible(a, b) && (a.nozzleSize ?? null) === (b.nozzleSize ?? null) && a.color !== b.color
}

/** The pair a new mix starts from: the first two materials that can be mixed, else the first two. */
export function startingMix(materials: readonly MixedFilamentComponentOption[]): MixDraft {
  for (const [index, first] of materials.entries()) {
    const second = materials.slice(index + 1).find((material) => canPair(first, material))
    if (second) return { componentIds: [first.id, second.id], shares: evenShares(2) }
  }
  const componentIds = materials.slice(0, 2).map((material) => material.id)
  return { componentIds, shares: evenShares(componentIds.length || 1) }
}

export interface MixSwatch extends MixDraft {
  color: string
  /** Set when the recipe is one Bambu measured for its mixing kit, rather than a prediction. */
  isKitRecipe?: boolean
}

/**
 * Ready-made mixes of two or three of the loaded materials, each colour once. Support materials are
 * left out, as in BambuStudio; they can still be mixed by hand.
 */
export function suggestedMixes(
  materials: readonly MixedFilamentComponentOption[],
  count: number,
  table: MeasuredMixTable | null
): MixSwatch[] {
  const byColor = new Map<string, MixSwatch>()
  const add = (group: readonly MixedFilamentComponentOption[], shares: number[]) => {
    if (byColor.size >= MAX_SUGGESTIONS) return
    const color = mixFilamentColors(group.map((material) => material.color), shares, table)
    if (!byColor.has(color)) byColor.set(color, { componentIds: group.map((material) => material.id), shares, color })
  }

  const printable = materials.filter((material) => material.matchBlock !== 'support')
  printable.forEach((first, i) => printable.slice(i + 1).forEach((second, offset) => {
    if (!canPair(first, second)) return
    if (count === 2) {
      add([first, second], [50, 50])
      return
    }
    for (const third of printable.slice(i + offset + 2)) {
      if (!canPair(first, third) || !canPair(second, third)) continue
      for (const shares of [[50, 25, 25], [25, 50, 25], [25, 25, 50]]) add([first, second, third], shares)
    }
  }))
  return [...byColor.values()]
}

/**
 * The closest mix to a colour that these materials can make, or null when there is nothing to mix.
 *
 * A project holding Bambu's complete mixing kit gets the kit's measured recipe, as in BambuStudio.
 * Otherwise only materials that can print together are combined, so the search runs once per type
 * and nozzle size and the closest answer wins.
 */
export function matchColor(
  targetColor: string,
  materials: readonly MixedFilamentComponentOption[],
  table: MeasuredMixTable | null
): MixSwatch | null {
  const usable = materials.filter((material) => !material.matchBlock)
  const kitRecipe = paletteKitRecipe(targetColor, findPaletteKit(usable, table), table)
  if (kitRecipe && findMixDraftProblem(kitRecipe, usable) === null) return { ...kitRecipe, isKitRecipe: true }

  const best = mixableGroups(usable)
    .flatMap((group) => suggestFilamentMix(targetColor, group, table) ?? [])
    .sort((a, b) => a.distance - b.distance)[0]
  if (!best || best.components.length < 2) return null
  return {
    componentIds: best.components.map((component) => component.id),
    shares: best.components.map((component) => component.ratio),
    color: best.color
  }
}

/** The closest mix to one material's colour, made from the others. */
export function matchMaterialColor(
  targetId: number,
  materials: readonly MixedFilamentComponentOption[],
  table: MeasuredMixTable | null
): MixSwatch | null {
  const target = materials.find((material) => material.id === targetId)
  if (!target || target.matchBlock) return null
  return matchColor(target.color, materials.filter((material) => material.color !== target.color), table)
}

/** Say what is wrong with a mix, naming the two materials when they do not go together. */
export function describeMixProblem(problem: MixDraftProblem): string {
  switch (problem.kind) {
    case 'missing':
      return tr('library.materials.mixed-missing')
    case 'duplicate':
      return tr('library.materials.mixed-duplicate')
    case 'shares':
      return tr('library.materials.mixed-ratio-invalid', { min: MIN_MIX_SHARE })
    case 'count':
      return tr('library.materials.mixed-too-many', { max: MAX_MIX_COMPONENTS })
    case 'type':
      return tr('library.materials.mixed-type-mismatch', {
        first: problem.first.number, firstType: problem.first.type, second: problem.second.number, secondType: problem.second.type
      })
    case 'size': {
      const size = (material: MixedFilamentComponentOption) => formatNozzleDiameterLabel(material.nozzleSize ?? '') ?? ''
      return tr('library.materials.mixed-size-mismatch', {
        first: problem.first.number, firstSize: size(problem.first), second: problem.second.number, secondSize: size(problem.second)
      })
    }
  }
}

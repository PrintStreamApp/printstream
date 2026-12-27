/**
 * BambuStudio's support-material combination lookup: which table entry applies when one support
 * material is printed under one or more model materials on a given printer.
 *
 * The table itself is GENERATED from Studio's `support_recommended_params.json`
 * (`generated/support-recommended-params.generated.ts`, by
 * `scripts/dev/generate-support-recommended-params.mjs`). This module is the port of the matcher
 * in `src/libslic3r/SupportRecommendedParams.cpp` plus the gap fix-up of
 * `query_support_recommended_params_for_combination` (ConfigManipulation.cpp), as of BambuStudio
 * 02.09.02.65. It owns only the raw lookup; deciding when to ask, what to add to the answer and
 * what to filter against a live config belongs to `support-recommendations.ts`, the one caller.
 *
 * The rules, in Studio's own order:
 * - An entry matches a material by `name`, by `type`, by a filament property (`soluble`,
 *   `support`) or, on the model side only, `any`. A name match is more specific than a type
 *   match, which is more specific than the rest.
 * - Among matching entries the highest `priority` wins. Ties go to the more specific match,
 *   model side compared first, and then to the LATER entry in the table.
 * - Entries naming printers are tried first; entries naming none are the defaults, used when no
 *   printer entry matches. A printer entry that leaves a top or bottom Z distance out inherits
 *   the zero-gap decision of the matching default entry.
 * - With several model materials every one of them must match. The entry with the lowest
 *   priority is the one offered (the first material wins a tie), and a zero gap or the
 *   support-base permission holds only when it holds for every material.
 *
 * Deliberate differences from Studio, all on the INPUT side:
 * - Names. Studio compares its preset alias exactly. Ours arrive less uniformly: a 3MF carries
 *   the full preset name with its `@printer` suffix, while picker labels drop the vendor prefix.
 *   So names compare case-insensitively with the suffix stripped, and a name missing the `Bambu`
 *   prefix is also tried with it. That is slightly broader (a non-Bambu "ASA"-named preset can
 *   reach a "Bambu ASA" entry), which is accepted: the user still confirms.
 * - Printers. Studio compares `printer_model` strings exactly. Ours arrive as a model key, a
 *   display name or a preset name, so both sides go through `canonicalBambuModelKey`. Distinct
 *   models stay distinct (an H2D Pro never takes an H2D entry); an unrecognised printer simply
 *   gets the default entries.
 */
import { canonicalBambuModelKey } from './bambu-model-keys.js'
import {
  SUPPORT_RECOMMENDED_PARAMS,
  type SupportRecommendedMatchKind,
  type SupportRecommendedParamsEntry
} from './generated/support-recommended-params.generated.js'

/** What the matcher needs to know about one filament (Studio's `SupportMaterialProperties`). */
export interface SupportMaterialProperties {
  /** Preset or display name; null or blank never matches a `name` entry. */
  name: string | null
  /** `filament_type` as Studio stores it (`PLA`, not a derived `PLA-S`). */
  type: string | null
  /** `filament_soluble`. */
  soluble: boolean
  /** `filament_is_support`. */
  support: boolean
}

/** The outcome of a lookup that found an entry (Studio's `SupportMaterialCombination`). */
export interface SupportMaterialCombination {
  /** The entry whose values are recommended. */
  entry: SupportRecommendedParamsEntry
  /** The top interface gap should be zero. */
  zeroTop: boolean
  /** The bottom interface gap should be zero. */
  zeroBottom: boolean
  /** The support material also suits the support base. */
  useAsSupportBase: boolean
}

/** A multi-material outcome: also which model material's entry was chosen. */
export interface SupportMaterialCombinationForModels extends SupportMaterialCombination {
  /** Index into the model materials passed in. */
  modelIndex: number
}

const TOP_GAP_KEY = 'support_top_z_distance'
const BOTTOM_GAP_KEY = 'support_bottom_z_distance'

/** Studio's `EPSILON`: a recommended distance this close to zero counts as a zero gap. */
const ZERO_GAP_EPSILON = 1e-4

/** Drop a preset name's `@printer` compatibility suffix ("Bambu ASA @BBL H2D" -> "Bambu ASA"). */
export function stripPresetPrinterSuffix(name: string): string {
  const at = name.indexOf('@')
  return (at === -1 ? name : name.slice(0, at)).trim()
}

/**
 * The comparison key material names and types are matched under: `@printer` suffix stripped,
 * whitespace collapsed, case folded. Also what callers should use to COMPARE material names, so
 * "the same name" means the same thing on both sides.
 */
export function normalizeMaterialNameKey(value: string): string {
  return stripPresetPrinterSuffix(value).replace(/\s+/g, ' ').trim().toLowerCase()
}

/** A name also tries its `Bambu`-prefixed form: see the header on vendor stripping. */
function nameKeyCandidates(name: string | null): string[] {
  const key = name ? normalizeMaterialNameKey(name) : ''
  if (!key) return []
  return key.startsWith('bambu ') ? [key] : [key, `bambu ${key}`]
}

/** Whether a table list holds one of the candidate keys. An empty candidate never matches. */
function listContains(list: readonly string[], candidates: readonly string[]): boolean {
  return list.some((item) => candidates.includes(normalizeMaterialNameKey(item)))
}

/**
 * How specifically one side of an entry matches a material: 0 for no match, then name (3) over
 * type (2) over a property or `any` (1). Studio's `material_specificity`.
 */
function materialSpecificity(
  kind: SupportRecommendedMatchKind,
  list: readonly string[],
  material: SupportMaterialProperties
): number {
  switch (kind) {
    case 'name':
      return listContains(list, nameKeyCandidates(material.name)) ? 3 : 0
    case 'type': {
      const typeKey = material.type ? normalizeMaterialNameKey(material.type) : ''
      return typeKey && listContains(list, [typeKey]) ? 2 : 0
    }
    case 'any':
      return 1
    case 'soluble':
      return material.soluble ? 1 : 0
    case 'support':
      return material.support ? 1 : 0
  }
}

/** Whether an entry is in the scope being searched: the printer's own entries, or the defaults. */
function entryInScope(entry: SupportRecommendedParamsEntry, printerKey: string | null, defaults: boolean): boolean {
  if (defaults) return entry.printerModels.length === 0
  return printerKey !== null && entry.printerModels.some((model) => canonicalBambuModelKey(model) === printerKey)
}

/** Lexicographic comparison of two `(priority, modelRank, supportRank)` ranks. */
function compareRank(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < left.length; index += 1) {
    const difference = left[index]! - right[index]!
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * The best entry for one support/model pair within one scope. Studio's
 * `find_support_recommended_params`: the comparison is `>=`, so of two equally ranked entries the
 * later one in the table wins.
 */
function findEntry(
  support: SupportMaterialProperties,
  model: SupportMaterialProperties,
  printerKey: string | null,
  defaults: boolean
): SupportRecommendedParamsEntry | null {
  let best: SupportRecommendedParamsEntry | null = null
  let bestRank: readonly number[] = []
  for (const entry of SUPPORT_RECOMMENDED_PARAMS) {
    if (!entryInScope(entry, printerKey, defaults)) continue
    const supportRank = materialSpecificity(entry.supportMatch, entry.supportMaterials, support)
    if (supportRank === 0) continue
    const modelRank = materialSpecificity(entry.modelMatch, entry.modelMaterials, model)
    if (modelRank === 0) continue

    const rank = [entry.priority, modelRank, supportRank]
    if (best === null || compareRank(rank, bestRank) >= 0) {
      best = entry
      bestRank = rank
    }
  }
  return best
}

/** An entry's recommended distance for one gap key, or null when it does not set one. */
function recommendedDistance(entry: SupportRecommendedParamsEntry | null, key: string): number | null {
  const value = entry?.params[key]
  if (value === undefined) return null
  const distance = Number(value)
  return Number.isFinite(distance) ? distance : null
}

/**
 * The entry for ONE support/model material pair: the printer's entry when one matches, otherwise
 * the default entry, or null when neither does.
 *
 * The gap decisions fall back from the printer entry to the default entry key by key, so a
 * printer entry that only changes a speed keeps the zero gap its default counterpart asks for.
 * The support-base permission does not fall back: the chosen entry decides alone, so a printer
 * entry can withhold what its default allows.
 */
export function evaluateSupportMaterialCombination(
  support: SupportMaterialProperties,
  model: SupportMaterialProperties,
  printerModel: string | null | undefined
): SupportMaterialCombination | null {
  const printerKey = canonicalBambuModelKey(printerModel)
  const printerEntry = printerKey ? findEntry(support, model, printerKey, false) : null
  const defaultEntry = findEntry(support, model, printerKey, true)
  const entry = printerEntry ?? defaultEntry
  if (!entry) return null

  const zeroGap = (key: string): boolean => {
    const distance = recommendedDistance(printerEntry, key) ?? recommendedDistance(defaultEntry, key)
    return distance !== null && Math.abs(distance) < ZERO_GAP_EPSILON
  }
  return {
    entry,
    zeroTop: zeroGap(TOP_GAP_KEY),
    zeroBottom: zeroGap(BOTTOM_GAP_KEY),
    useAsSupportBase: entry.useAsSupportBase
  }
}

/**
 * The entry for one support material under SEVERAL model materials, or null when any of them has
 * none (or the list is empty).
 *
 * When the materials match different entries, the lowest priority one is the most conservative
 * choice and is the one returned; the first material wins a tie. The zero gaps and the
 * support-base permission are true only if they are for every material.
 */
export function evaluateSupportMaterialCombinationForModels(
  support: SupportMaterialProperties,
  models: readonly SupportMaterialProperties[],
  printerModel: string | null | undefined
): SupportMaterialCombinationForModels | null {
  let chosen: SupportMaterialCombination | null = null
  let modelIndex = 0
  let zeroTop = true
  let zeroBottom = true
  let useAsSupportBase = true

  for (const [index, model] of models.entries()) {
    const combination = evaluateSupportMaterialCombination(support, model, printerModel)
    if (!combination) return null

    zeroTop &&= combination.zeroTop
    zeroBottom &&= combination.zeroBottom
    useAsSupportBase &&= combination.useAsSupportBase
    if (chosen === null || combination.entry.priority < chosen.entry.priority) {
      chosen = combination
      modelIndex = index
    }
  }
  if (!chosen) return null
  return { entry: chosen.entry, zeroTop, zeroBottom, useAsSupportBase, modelIndex }
}

/**
 * The values a combination recommends, as serialized process-config scalars.
 *
 * Starts from the chosen entry's values, then makes the two gaps follow the COMBINED decision
 * rather than that one entry: a zero gap every material agrees on is added even when the entry
 * inherited it, and the entry's own zero gap is dropped when another material does not share it.
 */
export function supportCombinationChanges(combination: SupportMaterialCombination): Record<string, string> {
  const changes: Record<string, string> = { ...combination.entry.params }
  const gaps: Array<[string, boolean]> = [[TOP_GAP_KEY, combination.zeroTop], [BOTTOM_GAP_KEY, combination.zeroBottom]]
  for (const [key, zero] of gaps) {
    if (zero) {
      changes[key] = '0'
      continue
    }
    const own = recommendedDistance(combination.entry, key)
    if (own !== null && Math.abs(own) < ZERO_GAP_EPSILON) delete changes[key]
  }
  return changes
}

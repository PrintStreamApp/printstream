/**
 * Support-settings prompts for a change of support material: what to offer when the user picks a
 * support INTERFACE or support BASE filament, and what to offer back when the interface stops
 * being a material that needed special settings.
 *
 * This is the pure decision half of BambuStudio's "Suggestion" dialogs, ported from
 * `SupportComboAdvisor.cpp` (`compute_support_interface_recommendation`,
 * `SupportComboBaseline::still_applied`) and the `support_filament` /
 * `support_interface_filament` branches of `Tab::on_value_change`, as of BambuStudio 02.09.02.65.
 * Every recommendation comes from the generated table through
 * `support-recommended-combinations.ts`; Studio deleted its hard-coded cases in 2.9 and so did we.
 *
 * Three decisions, each returning null when there is nothing worth asking:
 * - {@link decideSupportInterfaceChange}: the interface filament changed. Either the new one
 *   forms a combination with every model material (offer its settings), or the old one did and
 *   the new one does not (offer to put the settings that are still in place back to default).
 * - {@link decideSupportBaseChange}: the base filament changed. A combination that suits the
 *   base gets its settings offered, with the same filament taking over the interface; any other
 *   combination is one Studio warns against using as the base.
 * - {@link recommendSupportSettingsForInterfaceFilament}: the forward half on its own.
 *
 * Contract for callers: pass the config the edit has ALREADY landed in. Returned changes are
 * filtered against it, so a non-null answer always means at least one value would really move.
 *
 * A host has to say which materials the plate's model objects print with (`modelFilamentIds`).
 * Studio scans the plate for them and recommends nothing when it finds none; a host that cannot
 * tell therefore gets no prompt at all.
 *
 * Where our inputs are weaker than Studio's, the fallbacks are kept and are deliberate:
 * - `filament_is_support` and `filament_soluble` may be missing from a project. Then a material
 *   counts as support by Bambu's naming and as soluble by its type; see
 *   {@link isSupportMaterialFilament} and {@link isSolubleFilament}.
 * - Our filament type can be the derived display type (`PLA-S`). Studio stores the base polymer
 *   and a flag, and the table is written against that, so the suffix is removed before matching.
 * - The model materials may be "every project material" where Studio would know the plate's
 *   real ones, so the support filament's own slot is never counted among them (see
 *   `distinctModelMaterials`).
 *
 * Not ported, and each is a prompt Studio has that we do not:
 * - The stand-alone "turn thick bridges off" suggestion. Thick bridges IS added to a combination's
 *   own suggestion, as in Studio; it is never suggested by itself.
 * - The restore offer after a filament is DELETED, and the per-object and per-plate scopes. Only
 *   the global process settings are covered.
 * - The multi-diameter project gaps: the top and bottom gap are compared against, and written
 *   to, the process config only.
 * - A remembered baseline. Studio caches the last recommendation per tab; we recompute what the
 *   previous interface filament recommended from the config as it stands. The one visible
 *   difference: thick bridges, once switched off by a suggestion, is not offered back.
 *
 * Counterpart: `ProcessSettingsDialog` (apps/web) calls the two `decide` functions from its
 * scalar-change handler and applies the answer through the same commit path as a manual edit.
 */
import { isSupportDisplayFilamentType } from './slicing-preset-identity.js'
import type { ProcessConfig, ProcessConfigValue } from './process-settings.js'
import {
  evaluateSupportMaterialCombinationForModels,
  normalizeMaterialNameKey,
  stripPresetPrinterSuffix,
  supportCombinationChanges,
  type SupportMaterialProperties
} from './support-recommended-combinations.js'
import { text, type LocalizedText } from './messages/catalogs.js'

/** One project material, as much of it as the classification needs. */
export interface SupportRecommendationFilament {
  /** 1-based slot index: the value `support_interface_filament` stores. */
  id: number
  /** `filament_type` (e.g. `PLA`, `TPU`, or the derived `PLA-S`). */
  filamentType: string | null
  /** Preset/display name (e.g. `Bambu Support For PLA/PETG`). */
  filamentName: string | null
  /** The project's `filament_is_support` flag for this slot, when the 3MF carried one. */
  isSupport?: boolean | null
  /** The project's `filament_soluble` flag for this slot, when the 3MF carried one. */
  isSoluble?: boolean | null
}

/** What a decision needs to know besides the config: the materials and the printer. */
export interface SupportRecommendationContext {
  /** Every material the plate/project carries. */
  filaments: readonly SupportRecommendationFilament[]
  /**
   * Ids (into `filaments`) of the materials the target plate's MODEL OBJECTS print with,
   * mirroring Studio's scan of the current plate. Every one of them has to form a combination
   * with the support material. Omitted or empty (the host has no plate context) means no prompt.
   */
  modelFilamentIds?: readonly number[]
  /**
   * The printer being sliced for, in any spelling `canonicalBambuModelKey` reads. Selects the
   * printer's own table entries; unknown or omitted leaves the default entries.
   */
  printerModel?: string | null
}

export interface SupportRecommendationInput extends SupportRecommendationContext {
  /** 1-based interface filament slot the user just chose; 0 is BambuStudio's "Default". */
  interfaceFilamentId: number
  /** The effective process config the change has landed in. */
  config: ProcessConfig
}

export interface SupportRecommendation {
  /** One sentence naming the material situation, for the prompt copy, as catalog text. */
  reason: LocalizedText
  /** Recommended values, already narrowed to the keys that would actually change. */
  changes: Record<string, string>
}

/** The answer to an interface filament change: see {@link decideSupportInterfaceChange}. */
export type SupportInterfaceChangeDecision =
  | { kind: 'recommend'; recommendation: SupportRecommendation }
  /** `restore` maps each setting still at its recommended value to the default it would return to. */
  | { kind: 'restore'; restore: ProcessConfig }

/** The answer to a base filament change: see {@link decideSupportBaseChange}. */
export type SupportBaseChangeDecision =
  | { kind: 'recommend'; recommendation: SupportRecommendation }
  /** The filament forms a combination that does not suit the support base. */
  | { kind: 'notRecommended' }

/** A support material that forms a combination, with everything Studio would recommend for it. */
interface SupportCombinationResolution {
  /** The full recommended set, NOT filtered against the config. */
  recommended: Record<string, string>
  reason: LocalizedText
  /** The material also suits the support base. */
  useAsSupportBase: boolean
}

const SUPPORT_FILAMENT_KEY = 'support_filament'
const SUPPORT_INTERFACE_FILAMENT_KEY = 'support_interface_filament'
const TOP_GAP_KEY = 'support_top_z_distance'
const THICK_BRIDGES_KEY = 'thick_bridges'

/**
 * Filament types treated as soluble when the project carries no `filament_soluble` flag.
 * Deliberately short: these are the only water-soluble families Bambu ships profiles for,
 * and a wrong guess here offers a set of support settings the material does not need.
 */
const SOLUBLE_FILAMENT_TYPES: ReadonlySet<string> = new Set(['PVA', 'BVOH'])

function normalizeType(filamentType: string | null | undefined): string {
  return (filamentType ?? '').trim().toUpperCase()
}

/**
 * The filament type as Studio stores it. Ours can be the derived display type of a support
 * filament (`PLA-S`); Studio keeps the base polymer (`PLA`) and a flag, and the table's type
 * entries are written against the base polymer.
 */
function studioFilamentType(filamentType: string | null): string | null {
  const type = filamentType?.trim() ?? ''
  if (!type) return null
  return isSupportDisplayFilamentType(type) ? type.slice(0, -2) : type
}

/**
 * Whether a material is a dedicated support material. The project's `filament_is_support`
 * flag wins when present; otherwise fall back to Bambu's naming, where support materials
 * carry a `-S` type suffix (`PLA-S`) or a "Support" preset name
 * ("Bambu Support For PLA/PETG"). The flag is authoritative because the fallbacks would
 * also match a user-renamed ordinary filament.
 */
export function isSupportMaterialFilament(filament: SupportRecommendationFilament): boolean {
  if (filament.isSupport != null) return filament.isSupport
  if (isSupportDisplayFilamentType(filament.filamentType)) return true
  return (filament.filamentName ?? '').toUpperCase().includes('SUPPORT')
}

/**
 * Whether a material dissolves away. `filament_soluble` wins when the project carried it;
 * otherwise fall back to the soluble filament families ({@link SOLUBLE_FILAMENT_TYPES}).
 */
export function isSolubleFilament(filament: SupportRecommendationFilament): boolean {
  if (filament.isSoluble != null) return filament.isSoluble
  return SOLUBLE_FILAMENT_TYPES.has(normalizeType(filament.filamentType))
}

/** One filament in the shape the table matcher reads. */
function materialProperties(filament: SupportRecommendationFilament): SupportMaterialProperties {
  return {
    name: filament.filamentName,
    type: studioFilamentType(filament.filamentType),
    soluble: isSolubleFilament(filament),
    support: isSupportMaterialFilament(filament)
  }
}

/**
 * Every distinct model material in scope, in first-seen order. Two slots holding the same
 * material (same name and type) are one material to the table, as in Studio.
 *
 * The support filament's OWN slot is left out, which Studio does not do. Studio knows which
 * slots the plate's objects really print with; a host here often only knows "every project
 * material" (the editor, an all-plates slice), and that list includes the slot the user just
 * picked for support. Counted as a model material it would have to form a combination with
 * itself, which nothing does, and PLA chosen to support a TPU print would never prompt. The cost
 * is a prompt Studio would withhold when the model genuinely prints with that slot too.
 */
function distinctModelMaterials(context: SupportRecommendationContext, supportFilamentId: number): SupportMaterialProperties[] {
  const seen = new Set<string>()
  const materials: SupportMaterialProperties[] = []
  for (const id of context.modelFilamentIds ?? []) {
    if (id === supportFilamentId) continue
    const filament = context.filaments.find((entry) => entry.id === id)
    if (!filament) continue
    const material = materialProperties(filament)
    const key = `${normalizeMaterialNameKey(material.name ?? '')}|${normalizeType(material.type)}`
    if (seen.has(key)) continue
    seen.add(key)
    materials.push(material)
  }
  return materials
}

/** The first element of a config value, or '' when the key is absent. */
function configScalar(config: ProcessConfig, key: string): string {
  const value = config[key]
  if (value === undefined) return ''
  return Array.isArray(value) ? value[0] ?? '' : value
}

/** A filament-slot setting as a 1-based slot number; 0 for "Default", absent or unreadable. */
function configFilamentId(config: ProcessConfig, key: string): number {
  const id = Number.parseInt(configScalar(config, key), 10)
  return Number.isFinite(id) && id > 0 ? id : 0
}

/** Whether a config holds a zero for a distance key (absent is not zero). */
function isZeroDistance(value: string): boolean {
  return value.trim() !== '' && Number(value) === 0
}

/**
 * Whether the suggestion should also switch thick bridges off: they are on, and the top gap will
 * be zero, either because the recommendation zeroes it or because it already is. Studio folds
 * this into the same dialog so one change does not raise two.
 */
function shouldDisableThickBridges(recommended: Readonly<Record<string, string>>, config: ProcessConfig): boolean {
  if (configScalar(config, THICK_BRIDGES_KEY) !== '1') return false
  const topGap = recommended[TOP_GAP_KEY] ?? configScalar(config, TOP_GAP_KEY)
  return isZeroDistance(topGap)
}

/**
 * The prompt sentence. An entry that matched a particular model material names both materials;
 * one that holds under any model material says what kind of support material it is instead.
 */
function combinationReason(
  support: SupportRecommendationFilament,
  matchedModel: SupportMaterialProperties,
  modelMatch: string
): LocalizedText {
  if (modelMatch !== 'name' && modelMatch !== 'type') {
    return isSolubleFilament(support)
      ? text('support.recommendation.soluble-interface')
      : text('support.recommendation.support-material')
  }
  const supportLabel = support.filamentName
    ? stripPresetPrinterSuffix(support.filamentName)
    : support.filamentType ?? text('support.recommendation.this-material')
  const modelValue = modelMatch === 'name' ? matchedModel.name && stripPresetPrinterSuffix(matchedModel.name) : matchedModel.type
  return text('support.recommendation.combination', {
    material: supportLabel,
    model: modelValue || text('support.recommendation.the-model-material')
  })
}

/**
 * Whether `filamentId` forms a support-material combination with every model material in scope
 * and, if so, the full set Studio would recommend (`compute_support_interface_recommendation`).
 *
 * @param requireInterface the interface prompt recommends nothing while there are no interface
 *   layers to print; the base check passes false, because whether a filament suits the support
 *   base does not depend on the interface.
 */
function resolveSupportCombination(
  filamentId: number,
  context: SupportRecommendationContext,
  config: ProcessConfig,
  requireInterface: boolean
): SupportCombinationResolution | null {
  if (filamentId <= 0) return null
  const interfaceLayers = configScalar(config, 'support_interface_top_layers')
  if (requireInterface && interfaceLayers !== '' && Number(interfaceLayers) <= 0) return null

  const supportFilament = context.filaments.find((filament) => filament.id === filamentId)
  if (!supportFilament) return null
  const support = materialProperties(supportFilament)
  if (!support.type) return null

  const modelMaterials = distinctModelMaterials(context, filamentId)
  const combination = evaluateSupportMaterialCombinationForModels(support, modelMaterials, context.printerModel)
  if (!combination) return null

  const recommended = supportCombinationChanges(combination)
  // A filament fit for the support base is recommended for it as well.
  if (combination.useAsSupportBase) recommended[SUPPORT_FILAMENT_KEY] = String(filamentId)
  if (shouldDisableThickBridges(recommended, config)) recommended[THICK_BRIDGES_KEY] = '0'

  return {
    recommended,
    reason: combinationReason(supportFilament, modelMaterials[combination.modelIndex]!, combination.entry.modelMatch),
    useAsSupportBase: combination.useAsSupportBase
  }
}

/** Narrow a recommended set to the keys whose value would actually move. */
function filterAgainstConfig(recommended: Readonly<Record<string, string>>, config: ProcessConfig): Record<string, string> {
  const changes: Record<string, string> = {}
  for (const [key, value] of Object.entries(recommended)) {
    if (!processValueMatches(config[key], value)) changes[key] = value
  }
  return changes
}

/** A resolution as a prompt, or null when the config already holds everything it recommends. */
function toRecommendation(
  resolution: SupportCombinationResolution,
  recommended: Readonly<Record<string, string>>,
  config: ProcessConfig
): SupportRecommendation | null {
  const changes = filterAgainstConfig(recommended, config)
  if (Object.keys(changes).length === 0) return null
  return { reason: resolution.reason, changes }
}

/**
 * The support settings BambuStudio would recommend for a newly chosen support interface
 * material, or null when it would recommend nothing: no interface selected, no interface layers,
 * a model material the table has no entry for, or a config that already holds every value.
 */
export function recommendSupportSettingsForInterfaceFilament(
  input: SupportRecommendationInput
): SupportRecommendation | null {
  const resolution = resolveSupportCombination(input.interfaceFilamentId, input, input.config, true)
  return resolution ? toRecommendation(resolution, resolution.recommended, input.config) : null
}

/**
 * The settings a combination set that are still in place, mapped to the default each would go
 * back to. A setting the user has since changed by hand is left out, and so is one whose default
 * is the value it already holds or is unknown.
 */
function settingsLeftByCombination(
  recommended: Readonly<Record<string, string>>,
  config: ProcessConfig,
  defaults: ProcessConfig
): ProcessConfig {
  const restore: ProcessConfig = {}
  for (const [key, value] of Object.entries(recommended)) {
    const fallback = defaults[key]
    if (fallback === undefined) continue
    if (!processValueMatches(config[key], value)) continue
    if (processValueMatches(config[key], Array.isArray(fallback) ? fallback[0] ?? '' : fallback)) continue
    restore[key] = fallback
  }
  return restore
}

/**
 * What to ask after the support interface filament changed.
 *
 * `recommend` when the new filament forms a combination. `restore` when the previous one did and
 * the new one does not: Studio's "are you exiting support material usage?" offer. The two cannot
 * both apply, and null means neither does.
 *
 * @param input.previousConfig the config before the edit, which names the previous interface
 * @param input.config the config after it
 * @param input.defaults the values "back to default" means: the resolved preset the dialog
 *   resets a setting to
 */
export function decideSupportInterfaceChange(
  input: SupportRecommendationContext & { previousConfig: ProcessConfig; config: ProcessConfig; defaults: ProcessConfig }
): SupportInterfaceChangeDecision | null {
  const { previousConfig, config, defaults } = input
  const current = resolveSupportCombination(configFilamentId(config, SUPPORT_INTERFACE_FILAMENT_KEY), input, config, true)
  if (current) {
    const recommendation = toRecommendation(current, current.recommended, config)
    return recommendation ? { kind: 'recommend', recommendation } : null
  }

  const previous = resolveSupportCombination(
    configFilamentId(previousConfig, SUPPORT_INTERFACE_FILAMENT_KEY),
    input,
    previousConfig,
    true
  )
  if (!previous) return null
  const restore = settingsLeftByCombination(previous.recommended, config, defaults)
  return Object.keys(restore).length > 0 ? { kind: 'restore', restore } : null
}

/**
 * What to ask after the support BASE filament changed.
 *
 * The same table lookup as for the interface, made even when there are no interface layers. A
 * combination that suits the base is offered with the filament taking over the interface too;
 * any other combination is one Studio warns against ("not recommended for support base"), and
 * the caller should offer to go back to Default. Null when the filament forms no combination at
 * all, which is the ordinary case of supporting a model with its own material.
 */
export function decideSupportBaseChange(
  input: SupportRecommendationContext & { config: ProcessConfig }
): SupportBaseChangeDecision | null {
  const baseFilamentId = configFilamentId(input.config, SUPPORT_FILAMENT_KEY)
  const resolution = resolveSupportCombination(baseFilamentId, input, input.config, false)
  if (!resolution) return null
  if (!resolution.useAsSupportBase) return { kind: 'notRecommended' }

  const recommended = { ...resolution.recommended, [SUPPORT_INTERFACE_FILAMENT_KEY]: String(baseFilamentId) }
  const recommendation = toRecommendation(resolution, recommended, input.config)
  return recommendation ? { kind: 'recommend', recommendation } : null
}

/**
 * Merge an accepted recommendation into a config the way the settings dialog would. A vector
 * value (e.g. `support_interface_speed`, per-extruder `coFloats`) gets the scalar written to
 * EVERY element: Studio's table expresses these uniformly, and keeping a stale second element
 * would leave one extruder on the old speed. Scalars replace as-is.
 */
export function applySupportRecommendationChanges(
  config: ProcessConfig,
  changes: Readonly<Record<string, string>>
): ProcessConfig {
  const next: ProcessConfig = { ...config }
  for (const [key, value] of Object.entries(changes)) {
    const current = config[key]
    next[key] = Array.isArray(current) ? current.map(() => value) : value
  }
  return next
}

/**
 * Whether a config entry already holds the recommended value. Numeric settings compare
 * numerically so a config carrying "0.00" is not proposed a change to "0"; anything else
 * compares as a string. Every value of a vector has to match, since applying the change sets them all.
 */
function processValueMatches(current: ProcessConfigValue | undefined, recommended: string): boolean {
  if (current === undefined) return false
  if (Array.isArray(current)) return current.length > 0 && current.every((value) => processValueMatches(value, recommended))
  const scalar = current
  const currentNumber = Number(scalar)
  const recommendedNumber = Number(recommended)
  if (scalar.trim() !== '' && Number.isFinite(currentNumber) && Number.isFinite(recommendedNumber)) {
    return currentNumber === recommendedNumber
  }
  return scalar === recommended
}

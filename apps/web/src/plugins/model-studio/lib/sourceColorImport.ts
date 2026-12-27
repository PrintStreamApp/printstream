/**
 * Owns source-colour palette matching and the import commit plan shared by the dialog and editor.
 *
 * Each colour of an imported model ends up as one of four things: an existing material, a new
 * material in exactly that colour, a mix of materials the project already has, or nothing yet
 * ("no close match"), which the user has to settle before importing. A plan predicts the ids of
 * the materials and mixes it creates before geometry and paint enter one history step.
 */
import { colorDistance, isNonRenderableThreeMfPartSubtype, MAX_MIXED_FILAMENTS, MAX_PHYSICAL_FILAMENTS, type MeasuredMixTable, type StagedImport,
  type StagedImportFormat } from '@printstream/shared'
import type { QuantizedSourceColors } from '@printstream/shared/three-mf'
import type { FilamentOption } from '../../../components/library/PlateGcodeSections'
import { nextMaterialId } from '../../../components/library/materialIds'
import type { MixedMaterialChoice } from '../../../components/library/useMaterialSlots'
import { matchColor, mixConfigFromDraft, mixMaterialType, type MixDraft, type MixedFilamentComponentOption } from '../../../lib/mixedFilamentDraft'
import { tr } from '../../../localization/i18n'

export const APPEND_SOURCE_COLOR = 'append' as const
/** No material comes close and the user has not chosen what to do about it. */
export const UNMATCHED_SOURCE_COLOR = 'unmatched' as const

/** A mix of existing materials made for one colour. */
export interface SourceColorMix extends MixDraft {
  kind: 'mix'
  color: string
}

export type SourceColorMapping = number | typeof APPEND_SOURCE_COLOR | typeof UNMATCHED_SOURCE_COLOR | SourceColorMix
export type SourceColorMode = 'vertex' | 'material' | 'texture'

/**
 * How different a material may look and still be picked automatically, in CIEDE2000.
 * BambuStudio's default for its "filament match color difference threshold".
 */
export const SOURCE_COLOR_MATCH_THRESHOLD = 20

/** Within this much of the best match, a physical material is preferred to a mix (Studio's tolerance band). */
const PHYSICAL_PREFERENCE_BAND = 5

/** A project material as the import sees it. */
export interface SourceColorMaterial extends FilamentOption {
  /** What a mixed material is made of; absent for a physical one. */
  mix?: { componentIds: readonly number[]; ratios: readonly number[] } | null
}

export interface SourceColorImportChoice {
  quantized: QuantizedSourceColors
  mappings: SourceColorMapping[]
}

export interface PlannedSourceFilament {
  optionId: string
  color: string
  label: string
}

export type SourceColorImportPlan =
  | {
      ok: true
      filamentIds: number[]
      baseFilamentId: number
      /** New physical materials, in the order their ids were predicted. */
      appended: PlannedSourceFilament[]
      /** New mixes, added after the physical ones, in the order their ids were predicted. */
      mixes: MixedMaterialChoice[]
    }
  | { ok: false; error: string }

/** Whether a staged import retained source appearance that needs filament mapping. */
export function shouldMapSourceColors(sourceColorMode: SourceColorMode | undefined): sourceColorMode is SourceColorMode {
  return sourceColorMode != null
}

/** Gamma correction mirrors the OBJ colour dialog and must not alter decoded texture pixels. */
export function supportsSourceColorGamma(format: StagedImportFormat, sourceColorMode: SourceColorMode): boolean {
  return format === 'obj' && sourceColorMode !== 'texture'
}

/** A stale or hand-edited preference may only restore an actual boolean. */
export function sanitizeObjImportGammaPreference(value: unknown): boolean {
  return typeof value === 'boolean' ? value : false
}

/** Convert a normalized source palette colour into the project's CSS/persisted hex form. */
export function sourceColorHex(rgb: readonly number[]): string {
  return `#${rgb.map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')).join('')}`
}

const isMix = (mapping: SourceColorMapping | undefined): mapping is SourceColorMix => typeof mapping === 'object'

/** The material that looks most like a colour, with how far off it is; null without materials. */
function closestMaterial(color: string, materials: readonly SourceColorMaterial[]): { id: number; distance: number } | null {
  const ranked = materials
    .map((material) => ({ id: material.id, isMixed: Boolean(material.mix), distance: colorDistance(color, material.color) }))
    .filter((candidate) => Number.isFinite(candidate.distance))
    .sort((a, b) => a.distance - b.distance)
  const best = ranked[0]
  if (!best) return null
  // A physical material nearly as close is the simpler print than a mix.
  const physical = ranked.find((candidate) => !candidate.isMixed && candidate.distance <= best.distance + PHYSICAL_PREFERENCE_BAND)
  return physical ?? best
}

/** The material closest to each colour, however far off, falling back to the first material. */
export function closestSourceColorMaterials(
  quantized: QuantizedSourceColors,
  materials: readonly SourceColorMaterial[]
): number[] {
  const fallback = materials[0]?.id ?? 1
  return quantized.clusters.map((cluster) => closestMaterial(sourceColorHex(cluster.color), materials)?.id ?? fallback)
}

/**
 * Assign each colour to the material that looks most like it, as people see colour (CIEDE2000).
 * A colour nothing comes close to stays unmatched rather than taking a material that would print
 * visibly wrong.
 */
export function matchSourceColorsToFilaments(
  quantized: QuantizedSourceColors,
  materials: readonly SourceColorMaterial[]
): Array<number | typeof UNMATCHED_SOURCE_COLOR> {
  return quantized.clusters.map((cluster) => {
    const closest = closestMaterial(sourceColorHex(cluster.color), materials)
    return closest && closest.distance <= SOURCE_COLOR_MATCH_THRESHOLD ? closest.id : UNMATCHED_SOURCE_COLOR
  })
}

/**
 * For each colour, the mix of project materials that would print closer to it than any single
 * material does, or null. Colours are tried only where no material is close, since a mix costs a
 * material change on every layer.
 */
export function suggestSourceColorMixes(
  quantized: QuantizedSourceColors,
  materials: readonly SourceColorMaterial[],
  components: readonly MixedFilamentComponentOption[],
  table: MeasuredMixTable | null
): Array<SourceColorMix | null> {
  return quantized.clusters.map((cluster) => {
    const color = sourceColorHex(cluster.color)
    const closest = closestMaterial(color, materials)
    if (closest && closest.distance <= SOURCE_COLOR_MATCH_THRESHOLD) return null
    const mix = matchColor(color, components, table)
    if (!mix || colorDistance(color, mix.color) >= (closest?.distance ?? Number.POSITIVE_INFINITY)) return null
    return { kind: 'mix', componentIds: mix.componentIds, shares: mix.shares, color: mix.color }
  })
}

const mixKey = (componentIds: readonly number[], shares: readonly number[]) => `${componentIds.join(',')}:${shares.join(',')}`

/** The project's mix with exactly this recipe, so the same blend is not added twice. */
function existingMixId(mix: SourceColorMix, materials: readonly SourceColorMaterial[]): number | null {
  const key = mixKey(mix.componentIds, mix.shares)
  const same = materials.find((material) => material.mix
    && mixKey(material.mix.componentIds, material.mix.ratios.map((ratio) => Math.round(ratio * 100))) === key)
  return same?.id ?? null
}

/** How many more physical materials and mixes the project can take. */
export function sourceColorRoom(materials: readonly SourceColorMaterial[]): { physical: number; mixes: number } {
  const mixCount = materials.filter((material) => material.mix).length
  return {
    physical: Math.max(0, MAX_PHYSICAL_FILAMENTS - (materials.length - mixCount)),
    mixes: Math.max(0, MAX_MIXED_FILAMENTS - mixCount)
  }
}

/** How many new physical materials and distinct new mixes a set of mappings asks for. */
export function sourceColorDemand(
  mappings: readonly SourceColorMapping[],
  materials: readonly SourceColorMaterial[]
): { physical: number; mixes: number } {
  const newMixes = new Set(mappings.filter(isMix).filter((mix) => existingMixId(mix, materials) === null)
    .map((mix) => mixKey(mix.componentIds, mix.shares)))
  return { physical: mappings.filter((mapping) => mapping === APPEND_SOURCE_COLOR).length, mixes: newMixes.size }
}

export type UnmatchedResolution = 'closest' | 'append' | 'mix'

/**
 * Settle every unmatched colour in one go, largest area first (the palette's own order).
 *
 * `append` and `mix` stop at what the project can still hold; colours beyond that take the closest
 * material, as BambuStudio does when its slots run out. `mix` leaves a colour unmatched when no mix
 * would improve on a single material, so the user can still decide about it.
 */
export function resolveUnmatchedSourceColors(input: {
  resolution: UnmatchedResolution
  mappings: readonly SourceColorMapping[]
  closest: readonly number[]
  mixes: ReadonlyArray<SourceColorMix | null>
  materials: readonly SourceColorMaterial[]
}): SourceColorMapping[] {
  const { resolution, closest, mixes, materials } = input
  const room = sourceColorRoom(materials)
  const next = [...input.mappings]

  next.forEach((mapping, index) => {
    if (mapping !== UNMATCHED_SOURCE_COLOR) return
    const fallback = closest[index] ?? UNMATCHED_SOURCE_COLOR
    if (resolution === 'closest') {
      next[index] = fallback
      return
    }

    const candidate: SourceColorMapping | null = resolution === 'append' ? APPEND_SOURCE_COLOR : mixes[index] ?? null
    if (candidate === null) return
    next[index] = candidate
    const demand = sourceColorDemand(next, materials)
    if (demand.physical > room.physical || demand.mixes > room.mixes) next[index] = fallback
  })
  return next
}

/**
 * Resolve a dialog choice against the current project before committing geometry or paint.
 *
 * New ids mirror the material controller's allocation: physical materials first, one id each in
 * order, then the mixes, counting up from `firstNewId`. That is the controller's own next id
 * (`MaterialSlots.nextMaterialId`): it can lie past the highest id in the list, when a material of
 * the file was removed in this session, and a guess from the list alone would then paint with the
 * removed material's number. The caller must add them in that order after one combined history
 * snapshot. An existing mix keeps its id when a physical material is added before it, because paint
 * names materials by id, not by place in the list.
 */
export function planSourceColorImport(
  choice: SourceColorImportChoice,
  materials: readonly SourceColorMaterial[],
  materialOptionIds: Readonly<Record<number, string>> | null,
  components: readonly MixedFilamentComponentOption[] = [],
  firstNewId = nextMaterialId(materials.map((material) => ({ projectFilamentId: material.id })))
): SourceColorImportPlan {
  if (choice.mappings.includes(UNMATCHED_SOURCE_COLOR)) {
    return { ok: false, error: tr('editor.dialogs.source-colors.unmatched-left') }
  }
  const room = sourceColorRoom(materials)
  const demand = sourceColorDemand(choice.mappings, materials)
  if (demand.physical > room.physical || demand.mixes > room.mixes) {
    return { ok: false, error: tr('editor.dialogs.source-colors.filament-limit') }
  }

  const physical = materials.filter((material) => !material.mix)
  const templates = closestSourceColorMaterials(choice.quantized, physical)
  let nextFilamentId = firstNewId - 1
  const filamentIds = new Array<number>(choice.mappings.length).fill(0)
  const appended: PlannedSourceFilament[] = []

  for (const [index, mapping] of choice.mappings.entries()) {
    if (typeof mapping === 'number') filamentIds[index] = mapping
    if (mapping !== APPEND_SOURCE_COLOR) continue

    const template = physical.find((option) => option.id === templates[index])
    const optionId = template ? materialOptionIds?.[template.id] : undefined
    const cluster = choice.quantized.clusters[index]
    if (!template || !optionId || !cluster) {
      return { ok: false, error: tr('editor.dialogs.source-colors.preset-needed') }
    }
    nextFilamentId += 1
    appended.push({ optionId, color: sourceColorHex(cluster.color), label: template.label ?? 'PLA' })
    filamentIds[index] = nextFilamentId
  }

  // Mixes come after every new physical material, which is also where the controller puts them.
  const mixes: MixedMaterialChoice[] = []
  const newMixIds = new Map<string, number>()
  for (const [index, mapping] of choice.mappings.entries()) {
    if (!isMix(mapping)) continue
    const key = mixKey(mapping.componentIds, mapping.shares)
    const knownId = existingMixId(mapping, materials) ?? newMixIds.get(key)
    if (knownId !== undefined) {
      filamentIds[index] = knownId
      continue
    }
    const type = mixMaterialType(components.filter((component) => mapping.componentIds.includes(component.id)))
    if (!type) return { ok: false, error: tr('editor.dialogs.source-colors.preset-needed') }
    nextFilamentId += 1
    newMixIds.set(key, nextFilamentId)
    mixes.push({ projectFilamentId: null, color: mapping.color, type, mixedFilament: mixConfigFromDraft(mapping) })
    filamentIds[index] = nextFilamentId
  }

  const baseFilamentId = filamentIds[0] ?? materials[0]?.id
  if (baseFilamentId == null) {
    return { ok: false, error: tr('editor.dialogs.source-colors.no-material') }
  }
  return { ok: true, filamentIds, baseFilamentId, appended, mixes }
}

/**
 * Split paint authored on an import's merged mesh into its parts.
 *
 * A model of several solids is staged as one merged mesh, its printed parts one after another, and
 * the editor keeps paint per part. Helper volumes (blockers, modifiers) are not in the merged mesh.
 *
 * @returns Paint by part index, each keyed by the triangle's index within that part.
 */
export function splitSourceColorPaintByPart(
  paint: Readonly<Record<number, string>>,
  parts: StagedImport['parts']
): Record<number, Record<number, string>> {
  // Where each printed part's triangles start in the merged mesh.
  const ranges: Array<{ partIndex: number; start: number; end: number }> = []
  let start = 0
  parts.forEach((part, partIndex) => {
    if (isNonRenderableThreeMfPartSubtype(part.subtype ?? null)) return
    ranges.push({ partIndex, start, end: start + part.triangleCount })
    start += part.triangleCount
  })

  // Integer keys of an object come back in ascending order, so one pass over both lists is enough.
  const byPart: Record<number, Record<number, string>> = {}
  let at = 0
  for (const [key, code] of Object.entries(paint)) {
    const triangle = Number(key)
    while (at < ranges.length && triangle >= ranges[at]!.end) at += 1
    const range = ranges[at]
    if (!range) break
    const partPaint = byPart[range.partIndex] ?? (byPart[range.partIndex] = {})
    partPaint[triangle - range.start] = code
  }
  return byPart
}

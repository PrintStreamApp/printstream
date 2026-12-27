/**
 * The slice dialogs' side of printing one project with several nozzle sizes.
 *
 * The user picks a material once; this works out which size it prints with and which of its presets
 * belongs to that size ("Bambu PLA Basic @BBL H3C 0.2 nozzle"). `useMaterialSlots` holds the picks,
 * and `@printstream/shared/three-mf` (`nozzle-sizes.ts`) records them in the project.
 */
import { compareBambuVersions, mixedNozzleMinEngineVersion, type SlicingPresetSummary } from '@printstream/shared'
import { isFilamentProfileCompatible, isMachineProfileCompatible, isProjectSlicingPreset, type SliceMaterialOption } from './slicingPresetMatching'
import { slicingPresetAlias } from './slicingPresetSelection'

/** The machine being sliced for, when it can mix sizes. */
export interface MixedNozzleTarget {
  model: string
  /** The size of the selected printer preset, which materials use unless told otherwise. */
  mainSize: string
  sizes: string[]
  machineProfiles: SlicingPresetSummary[]
}

/** What the material list needs to offer a size per material. */
export interface MaterialNozzleSizes {
  sizes: string[]
  /** Size by project filament id, or null while the print uses one size. */
  byId: Record<number, string> | null
  /** Whether the print really uses several sizes, rather than only offering the choice. */
  isMixed: boolean
  setMixed: (mixed: boolean) => void
  /** Pick a material's size. With one nozzle per extruder, every material on that nozzle follows. */
  setSize: (projectFilamentId: number, size: string) => void
  /** Whether a material's size is one more than the printer has nozzles for. */
  exceedsNozzles: (projectFilamentId: number) => boolean
  /** Whether a material has a preset for a size. One that resolved no preset at all is not judged. */
  hasPreset: (option: SliceMaterialOption | null, size: string) => boolean
  /** Whether the selected printer has a hotend of a size. True while it is not known what it has. */
  isInstalled: (size: string) => boolean
  /** The material with the preset for the size it prints with. */
  sizedOption: <T extends SliceMaterialOption | null | undefined>(projectFilamentId: number, option: T) => T
}

/** Return the target when the printer and engine can both mix sizes, else null. */
export function resolveMixedNozzleTarget(
  input: MixedNozzleTarget & { engineVersion: string | null | undefined }
): MixedNozzleTarget | null {
  const { engineVersion, ...target } = input
  const minEngine = mixedNozzleMinEngineVersion(target.model)
  if (!minEngine || !engineVersion || compareBambuVersions(engineVersion, minEngine) < 0) return null
  return target.sizes.length > 1 ? target : null
}

/** Whether a printer has a hotend of a size; true when its hotends are not known. */
export function isNozzleSizeInstalled(size: string, installedSizes: readonly string[] | null): boolean {
  return installedSizes === null || installedSizes.some((installed) => Number(installed) === Number(size))
}

/** Find the same filament's preset for another nozzle size, or null when the vendor has none. */
export function filamentProfileForNozzle(
  profile: SlicingPresetSummary,
  size: string,
  filamentProfiles: readonly SlicingPresetSummary[],
  target: MixedNozzleTarget
): SlicingPresetSummary | null {
  const diameters = [Number(size)]
  const machine = target.machineProfiles.find((candidate) =>
    !isProjectSlicingPreset(candidate) && isMachineProfileCompatible(candidate, target.model, diameters))
  if (!machine) return null

  const alias = slicingPresetAlias(profile)
  const fits = filamentProfiles.filter((candidate) =>
    !isProjectSlicingPreset(candidate)
    && slicingPresetAlias(candidate) === alias
    && isFilamentProfileCompatible(candidate, machine, null, target.model, diameters))
  return fits.find((candidate) => candidate.id === profile.id)
    ?? fits.find((candidate) => candidate.source === 'builtin')
    ?? fits[0]
    ?? null
}

/**
 * Materials whose size has no nozzle left to print it, when each extruder holds a single one. The
 * engine would print them with another size without saying so.
 */
export function materialsBeyondNozzles(
  ids: readonly number[],
  sizes: Record<number, string> | null,
  nozzleCount: number
): ReadonlySet<number> {
  if (!sizes) return new Set()
  const fitted = new Set([...new Set(ids.map((id) => sizes[id]))].slice(0, nozzleCount))
  return new Set(ids.filter((id) => !fitted.has(sizes[id])))
}

/**
 * Each material's size, or null when no size was ever picked (an empty pick means "turned off").
 *
 * @param toolheadIds The extruder each material prints on, where that is settled. Pass these only when every extruder has one nozzle: materials sharing a nozzle
 *   then share the size picked first for it.
 */
export function effectiveNozzleSizes(
  ids: readonly number[],
  picks: Record<number, string>,
  mainSize: string,
  toolheadIds: Record<number, string | undefined> | null
): Record<number, string> | null {
  if (!ids.some((id) => picks[id])) return null
  const sizeByToolhead = new Map<string, string>()
  return Object.fromEntries(ids.map((id) => {
    const own = picks[id] || mainSize
    const toolhead = toolheadIds?.[id]
    if (!toolhead) return [id, own]
    if (!sizeByToolhead.has(toolhead)) sizeByToolhead.set(toolhead, own)
    return [id, sizeByToolhead.get(toolhead)!]
  }))
}

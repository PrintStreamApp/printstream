/**
 * The filaments a model really prints with, for the rules about what may share a plate
 * (`materialsMayShare` in `lib/arrangeAllPlates.ts`).
 *
 * Follows `ModelInstance::get_arrange_polygon` and `ModelVolume::get_extruders` in BambuStudio
 * 2.9.2.65: the filaments of the printed parts, the colours painted on them, the filaments chosen
 * for walls and infill, and, where supports are on, the support filaments. A modifier's filament
 * does not count, and neither does the object's own when every part has another.
 *
 * One difference: a part painted all over still counts its own filament, which Studio leaves out.
 * The editor has paint as codes per triangle and does not know a file's triangle count here.
 *
 * Pure reads over already-loaded values; a setting that is not loaded yet counts as not set.
 */
import {
  firstProfileString,
  isClassifiedFilamentType,
  isNonRenderableThreeMfPartSubtype,
  isSupportDisplayFilamentType,
  type ProcessConfig
} from '@printstream/shared'
import type { PlateItemMaterial } from './arrangeAllPlates'
import { addedPartHostId, effectiveAddedParts, partSlotKey, type EditorInstance, type EditorState } from './editorModel'
import { liveColorPaintMaterialIds, liveSourceColorPaintMaterialIds, sceneObjectMaterialIds } from './materialReplacement'

type Settings = Readonly<Record<string, string | string[]>>

export interface ArrangeMaterialSources {
  state: EditorState
  /**
   * The project's materials in slot order (`EditorMaterials.options`). `label` is the live type once
   * a material is chosen, but a product name ("Bambu ABS") before that, which no sharing rule knows.
   */
  projectMaterials: ReadonlyArray<{ id: number; label: string | null }>
  /** The opened file's own filaments, whose type stands in for a product name. */
  sourceFilaments: ReadonlyArray<{ id: number; filamentType: string | null }>
  /** What the file's own colour paint prints with, per mesh. Undefined until the file has been read. */
  sourcePaintByMesh: ReadonlyMap<string, ReadonlySet<number>> | undefined
  /** The session's process settings: per object, for the whole project, and the process under them. */
  processSettings: {
    value: Readonly<Record<string, Settings>>
    globalOverrides: Settings
    readProjectConfig?: () => ProcessConfig | undefined
  } | null | undefined
}

/** The settings BambuStudio reads for every printed part. 0 means the part's own filament. */
const FEATURE_FILAMENT_KEYS = ['wall_filament', 'sparse_infill_filament', 'solid_infill_filament']
/** Read per object, and only where supports are on. 0 means whatever is being printed. */
const SUPPORT_FILAMENT_KEYS = ['support_filament', 'support_interface_filament']

/** The most specific value of a setting, or undefined when no layer has it. */
export function settingIn(layers: ReadonlyArray<Settings | ProcessConfig | undefined>, key: string): string | undefined {
  for (const layer of layers) {
    const value = firstProfileString(layer?.[key])
    if (value != null) return value
  }
  return undefined
}

/** The filament id a setting names by its position in the material list, or null for "the part's own". */
function namedFilament(
  overrides: ReadonlyArray<Settings | undefined>,
  key: string,
  sources: SupportFilamentSources
): number | null {
  const chosen = settingIn(overrides, key)
  if (chosen !== undefined) return sources.projectMaterials[Number(chosen) - 1]?.id ?? null
  // The process itself still names materials by the opened file's numbers.
  const stored = Number(settingIn([sources.processSettings?.readProjectConfig?.()], key))
  if (!(stored > 0)) return null
  return sources.state.baseFilamentIds?.[stored] ?? stored
}

/** The settings of every printed part, most specific layer only. A body without parts has none. */
function printedPartSettings(instance: EditorInstance, state: EditorState): Array<Settings | undefined> {
  const hostId = addedPartHostId(instance)
  const ownParts = instance.parts
    .filter((part) => !isNonRenderableThreeMfPartSubtype(part.subtype ?? null))
    .map((part) => (hostId == null ? undefined : state.partProcessOverrides?.[partSlotKey(hostId, part.partIndex)]))
  const addedParts = effectiveAddedParts(state, instance)
    .filter((part) => !isNonRenderableThreeMfPartSubtype(part.subtype ?? null))
    .map((part) => part.settings)
  const settings = [...ownParts, ...addedParts]
  return settings.length > 0 ? settings : [undefined]
}

/** What {@link supportFilamentIds} reads: a part of {@link ArrangeMaterialSources}. */
export type SupportFilamentSources = {
  state: Pick<EditorState, 'baseFilamentIds'>
  projectMaterials: ReadonlyArray<{ id: number }>
  processSettings: ArrangeMaterialSources['processSettings']
}

/**
 * The filaments chosen for a model's supports, and none while its supports are off. Supports that
 * print with whatever is loaded have no filament of their own, so they add nothing.
 */
export function supportFilamentIds(instance: EditorInstance, sources: SupportFilamentSources): number[] {
  const { processSettings } = sources
  const objectLayers = [processSettings?.value[String(addedPartHostId(instance))], processSettings?.globalOverrides]
  const hasSupports = settingIn([...objectLayers, processSettings?.readProjectConfig?.()], 'enable_support') === '1'
  if (!hasSupports) return []
  return SUPPORT_FILAMENT_KEYS.flatMap((key) => namedFilament(objectLayers, key, sources) ?? [])
}

/** The ids of every filament this model prints with. */
function printedFilamentIds(instance: EditorInstance, sources: ArrangeMaterialSources): Set<number> {
  const { state, projectMaterials, sourcePaintByMesh, processSettings } = sources
  // The scene readers take a whole project, so they get one with this model alone.
  const alone: EditorState = { ...state, plates: [{ ...state.plates[0]!, instances: [instance] }] }
  const ids = sceneObjectMaterialIds(alone, projectMaterials.map((material) => material.id))
  for (const id of liveColorPaintMaterialIds(alone)) ids.add(id)
  for (const id of sourcePaintByMesh ? liveSourceColorPaintMaterialIds(alone, sourcePaintByMesh) : []) {
    ids.add(state.baseFilamentIds?.[id] ?? id)
  }

  const objectLayers = [processSettings?.value[String(addedPartHostId(instance))], processSettings?.globalOverrides]
  const add = (id: number | null): void => { if (id != null) ids.add(id) }
  for (const partSettings of printedPartSettings(instance, state)) {
    for (const key of FEATURE_FILAMENT_KEYS) add(namedFilament([partSettings, ...objectLayers], key, sources))
  }
  for (const id of supportFilamentIds(instance, sources)) add(id)
  return ids
}

/** The filaments a model prints with and the type of each. One whose type nobody knows is left out. */
export function arrangeItemMaterials(instance: EditorInstance, sources: ArrangeMaterialSources): PlateItemMaterial[] {
  return [...printedFilamentIds(instance, sources)].flatMap((id) => {
    const label = sources.projectMaterials.find((material) => material.id === id)?.label
    const sourceType = sources.sourceFilaments.find((filament) => filament.id === id)?.filamentType
    // "PLA-S" is a live type too: the file's own type is the one from before the material changed.
    const isLiveType = label && (isClassifiedFilamentType(label) || isSupportDisplayFilamentType(label))
    const type = isLiveType ? label : sourceType ?? label
    return type ? [{ id, type }] : []
  })
}

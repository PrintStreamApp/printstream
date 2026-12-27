/**
 * Says when a mixed material with something wrong with it stops a slice from the 3D editor.
 *
 * The host's slice settings already refuse a mix the slicer rejects wherever it is. A mix of two
 * material types is different: BambuStudio stops it only for a plate that prints with it, and what a
 * plate prints with is known here alone, from the live scene and its paint. The opened file's record
 * cannot answer: it is out of date after the first edit, and it leaves painted areas out.
 */
import { useMemo } from 'react'
import { findSliceBlockingMix, type IsMixInUse } from '../../components/library/mixedMaterialOptions'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { useTr } from '../../localization/i18n'
import type { EditorPlate, EditorState } from './lib/editorModel'
import { editorMaterialUsage, liveSourceColorPaintMaterialIds } from './lib/materialReplacement'

interface EditorMixStopOptions {
  state: EditorState | null
  /** The plate "Slice this plate" means. */
  plate: EditorPlate | null
  sliceConfig: SliceSettingsController | undefined
  /** What the source file's own paint prints with, per mesh; undefined until the archive is read. */
  sourcePaintByMesh: ReadonlyMap<string, ReadonlySet<number>> | undefined
  /** Changes with every paint stroke. Paint is edited in place, so `state` alone cannot say so. */
  paintRevision: number
  bakedSupportIds: readonly number[] | undefined
  bakedFeatureIds: readonly number[] | undefined
}

export interface EditorMixStop {
  /** Why the current plate cannot be sliced, or null. */
  plateReason: string | null
  /** Why the plates cannot all be sliced, or null. Set whenever `plateReason` is. */
  allPlatesReason: string | null
  /** Whether any plate prints with a mix, for the materials list. */
  mixInUse: IsMixInUse
}

/** The mixes among `mixIds` that these plates print with, as a sorted key that compares by content. */
function usedMixKey(
  options: EditorMixStopOptions,
  plates: readonly EditorPlate[],
  mixIds: readonly number[]
): string {
  const { state, sliceConfig, sourcePaintByMesh, bakedSupportIds, bakedFeatureIds } = options
  if (!state || !sliceConfig || mixIds.length === 0) return ''
  const scene = { ...state, plates: [...plates] }
  const { objectIds, supportIds } = editorMaterialUsage({
    state: scene,
    sessionIds: sliceConfig.projectFilaments.map((filament) => filament.projectFilamentId),
    bakedSupportIds,
    bakedFeatureIds,
    processOverrides: sliceConfig.perObjectSettings
  })
  const used = new Set([...objectIds, ...supportIds])
  // Paint of the file itself is not in the scene state; it names materials by the file's numbers.
  const painted = sourcePaintByMesh ? liveSourceColorPaintMaterialIds(scene, sourcePaintByMesh) : []
  for (const id of painted) used.add(state.baseFilamentIds?.[id] ?? id)
  return mixIds.filter((id) => used.has(id)).join(',')
}

export function useEditorMixStop(options: EditorMixStopOptions): EditorMixStop {
  const { state, plate, sliceConfig, sourcePaintByMesh, paintRevision, bakedSupportIds, bakedFeatureIds } = options
  const { tr } = useTr()

  // A project without mixes, which is nearly every one, does no work here.
  const { plateKey, sceneKey } = useMemo(() => {
    const mixIds = (sliceConfig?.projectFilaments ?? [])
      .filter((filament) => filament.mixedFilament)
      .map((filament) => filament.projectFilamentId)
    return {
      plateKey: plate ? usedMixKey(options, [plate], mixIds) : '',
      sceneKey: usedMixKey(options, state?.plates ?? [], mixIds)
    }
    // `options` is a fresh object every render; its fields are what this reads, and `paintRevision`
    // stands for paint, which changes the scene in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, plate, sliceConfig, sourcePaintByMesh, paintRevision, bakedSupportIds, bakedFeatureIds])

  // Kept while the answer is the same, so a scene drag does not re-render the settings panel.
  const mixInUse = useMemo<IsMixInUse>(() => inKey(sceneKey), [sceneKey])
  const { plateReason, allPlatesReason } = useMemo(() => {
    const reason = (isInUse: IsMixInUse) => {
      if (!sliceConfig) return null
      const broken = findSliceBlockingMix({
        projectFilaments: sliceConfig.projectFilaments,
        materialOptions: sliceConfig.materialOptions,
        materialOptionIds: sliceConfig.filamentMaterialOptionIds,
        materialTypeFilters: sliceConfig.filamentMaterialTypeFilters,
        colors: sliceConfig.filamentColors,
        nozzleSizes: sliceConfig.materialNozzleSizes?.byId ?? null,
        fileTypes: sliceConfig.fileMaterialTypes
      }, isInUse)
      return broken ? tr('slicing.disabled.broken-mix', broken) : null
    }
    return { plateReason: reason(inKey(plateKey)), allPlatesReason: reason(mixInUse) }
  }, [mixInUse, plateKey, sliceConfig, tr])

  return { plateReason, allPlatesReason, mixInUse }
}

/** Membership in a key made by {@link usedMixKey}. */
function inKey(key: string): IsMixInUse {
  const ids = new Set(key.split(',').filter(Boolean).map(Number))
  return (id) => ids.has(id)
}

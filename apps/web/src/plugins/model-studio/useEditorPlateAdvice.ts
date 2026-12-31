/**
 * Turns the advice about the active plate into rows for the viewport's warnings panel.
 *
 * Owns finding out what is in effect: a setting may come from the plate, from this session, or from
 * the process preset, in that order. The preset is only resolved when the plate uses several
 * materials or a hot one, or when the project holds materials that clash and one may be a support
 * material. Those are the only times one of its settings can change the answer.
 */
import { useMemo } from 'react'
import { clashingTemperatureTypes, expandMixedFilamentIds, isHighTemperatureFilamentType, type ProcessConfigValue, type ProjectFlushContext, type SceneEditFlushVolumes } from '@printstream/shared'
import { formatList, useTr } from '../../localization/i18n'
import type { ProcessConfigResolver } from '../../components/ProcessSettingsDialog'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import type { EditorViewportIssue } from './EditorPlacementWarnings'
import type { EditorPlate, EditorState } from './lib/editorModel'
import { supportFilamentIds } from './lib/arrangeItemMaterials'
import { editorMaterialUsage } from './lib/materialReplacement'
import { materialNozzleFlow } from '../../lib/slicingPresetMatching'
import { isUnsuitedToNozzle } from './lib/nozzleMaterialFit'
import { findPlateAdvice, hasUnpurgedChange, risksClumping, type PlateAdvice } from './lib/plateAdvice'
import { useResolvedProcessConfig } from './lib/useResolvedProcessConfig'

interface PlateAdviceOptions {
  state: EditorState | null
  plate: EditorPlate | null | undefined
  sliceConfig: SliceSettingsController | undefined
  /** Must be stable; see `useResolvedProcessConfig`. */
  resolveProcessConfig: ProcessConfigResolver | undefined
  /** Purge volumes: what the project has, and what was edited since. */
  flushVolumes: { context: ProjectFlushContext; value: SceneEditFlushVolumes | null } | null
  /** Materials the saved project prints its walls or infill with. */
  bakedFeatureIds: readonly number[] | undefined
  /** Changes whenever painting does. Paint is edited in place, so `state` alone cannot say so. */
  usedFilamentIds: ReadonlySet<number>
}

/** The first value of a process setting, which may be stored as a list. */
function firstValue(value: ProcessConfigValue | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value
  return first == null ? null : String(first)
}

/** What the advice needs to know about one material on the plate. */
interface PlateMaterial {
  type: string
  /** Its preset's name without the printer. */
  name: string
  isUnsuited: boolean
}

const NO_MATERIALS = { materialIds: [] as number[], usesMix: false }

function uniqueList(names: readonly string[]): string {
  return [...new Set(names)].join(', ')
}

/** A project material's type: its chosen preset's, or the name the project gives it until then. */
function materialType(sliceConfig: SliceSettingsController, id: number): string {
  return sliceConfig.materialOptions.find((option) => option.id === sliceConfig.filamentMaterialOptionIds[id])?.materialType
    ?? sliceConfig.projectFilaments.find((filament) => filament.projectFilamentId === id)?.label
    ?? ''
}

/** The project's materials as `expandMixedFilamentIds` reads them. */
function materialSlots(sliceConfig: SliceSettingsController) {
  return sliceConfig.projectFilaments.map((filament) => ({ id: filament.projectFilamentId, mixedFilament: filament.mixedFilament }))
}

export function useEditorPlateAdvice(options: PlateAdviceOptions): EditorViewportIssue[] {
  const { state, plate, sliceConfig, resolveProcessConfig, flushVolumes, bakedFeatureIds, usedFilamentIds } = options
  const { tr } = useTr()
  const perObject = sliceConfig?.perObjectSettings ?? null

  /** The physical materials this plate prints with; a mix counts as what it is made of. */
  const { materialIds, usesMix } = useMemo(() => {
    if (!state || !plate || !sliceConfig) return NO_MATERIALS
    const { objectIds } = editorMaterialUsage({
      state: { ...state, plates: [plate] },
      sessionIds: sliceConfig.projectFilaments.map((filament) => filament.projectFilamentId),
      bakedFeatureIds,
      processOverrides: sliceConfig.perObjectSettings
    })
    const slots = materialSlots(sliceConfig)
    return {
      materialIds: [...expandMixedFilamentIds(slots, objectIds)],
      usesMix: slots.some((slot) => slot.mixedFilament && objectIds.has(slot.id))
    }
    // `usedFilamentIds` is an invalidation key for painting, not a value read here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, plate, sliceConfig, bakedFeatureIds, usedFilamentIds])

  const materials = useMemo(() => !sliceConfig ? [] : materialIds.map((id): PlateMaterial => {
    const selected = sliceConfig.materialOptions.find((option) => option.id === sliceConfig.filamentMaterialOptionIds[id])
    const size = sliceConfig.materialNozzleSizes?.byId?.[id] || sliceConfig.nozzleDiameter
    const name = selected?.presetLabel ?? selected?.label ?? ''
    const flow = materialNozzleFlow(sliceConfig.toolheads, sliceConfig.filamentToolheadIds[id], size, undefined)
    return {
      type: materialType(sliceConfig, id),
      name,
      isUnsuited: isUnsuitedToNozzle(name, size, flow)
    }
  }), [materialIds, sliceConfig])
  const mayRiskClumping = materials.some((material) => risksClumping(sliceConfig?.selectedPrinterModel ?? '', material.type))
  // A plate with one material can still clash with its supports, which the preset may name.
  const mayClashWithSupports = useMemo(() => sliceConfig != null && clashingTemperatureTypes(
    sliceConfig.projectFilaments.map((filament) => materialType(sliceConfig, filament.projectFilamentId))
  ).length > 0, [sliceConfig])

  const { config } = useResolvedProcessConfig({
    enabled: perObject != null && (materialIds.length > 1 || mayRiskClumping || mayClashWithSupports),
    slicerTargetId: perObject?.slicerTargetId ?? '',
    processProfileId: perObject?.processProfileId ?? '',
    sourceFileId: perObject?.sourceFileId ?? null,
    ...(resolveProcessConfig ? { resolveConfig: resolveProcessConfig } : {})
  })

  const supportTypes = useMemo(() => {
    if (!state || !plate || !sliceConfig || !perObject || !mayClashWithSupports) return []
    const slots = materialSlots(sliceConfig)
    const sources = {
      state,
      projectMaterials: slots,
      processSettings: {
        value: perObject.value,
        globalOverrides: perObject.globalOverrides,
        readProjectConfig: () => config ?? undefined
      }
    }
    const ids = new Set(plate.instances.flatMap((instance) => supportFilamentIds(instance, sources)))
    return [...expandMixedFilamentIds(slots, ids)].map((id) => materialType(sliceConfig, id))
  }, [state, plate, sliceConfig, perObject, config, mayClashWithSupports])

  const advice = useMemo(() => {
    if (!plate || !sliceConfig) return ''
    const inEffect = (key: string) => firstValue(perObject?.globalOverrides[key]) ?? firstValue(config?.[key])
    const isOff = (key: string) => ['0', 'false'].includes(inEffect(key) ?? '')
    const positions = materialIds.map((id) => sliceConfig.projectFilaments.findIndex((filament) => filament.projectFilamentId === id))
    return findPlateAdvice({
      printable: plate.instances.map((instance) => instance.printable),
      materialTypes: new Set(materials.map((material) => material.type)),
      supportTypes: new Set(supportTypes),
      materialCount: materialIds.length,
      printerModel: sliceConfig.selectedPrinterModel,
      // Unknown until the preset is read, and then nothing is said.
      isTowerOff: isOff('enable_prime_tower'),
      printsByObject: (plate.printSequence ?? inEffect('print_sequence')) === 'by object',
      hasUnpurgedChange: flushVolumes !== null && hasUnpurgedChange(
        flushVolumes.value?.matrix ?? flushVolumes.context.storedBlocks,
        flushVolumes.value?.multiplier ?? flushVolumes.context.multiplier,
        positions
      ),
      hasUnsuitedNozzle: materials.some((material) => material.isUnsuited),
      isClumpingDetectionOff: isOff('enable_wrapping_detection'),
      usesMix,
      nozzleCount: sliceConfig.toolheads.length
    }).join(',')
  }, [config, flushVolumes, materialIds, materials, perObject, plate, sliceConfig, supportTypes, usesMix])
  const unsuitedNames = uniqueList(materials.filter((material) => material.isUnsuited).map((material) => material.name))
  const clashingTypes = formatList(clashingTemperatureTypes([...materials.map((material) => material.type), ...supportTypes]))
  const hotTypes = uniqueList(materials.map((material) => material.type).filter(isHighTemperatureFilamentType))

  return useMemo(() => {
    const texts: Record<PlateAdvice, string> = {
      'nothing-prints': tr('editor.plate-advice.nothing-prints'),
      'mixed-temperatures': tr('editor.plate-advice.mixed-temperatures', { materials: clashingTypes }),
      'pla-with-petg': tr('editor.plate-advice.pla-with-petg'),
      'pva-with-petg': tr('editor.plate-advice.pva-with-petg'),
      'brittle-material': tr('editor.plate-advice.brittle-material'),
      'no-tower': tr('editor.plate-advice.no-tower'),
      'unpurged-change': tr('editor.plate-advice.unpurged-change'),
      'unsuited-nozzle': tr('editor.plate-advice.unsuited-nozzle', { materials: unsuitedNames }),
      'clumping-risk': tr('editor.plate-advice.clumping-risk', { materials: hotTypes }),
      'mix-on-one-nozzle': tr('editor.plate-advice.mix-on-one-nozzle')
    }
    return (advice ? advice.split(',') as PlateAdvice[] : []).map((kind) => ({
      key: `plate-advice:${kind}`, name: '', issues: [texts[kind]], isPlateAdvice: true
    }))
  }, [advice, clashingTypes, hotTypes, unsuitedNames, tr])
}

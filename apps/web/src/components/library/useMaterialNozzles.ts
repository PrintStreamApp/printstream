/**
 * The nozzle size and flow type each material of the slice dialog will print with, for what has to
 * match them, such as a saved calibration.
 *
 * Size is the material's own when the print mixes sizes. Flow is known when every nozzle the
 * material could use has the same type (`materialNozzleFlow`). Where they differ, the material's
 * preset decides which of them it can print with, by the rule that groups materials onto nozzles;
 * the presets are only fetched in that case.
 */
import { useCallback, useMemo } from 'react'
import { filamentNozzleProfileFromPreset, nozzleFlowPrintsFilament, type PrinterNozzleFlow, type PrinterStatus, type ProcessConfig } from '@printstream/shared'
import { materialNozzleFlow, type buildSliceDialogToolheads } from '../../lib/slicingPresetMatching'
import type { FilamentConfigResolver } from './FilamentSettingsDialog'
import { useGroupingFilamentConfigs } from './useGroupingFilamentConfigs'

/** What a slice's material mapping says about one material. */
interface MappedMaterial {
  projectFilamentId: number
  profileId?: string | null
  toolheadId?: string | null
}

export interface MaterialNozzle {
  nozzleDiameter: string
  /** Null when it is not certain which type prints the material. */
  nozzleFlow: PrinterNozzleFlow | null
}

const NO_OVERRIDES: Record<string, string | string[]> = {}

export function useMaterialNozzles(input: {
  materials: readonly MappedMaterial[]
  toolheads: ReturnType<typeof buildSliceDialogToolheads>
  /** The size the print is sliced for, used by every material without one of its own. */
  nozzleDiameter: string
  /** Sizes by material id when the print mixes them. */
  nozzleSizesById: Readonly<Record<number, string>> | null
  /** The live printer; null when slicing for a model. */
  status: PrinterStatus | null | undefined
  resolveConfig: FilamentConfigResolver
  slicerTargetId: string
  sourceFileId: string
}): (projectFilamentId: number) => MaterialNozzle {
  const { materials, toolheads, nozzleDiameter, nozzleSizesById, status, resolveConfig, slicerTargetId, sourceFileId } = input

  const resolve = useCallback((projectFilamentId: number, config?: ProcessConfig | null): MaterialNozzle => {
    const size = nozzleSizesById?.[projectFilamentId] || nozzleDiameter
    const toolheadId = materials.find((material) => material.projectFilamentId === projectFilamentId)?.toolheadId
    const profile = config ? filamentNozzleProfileFromPreset(config) : null
    return {
      nozzleDiameter: size,
      nozzleFlow: materialNozzleFlow(toolheads, toolheadId, size, status, profile ? (flow) => nozzleFlowPrintsFilament(flow, profile) : undefined)
    }
  }, [materials, nozzleDiameter, nozzleSizesById, status, toolheads])

  const undecided = useMemo(() => materials
    .filter((material) => resolve(material.projectFilamentId).nozzleFlow === null)
    .map((material) => ({
      id: material.projectFilamentId,
      projectFilamentId: material.projectFilamentId,
      profileId: material.profileId ?? null,
      overrides: NO_OVERRIDES
    })), [materials, resolve])
  const { configs } = useGroupingFilamentConfigs({
    enabled: undecided.length > 0,
    filaments: undecided,
    resolveConfig,
    slicerTargetId,
    sourceFileId
  })

  return useCallback((projectFilamentId) => resolve(projectFilamentId, configs[projectFilamentId]), [configs, resolve])
}

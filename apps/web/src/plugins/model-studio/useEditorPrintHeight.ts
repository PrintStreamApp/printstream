/**
 * How high the selected printer prints with every nozzle, for Scale to print volume. A printer with
 * two nozzles states a height for each, and a model may need either, so the lower one counts, as in
 * BambuStudio (`Selection::scale_to_fit_print_volume`). Null when the printer states none.
 *
 * The printer is the selected preset once resolved, otherwise the one stored in the project, as for
 * Auto-orient. Nothing is requested here that the flushing dialog has not asked for already.
 */
import { useMemo } from 'react'
import type { ProfileRecord } from '@printstream/shared'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { parseProjectSettings } from './lib/autoOrientSettings'
import type { EditorSaveTarget } from './lib/editorSaveTarget'
import { useSelectedMachine } from './useSelectedMachineFlushContext'

interface PrintHeightInput {
  sliceConfig: SliceSettingsController | undefined
  projectSettingsJson: string | null | undefined
  saveTarget: EditorSaveTarget
}

/** The lowest height stated for a nozzle, ignoring entries that are not a height. */
export function lowestNozzleHeight(machine: ProfileRecord | null | undefined): number | null {
  const heights = [machine?.extruder_printable_height ?? []].flat().map(Number).filter((height) => height > 0)
  return heights.length > 0 ? Math.min(...heights) : null
}

export function useEditorPrintHeight({ sliceConfig, projectSettingsJson, saveTarget }: PrintHeightInput): number | null {
  const selectedMachine = useSelectedMachine({
    saveTarget,
    machineProfileId: sliceConfig?.selectedMachineProfile?.id,
    slicerTargetId: sliceConfig?.selectedSlicerTargetId
  })
  return useMemo(
    () => lowestNozzleHeight(selectedMachine?.config ?? parseProjectSettings(projectSettingsJson)),
    [projectSettingsJson, selectedMachine]
  )
}

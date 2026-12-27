/**
 * The flushing dialog's context for the SELECTED printer: resolves that preset through the save
 * target (the resolvers the bake uses) and previews the retarget with
 * `flushContextForSelectedMachine`. While the machine is unresolved, or the host cannot resolve it,
 * the project is read as stored.
 *
 * {@link useSelectedMachine} is the resolved preset on its own, for other readers of the selected
 * printer (Auto-orient reads its auxiliary fan); they share one cached request.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ProfileRecord, ProjectFlushContext } from '@printstream/shared'
import type { EditorSaveTarget } from './lib/editorSaveTarget'
import { flushContextForSelectedMachine } from './lib/flushContextForMachine'

/** Which printer preset to resolve, and through which save target. */
export interface SelectedMachineInput {
  saveTarget: EditorSaveTarget
  /** The printer preset selected in the slice settings; empty while none is. */
  machineProfileId: string | null | undefined
  slicerTargetId: string | null | undefined
}

/** The selected printer preset, resolved; null while it is loading or the host cannot resolve it. */
export function useSelectedMachine(input: SelectedMachineInput): { config: ProfileRecord; name: string } | null {
  const { saveTarget, machineProfileId } = input
  const slicerTargetId = input.slicerTargetId || null
  const machineQuery = useQuery({
    queryKey: ['editor-flush-machine', machineProfileId, slicerTargetId],
    enabled: Boolean(machineProfileId) && typeof saveTarget.resolveMachine === 'function',
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => (await saveTarget.resolveMachine?.(machineProfileId!, slicerTargetId, signal)) ?? null
  })
  return machineQuery.data ?? null
}

export function useSelectedMachineFlushContext(input: SelectedMachineInput & {
  projectSettingsJson: string | null | undefined
}): ProjectFlushContext | null {
  const machine = useSelectedMachine(input)
  return useMemo(
    () => flushContextForSelectedMachine(input.projectSettingsJson, machine),
    [input.projectSettingsJson, machine]
  )
}

/**
 * The project settings Auto-orient reads, resolved per object for the editor session.
 *
 * `lib/autoOrientSettings.ts` owns which setting comes from where; this hook only gathers the
 * loaded values: the object's and the project's process overrides, the project's process, and the
 * printer (the selected preset once resolved, otherwise the one stored in the project). Nothing is
 * requested here: the printer preset is the request the flushing dialog already makes.
 */
import { useCallback, useMemo, useRef, type MutableRefObject } from 'react'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import type { AutoOrientOptions } from './lib/autoOrient'
import { autoOrientOptionsFrom, parseProjectSettings } from './lib/autoOrientSettings'
import type { EditorState } from './lib/editorModel'
import type { EditorSaveTarget } from './lib/editorSaveTarget'
import { useSelectedMachine } from './useSelectedMachineFlushContext'

interface AutoOrientOptionsInput {
  stateRef: MutableRefObject<EditorState | null>
  sliceConfig: SliceSettingsController | undefined
  projectSettingsJson: string | null | undefined
  saveTarget: EditorSaveTarget
}

/** Return a stable reader of one object's Auto-orient options, by instance key. */
export function useEditorAutoOrientOptions(input: AutoOrientOptionsInput): (key: string) => AutoOrientOptions {
  const { stateRef, sliceConfig, projectSettingsJson, saveTarget } = input
  const selectedMachine = useSelectedMachine({
    saveTarget,
    machineProfileId: sliceConfig?.selectedMachineProfile?.id,
    slicerTargetId: sliceConfig?.selectedSlicerTargetId
  })
  const storedMachine = useMemo(() => parseProjectSettings(projectSettingsJson), [projectSettingsJson])

  const latest = useRef({ sliceConfig, machine: selectedMachine?.config ?? storedMachine })
  latest.current = { sliceConfig, machine: selectedMachine?.config ?? storedMachine }

  return useCallback((key: string) => {
    const perObject = latest.current.sliceConfig?.perObjectSettings ?? null
    const instance = stateRef.current?.plates
      .flatMap((plate) => plate.instances)
      .find((entry) => entry.key === key)
    return autoOrientOptionsFrom({
      objectOverrides: instance ? perObject?.value[String(instance.objectId)] : null,
      projectOverrides: perObject?.globalOverrides,
      projectConfig: perObject?.readProjectConfig?.(),
      machine: latest.current.machine
    })
  }, [stateRef])
}

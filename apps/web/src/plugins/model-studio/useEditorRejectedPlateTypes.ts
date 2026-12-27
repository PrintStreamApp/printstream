/** Drops plate types of single plates that the newly chosen printer does not take. */
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { plateTypeRejectedWarning } from '../../lib/slicingPresetMatching'
import { toast } from '../../lib/toast'
import type { EditorState } from './lib/editorModel'

/**
 * Put every plate whose own plate type the printer rejects back on the project's, as BambuStudio does
 * (`check_all_plate_local_bed_type`). Returns the same state when there is none.
 */
export function withoutRejectedPlateTypes(state: EditorState, printerModel: string): EditorState {
  const isRejected = (plateType: string | null) => plateTypeRejectedWarning(plateType, printerModel) !== null
  if (!state.plates.some((plate) => isRejected(plate.plateTypeOverride))) return state
  return {
    ...state,
    plates: state.plates.map((plate) => isRejected(plate.plateTypeOverride) ? { ...plate, plateTypeOverride: null } : plate)
  }
}

/**
 * Waits for the printer to CHANGE: a project opened with such a plate keeps it, and its dialog says so.
 * From then on every state is checked, because undo can bring an older plate type back.
 */
export function useEditorRejectedPlateTypes(
  state: EditorState | null,
  setState: Dispatch<SetStateAction<EditorState | null>>,
  printerModel: string | undefined
): void {
  const previousModelRef = useRef<string | undefined>(undefined)
  const hasChangedRef = useRef(false)
  useEffect(() => {
    const previous = previousModelRef.current
    if (!state || !printerModel || printerModel === 'unknown') return
    previousModelRef.current = printerModel
    if (previous !== undefined && previous !== printerModel) hasChangedRef.current = true
    if (!hasChangedRef.current) return

    const rejected = state.plates.map((plate) => plateTypeRejectedWarning(plate.plateTypeOverride, printerModel)).find(Boolean)
    if (!rejected) return
    setState((current) => current ? withoutRejectedPlateTypes(current, printerModel) : current)
    toast.info(rejected)
  }, [printerModel, setState, state])
}

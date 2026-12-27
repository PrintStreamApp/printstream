/**
 * Lets several objects be selected without Ctrl or Shift, which a touch screen does not have.
 *
 * While it is on, tapping an object in the viewport or its row in the list adds it to the selection
 * or takes it out, and the list offers Select all. Offered on touch-only devices alone: with a mouse
 * the editor keeps BambuStudio's modifier keys and shows nothing extra.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import type { DirectorySelectionConfig } from '../../components/DirectoryToolbar'
import { useTouchPointer } from '../../components/useTouchPointer'

interface TouchSelectionOptions {
  /** How many objects the plate in view has, and how many of them are selected. */
  objectCount: number
  selectedCount: number
  selectAll: () => void
  clearSelection: () => void
}

export interface EditorTouchSelection {
  isActive: boolean
  toggle: () => void
  /** The shared Select / Select all button of the app's lists. */
  button: DirectorySelectionConfig
}

/** Return the touch selection, or null where Ctrl and Shift do the job; and whether a tap adds right now. */
export function useEditorTouchSelection(options: TouchSelectionOptions) {
  const { objectCount, selectedCount, selectAll, clearSelection } = options
  const isTouch = useTouchPointer()
  const [isOn, setIsOn] = useState(false)
  const isActive = isTouch && isOn
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive

  const toggle = useCallback(() => setIsOn((current) => !current), [])
  const touchSelection = useMemo((): EditorTouchSelection | null => (isTouch ? {
    isActive,
    toggle,
    button: {
      active: isActive,
      checked: objectCount > 0 && selectedCount === objectCount,
      indeterminate: selectedCount > 0 && selectedCount < objectCount,
      disabled: objectCount === 0,
      onActivate: toggle,
      onChange: (checked) => { if (checked) selectAll(); else clearSelection() }
    }
  } : null), [clearSelection, isActive, isTouch, objectCount, selectAll, selectedCount, toggle])

  return { touchSelection, isTouchSelectingRef: isActiveRef }
}

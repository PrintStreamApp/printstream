/**
 * Keeps an open Text session in step with undo and redo.
 *
 * Every change to a text is an undo step of its own, so a step can be taken back while the panel is
 * still open. The restored scene then holds an earlier text: the panel loads its settings as if it
 * had just been opened on it. When the text itself is gone (its creation was undone, or the saved
 * part it replaced is back) there is nothing left to edit and the tool closes.
 */
import { useEffect, useRef } from 'react'
import { RESTING_GIZMO_MODE, type GizmoMode } from './editorGeometry'
import { findEditorAddedTextPart } from './lib/editorAuthoredPartLookup'
import type { EditorPlate, EditorState } from './lib/editorModel'
import { resolveEditorTextSession } from './lib/editorTextSession'
import { standaloneTextInfo } from './lib/standaloneText'
import type { TextToolValue } from './lib/textToolValue'

interface TextHistorySyncOptions {
  mode: GizmoMode
  /** Moves with every undo and redo (`useEditorHistory`). */
  restoreToken: number
  value: TextToolValue
  stateRef: { current: EditorState | null }
  activePlateIndex: number
  /** The session-added part being edited, when the text sits on a model. */
  editingPartKey: string | null
  /** The object being edited, when the text is its own model. */
  editingObjectKey: string | null
  selectedKey: string | null
  pointedRef: { current: unknown }
  loadedValueRef: { current: TextToolValue | null }
  setValue: (value: TextToolValue) => void
  /** Drop the edits not built yet: they were made to the scene that is gone. */
  dropEdits: () => void
  setEditingObject: (key: string | null) => void
  setMode: (mode: GizmoMode) => void
}

/** The text the restored scene holds in place of the one being edited, or null when it has none. */
function restoredSession(options: TextHistorySyncOptions) {
  const state = options.stateRef.current
  const plate: EditorPlate | undefined = state?.plates.find((entry) => entry.index === options.activePlateIndex)
  // A standalone text gets a new key with every change, and undo selects the one it brought back.
  const standalone = options.editingObjectKey
    ? plate?.instances.find((entry) => entry.key === options.selectedKey && standaloneTextInfo(entry)) ?? null
    : null
  const added = options.editingPartKey ? findEditorAddedTextPart(state, plate, options.editingPartKey) : null
  if (!standalone && !added) return null

  return resolveEditorTextSession({
    current: options.value, selectedInstance: standalone, baked: null, added, hostInstances: plate?.instances
  })
}

/** Reload or close the Text tool when undo or redo replaces the scene under it. */
export function useEditorTextHistorySync(options: TextHistorySyncOptions): void {
  const latest = useRef(options)
  latest.current = options
  const seenToken = useRef(options.restoreToken)

  useEffect(() => {
    if (seenToken.current === options.restoreToken) return
    seenToken.current = options.restoreToken
    const current = latest.current
    current.dropEdits()
    if (current.mode !== 'text') return

    // Where the text was last dragged to belongs to the scene that is gone.
    current.pointedRef.current = null
    const session = restoredSession(current)
    if (!session) {
      current.setMode(RESTING_GIZMO_MODE)
      return
    }
    if (session.kind === 'standalone') current.setEditingObject(session.objectKey)
    current.loadedValueRef.current = session.value
    current.setValue(session.value)
  }, [options.restoreToken])
}

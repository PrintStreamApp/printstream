/**
 * Resolves deferred selection clicks after orbit or object dragging has had a chance to move.
 *
 * Empty space clears selection only on a click. A multi-selection member collapses to one
 * member only if the gesture stayed still; a real body drag keeps the set even if it returns
 * to its press point. Baked-part drill-down follows the same release threshold, and so does a tap that
 * adds to the selection on a touch screen. A second finger calls all of them off: that is a pinch.
 */
import type { PartRef } from './selectionModel'
import { isEditorPointerClick } from './editorPointerClick'

export interface EditorSelectionClicksOptions {
  selectExclusive: (key: string | null) => void
  selectBakedPart: (part: PartRef) => void
  toggleAdditiveSelection: (key: string) => void
}

/** Return per-mount click state for the viewport's pointer handlers. */
export function createEditorSelectionClicks(options: EditorSelectionClicksOptions) {
  const { selectExclusive, selectBakedPart, toggleAdditiveSelection } = options
  let empty: { x: number; y: number } | null = null
  let collapse: { key: string; x: number; y: number } | null = null
  let bakedPart: { part: PartRef; x: number; y: number } | null = null
  let toggle: { key: string; pointerId: number; x: number; y: number } | null = null

  /** Forget every click that is waiting for its release. */
  const cancel = () => {
    empty = null
    collapse = null
    bakedPart = null
    toggle = null
  }

  return {
    cancel,

    /** Call first for every press, so that a second finger calls off the click of the first. */
    onPress(event: PointerEvent) {
      if (!event.isPrimary) cancel()
    },
    beginToggle(key: string, event: PointerEvent) {
      if (event.isPrimary) toggle = { key, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    },
    beginEmpty(event: PointerEvent) {
      empty = { x: event.clientX, y: event.clientY }
    },
    beginCollapse(key: string, event: PointerEvent) {
      collapse = { key, x: event.clientX, y: event.clientY }
    },
    beginBakedPart(part: PartRef, event: PointerEvent) {
      bakedPart = { part, x: event.clientX, y: event.clientY }
    },
    /** A real body drag keeps the multi-selection even if the pointer returns to its start. */
    onBodyDragMove(event: PointerEvent) {
      if (collapse && !isEditorPointerClick(collapse, event)) collapse = null
    },
    /** Resolve and clear all pending selection decisions on pointer release. */
    finish(event: PointerEvent) {
      const releasedEmpty = empty
      const releasedCollapse = collapse
      const releasedPart = bakedPart
      const releasedToggle = toggle
      empty = null
      collapse = null
      bakedPart = null
      toggle = null
      if (releasedEmpty && isEditorPointerClick(releasedEmpty, event)) selectExclusive(null)
      if (releasedCollapse && isEditorPointerClick(releasedCollapse, event)) selectExclusive(releasedCollapse.key)
      if (releasedPart && isEditorPointerClick(releasedPart, event)) selectBakedPart(releasedPart.part)
      const isTap = releasedToggle?.pointerId === event.pointerId && event.type !== 'pointercancel'
      if (releasedToggle && isTap && isEditorPointerClick(releasedToggle, event)) toggleAdditiveSelection(releasedToggle.key)
    }
  }
}

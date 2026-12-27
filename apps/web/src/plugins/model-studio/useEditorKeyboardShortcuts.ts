/**
 * Global keyboard shortcuts for the 3MF project editor, BambuStudio-style.
 *
 * Owns ONE window `keydown` listener for the editor's viewport/list actions so the shortcut set
 * lives in one place instead of scattered handlers, and so `EditorView` (already large) stays lean.
 * Every action is a callback supplied by `EditorView`; this hook only decides which fires for a key.
 *
 * Contract:
 * - It never fires while the user is typing: events whose target is an input/textarea/select or a
 *   contentEditable element (the transform number fields, rename prompt, slice settings, …) pass
 *   through untouched. Callers that open their own modal/menu keep working because those trap focus.
 * - It reads live state through the passed refs, so the listener is installed once and never sees a
 *   stale selection/plate.
 * - Shortcuts that shadow a browser default (Ctrl/Cmd+C/X/V/D/A/Z/Y) call `preventDefault` only when
 *   they actually act on a selection, so an editor with nothing selected still yields normal browser
 *   copy/select-all. Plain keys stay out of the way of Alt and of every Ctrl/Cmd combination that is
 *   not listed, so what the browser owns (Ctrl+R, Ctrl+F, Ctrl+1, ...) still reaches it.
 * - A key pressed in a menu, a list or a dialog on top of the editor belongs to that.
 *
 * The keys are BambuStudio's (`KBShortcutsDialog.cpp`, `GLCanvas3D::on_char`). Ours alone are
 * Ctrl/Cmd+D, the bracket keys and the Ctrl/Cmd arrow step. Studio's Page Up and Page Down turn by 45
 * degrees, and its Z frames the selection.
 *
 * Copy/cut/paste operate on an in-memory object clipboard held here (deep-cloned instance snapshots),
 * so paste survives a cut or a delete and repeats: matching BambuStudio, not the OS clipboard.
 */
import { useEffect, useRef, type MutableRefObject } from 'react'
import { duplicateInstance, type EditorInstance, type EditorPlate } from './lib/editorModel'
import {
  KEY_MOVE_STEP,
  KEY_MOVE_STEP_FINE,
  KEY_MOVE_STEP_SMALL,
  KEY_ROTATE_STEP,
  KEY_ROTATE_STEP_LARGE,
  RESTING_GIZMO_MODE,
  type GizmoMode
} from './editorGeometry'

/** True when the keystroke is being typed into a field and must not trigger a shortcut. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/**
 * Whether the keystroke belongs to something on top of the editor: an open menu or list, which jump
 * to an entry by its letter, or a dialog that does not hold the viewport.
 */
function isOwnedByOverlay(target: EventTarget | null, viewport: HTMLElement | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('[role="menu"], [role="listbox"], [role="combobox"]')) return true
  const dialog = target.closest('[role="dialog"], [role="alertdialog"]')
  return Boolean(dialog && viewport && !dialog.contains(viewport))
}

/**
 * The tool each letter opens. They TOGGLE, like the rail and like Studio: `handle_shortcut` ends in
 * `open_gizmo` (`GLGizmosManager.cpp:494`), the same call the toolbar makes, and `open_gizmo` flips
 * to `Undefined` when the requested gizmo is already current (`:366`). Written as plain sets, the
 * keyboard was the one affordance that could never reach the resting mode.
 */
const TOOL_KEYS: Readonly<Record<string, GizmoMode>> = {
  m: 'translate',
  r: 'rotate',
  s: 'scale',
  f: 'layFace',
  c: 'cut'
}

/** How long a second digit may follow the first, to pick material 10 and up, as in BambuStudio. */
const MATERIAL_DIGITS_MS = 500

/** The arrow and Z-rotation keys owned by the editor's transform callbacks. */
function isTransformKey(key: string): boolean {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp'
    || key === 'ArrowDown' || key === '[' || key === ']' || key === 'PageUp' || key === 'PageDown'
}

export interface EditorKeyboardShortcutsInput {
  /** Whether shortcuts are live (the editor is open and not in a read-only/preview mode). */
  enabledRef: MutableRefObject<boolean>
  /** The primary selected instance key, or null. */
  selectedKeyRef: MutableRefObject<string | null>
  /**
   * Whether a PART (of either kind) is selected, which `selectedKeyRef` cannot answer.
   *
   * The bulk part path nulls `selectedKey` on purpose -- an object selection and a part selection
   * are different modes and never coexist -- so gating Delete on the object key alone made the key
   * do nothing over a visible multi-part selection. Only Delete consults this: copy, cut and
   * duplicate act on OBJECTS, and there is no part clipboard for them to act on.
   */
  partSelectedRef: MutableRefObject<boolean>
  /** The active plate (for select-all / paste target / clipboard reads). */
  activePlateRef: MutableRefObject<EditorPlate | null>
  /** Duplicate the selection (whole multi-selection when the key is a member). */
  onDuplicate: (key: string) => void
  /** BambuStudio's Clone (Ctrl+K): prompt for a copy count. Async; the hook does not await it. */
  onCloneWithCount: (key: string) => void
  /** Delete the selection (whole multi-selection when the key is a member). */
  /**
   * Delete what is selected. The key is null when a PART selection is what is live, because that
   * path deliberately clears the object selection: see {@link EditorKeyboardShortcutsInput.partSelectedRef}.
   */
  onDelete: (key: string | null) => void
  /** Select every instance on the active plate. */
  onSelectAll: () => void
  /** Add instances (already positioned at free spots) to the active plate, as one undoable step. */
  onPasteInstances: (instances: EditorInstance[]) => void
  /** All instance keys currently in the selection (primary + extras), for copy/cut. */
  selectionKeysRef: MutableRefObject<string[]>
  undoRef: MutableRefObject<() => void>
  redoRef: MutableRefObject<() => void>
  setGizmoModeRef: MutableRefObject<(mode: GizmoMode) => void>
  /** The live tool mode, so the shortcuts can TOGGLE rather than only set (see the M/R/S case). */
  gizmoModeRef: MutableRefObject<GizmoMode>
  /** Move the current object or part along the plate axes, in millimetres. */
  onNudge: (dx: number, dy: number) => void
  /** Rotate the current object or part around Z, in radians. */
  onRotateZ: (radians: number) => void
  /** The viewport's element. A dialog that does not hold it has the keys to itself. */
  viewportRef: MutableRefObject<HTMLElement | null>
  /** Arrange the models of every plate. */
  onArrangeAllPlates: () => void
  /** Arrange the viewed plate alone. */
  onArrangePlate: () => void
  /** Orient the selected objects, or every object of the plate when none is selected. */
  onAutoOrient: () => void
  /** How many materials the project has. */
  materialCountRef: MutableRefObject<number>
  /** Give the selection the material at this place in the list, counted from 1. */
  onPickMaterial: (position: number) => void
  /** Frame the selection, or the whole bed without one, from the home direction. */
  onFitView: () => void
}

export function useEditorKeyboardShortcuts(input: EditorKeyboardShortcutsInput): void {
  // The clipboard is snapshot instances (fresh keys), re-cloned on each paste so repeated pastes
  // never collide and a paste after cut/delete still works.
  const clipboardRef = useRef<EditorInstance[]>([])
  // Keep the whole input in a ref so the effect installs the listener exactly once.
  const ref = useRef(input)
  ref.current = input

  useEffect(() => {
    let materialDigits = ''
    let materialTimer: ReturnType<typeof setTimeout> | undefined

    /** Apply the digits typed so far. */
    const pickTypedMaterial = () => {
      clearTimeout(materialTimer)
      const position = Number(materialDigits)
      materialDigits = ''
      const api = ref.current
      if (position >= 1 && position <= api.materialCountRef.current) api.onPickMaterial(position)
    }

    /** Take one digit, waiting for another only while a longer number is still possible. */
    const typeMaterialDigit = (digit: string) => {
      // A first 0 is material 10.
      materialDigits = materialDigits === '' && digit === '0' ? '10' : materialDigits + digit
      clearTimeout(materialTimer)
      if (Number(materialDigits) * 10 > ref.current.materialCountRef.current) pickTypedMaterial()
      else materialTimer = setTimeout(pickTypedMaterial, MATERIAL_DIGITS_MS)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const api = ref.current
      if (!api.enabledRef.current) return
      /** Press the key for the tool you are already in and you get back to resting, as in Studio. */
      const toggleGizmoMode = (mode: GizmoMode) => {
        api.setGizmoModeRef.current(api.gizmoModeRef.current === mode ? RESTING_GIZMO_MODE : mode)
      }
      if (isTypingTarget(event.target) || isOwnedByOverlay(event.target, api.viewportRef.current)) return

      const ctrl = event.ctrlKey || event.metaKey
      const selectedKey = api.selectedKeyRef.current
      const hasSelection = selectedKey != null

      // Transform keys share this listener with undo, selection, and tool shortcuts. Handle them
      // before Ctrl/Cmd commands so a fine-step arrow still reaches the transform callback.
      // Alt+arrow and Cmd+bracket go through the browser's history.
      const isBrowserKey = event.altKey || (ctrl && (event.key === '[' || event.key === ']'))
      if (hasSelection && isTransformKey(event.key) && !isBrowserKey) {
        let step = KEY_MOVE_STEP
        if (event.shiftKey) step = KEY_MOVE_STEP_SMALL
        if (ctrl) step = KEY_MOVE_STEP_FINE
        event.preventDefault()
        switch (event.key) {
          case 'ArrowLeft':
            api.onNudge(-step, 0)
            return
          case 'ArrowRight':
            api.onNudge(step, 0)
            return
          case 'ArrowUp':
            api.onNudge(0, step)
            return
          case 'ArrowDown':
            api.onNudge(0, -step)
            return
          case '[':
            api.onRotateZ(KEY_ROTATE_STEP)
            return
          case ']':
            api.onRotateZ(-KEY_ROTATE_STEP)
            return
          case 'PageUp':
            api.onRotateZ(KEY_ROTATE_STEP_LARGE)
            return
          case 'PageDown':
            api.onRotateZ(-KEY_ROTATE_STEP_LARGE)
            return
        }
      }

      if (ctrl) {
        const key = event.key.toLowerCase()
        switch (key) {
          case 'c':
            if (!hasSelection) return
            event.preventDefault()
            clipboardRef.current = collectSelection(api).map(duplicateInstance)
            return
          case 'x':
            if (!hasSelection) return
            event.preventDefault()
            clipboardRef.current = collectSelection(api).map(duplicateInstance)
            api.onDelete(selectedKey)
            return
          case 'v': {
            if (clipboardRef.current.length === 0) return
            event.preventDefault()
            // Clone again so this paste has its own keys and the clipboard stays reusable.
            api.onPasteInstances(clipboardRef.current.map(duplicateInstance))
            return
          }
          case 'd':
            if (!hasSelection) return
            event.preventDefault()
            api.onDuplicate(selectedKey)
            return
          case 'k':
            // BambuStudio's own binding for Clone (`KBShortcutsDialog.cpp`: ctrl + "K").
            if (!hasSelection) return
            event.preventDefault()
            api.onCloneWithCount(selectedKey)
            return
          case 'a':
            event.preventDefault()
            api.onSelectAll()
            return
          case 'z':
            event.preventDefault()
            if (event.shiftKey) api.redoRef.current()
            else api.undoRef.current()
            return
          case 'y':
            event.preventDefault()
            api.redoRef.current()
            return
          default:
            return
        }
      }

      if (event.altKey) return

      if (/^[0-9]$/.test(event.key)) {
        if (!event.repeat && (hasSelection || api.partSelectedRef.current)) typeMaterialDigit(event.key)
        return
      }

      // Shift+letter is a command of its own in BambuStudio, never the tool of the plain letter.
      // The letters that start work do nothing while held down.
      const letter = event.key.toLowerCase()
      if (letter === 'a') {
        // Studio keeps A to itself while a tool is open, so a model being worked on stays put.
        if (event.repeat || api.gizmoModeRef.current !== RESTING_GIZMO_MODE) return
        if (event.shiftKey) api.onArrangePlate()
        else api.onArrangeAllPlates()
        return
      }
      if (letter === 'z' && !event.shiftKey) {
        if (!event.repeat) api.onFitView()
        return
      }
      if (letter === 'r' && event.shiftKey) {
        if (!event.repeat) api.onAutoOrient()
        return
      }
      const tool = TOOL_KEYS[letter]
      if (tool) {
        if (hasSelection && !event.shiftKey && !event.repeat) toggleGizmoMode(tool)
        return
      }

      switch (event.key) {
        case 'Delete':
        case 'Backspace':
          if (!hasSelection && !api.partSelectedRef.current) return
          event.preventDefault()
          api.onDelete(selectedKey)
          return
        // Escape is deliberately NOT here. It never reaches this listener: the editor renders inside
        // a Joy `Modal`, which calls `stopPropagation()` on Escape before it can bubble to `window`.
        // It is handled in `EditorView`'s `Modal.onClose` instead -- see `editorEscapeAction`.
        default:
          return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      clearTimeout(materialTimer)
    }
  }, [])
}

/** The selected instances on the active plate (primary + multi-selection extras). */
function collectSelection(api: EditorKeyboardShortcutsInput): EditorInstance[] {
  const plate = api.activePlateRef.current
  if (!plate) return []
  const keys = new Set(api.selectionKeysRef.current)
  return plate.instances.filter((instance) => keys.has(instance.key))
}

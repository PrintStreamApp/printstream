/**
 * Owns the Text tool's create/update commit, debounced form sync, and user-font loading.
 * EditorView owns the pinned session refs and scene; hosted and standalone commits keep their
 * existing focused modules. A session chooses its host once, so a later selection change cannot
 * quietly turn hosted text into a second standalone object or make standalone text its own child.
 */
import { tr } from '../../localization/i18n'
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import * as THREE from 'three'
import { toast } from '../../lib/toast'
import type { GizmoMode } from './editorGeometry'
import { findEditorAddedTextPart } from './lib/editorAuthoredPartLookup'
import { commitHostedText, type HostedTextCommitOptions } from './lib/editorHostedTextCommit'
import type { EditorImportStore } from './lib/editorImportStore'
import { addedPartHostId, type EditorState } from './lib/editorModel'
import { paintMapsAfterMeshReplacement } from './lib/meshReplacementPaint'
import { commitStandaloneText, type StandaloneTextCommitOptions } from './lib/editorStandaloneTextCommit'
import { isFontFamilyAvailable, loadUserFont, type TextFontFace } from './lib/textFonts'
import { textToolValuesEqual, type TextToolValue } from './lib/textToolValue'
import type { PartRef } from './lib/selectionModel'
import type { TextEditSteps } from './useTextEditSteps'

interface TextCommitOptions {
  mode: GizmoMode
  value: TextToolValue
  /** An edit is still to be built, which outlasts closing the tool (`useTextEditSteps.ts`). */
  isUnfinished: boolean
  stateRef: { current: EditorState | null }
  activePlateIndex: number
  hostKeyRef: { current: string | null }
  selectedKeyRef: { current: string | null }
  editingObjectKeyRef: { current: string | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  editingPartKey: string | null
  pointedRef: { current: HostedTextCommitOptions['pointed'] }
  promotingRef: HostedTextCommitOptions['promotingRef']
  loadedValueRef: { current: TextToolValue | null }
  resolveFace: StandaloneTextCommitOptions['resolveFace']
  buildPlacement: HostedTextCommitOptions['buildPlacement']
  importStore: EditorImportStore
  footprintCenterForRef: { current: StandaloneTextCommitOptions['footprintCenterFor'] | null }
  setEditingObject: StandaloneTextCommitOptions['setEditingObject']
  selectObject: StandaloneTextCommitOptions['selectObject']
  previousSelectedKeyRef: StandaloneTextCommitOptions['previousSelectedKeyRef']
  updatePlates: StandaloneTextCommitOptions['updatePlates']
  addInstance: StandaloneTextCommitOptions['addInstance']
  setEditingPartKey: HostedTextCommitOptions['setEditingPartKey']
  setEditingHost: HostedTextCommitOptions['setEditingHost']
  setGizmoPart: Dispatch<SetStateAction<PartRef | null>>
  setState: HostedTextCommitOptions['setState']
  refreshAddedPartMeshes: HostedTextCommitOptions['refreshAddedPartMeshes']
  regenerateThumbnailRef: { current: (() => void) | null }
  recordHistory: () => void
  /** Moves with every undo and redo, which make a rebuild that started before them stale. */
  restoreTokenRef: { current: number }
  setUserFaces: Dispatch<SetStateAction<TextFontFace[]>>
  /** Change settings as an edit (`useTextEditSteps.ts`). */
  editValue: TextEditSteps['edit']
  /** Called once a value has been built, or was not to be, so the next edit may follow. */
  settleValue: TextEditSteps['settle']
}

/** Keep one live Text session in sync with its panel and uploaded font files. */
export function useEditorTextCommit(options: TextCommitOptions) {
  const {
    mode, value, isUnfinished, stateRef, activePlateIndex, hostKeyRef, selectedKeyRef, editingObjectKeyRef,
    groupByKeyRef, editingPartKey, pointedRef, promotingRef, loadedValueRef, resolveFace,
    buildPlacement, importStore, footprintCenterForRef, setEditingObject, selectObject,
    previousSelectedKeyRef, updatePlates, addInstance, setEditingPartKey, setEditingHost,
    setGizmoPart, setState, refreshAddedPartMeshes, regenerateThumbnailRef,
    recordHistory, restoreTokenRef, setUserFaces, editValue, settleValue
  } = options

  /**
   * Write the form into its pinned standalone object or hosted part.
   *
   * `isDragged` marks the commit that follows a drag, whose undo step the drag itself took.
   */
  const applyTextPart = useCallback(async ({ isDragged = false }: { isDragged?: boolean } = {}) => {
    const startedAt = restoreTokenRef.current
    const isSuperseded = () => restoreTokenRef.current !== startedAt
    const state = stateRef.current
    const key = hostKeyRef.current ?? selectedKeyRef.current
    const plate = state?.plates.find((entry) => entry.index === activePlateIndex)
    const instance = plate?.instances.find((entry) => entry.key === key)
    const group = key ? groupByKeyRef.current.get(key) : null

    if (!state || editingObjectKeyRef.current != null || !instance || !group) {
      if (!state || !plate) return
      const editingObjectKey = editingObjectKeyRef.current
      await commitStandaloneText({
        plates: state.plates,
        activePlateIndex,
        editingObjectKey,
        value,
        resolveFace,
        importStore,
        footprintCenterFor: (instanceKey) => footprintCenterForRef.current?.(instanceKey) ?? null,
        setEditingObject,
        // Once the tool is closed, the selection may have moved on.
        selectObject: (objectKey) => {
          if (mode === 'text' || selectedKeyRef.current === editingObjectKey) selectObject(objectKey)
        },
        previousSelectedKeyRef,
        updatePlates,
        clearPaint: (hostId) => {
          setState((current) => current && { ...current, ...paintMapsAfterMeshReplacement(current, hostId) })
        },
        addInstance,
        isSuperseded
      })
      return
    }

    const hostId = addedPartHostId(instance)
    if (hostId == null) {
      toast.error(tr('editor.text.unsupported-model'))
      return
    }
    const isNewText = editingPartKey == null && promotingRef.current == null
    await commitHostedText({
      stateRef,
      instance,
      group,
      hostId,
      editingPartKey,
      pointed: pointedRef.current,
      promotingRef,
      value,
      buildPlacement,
      importStore,
      setEditingPartKey,
      setEditingHost,
      selectAddedPart: (objectId, partKey) => {
        if (mode === 'text') setGizmoPart({ objectId, member: { kind: 'added', key: partKey } })
      },
      clearSelectedPart: () => setGizmoPart(null),
      setState,
      refreshAddedPartMeshes,
      regenerateThumbnail: () => { regenerateThumbnailRef.current?.() },
      recordHistory: isNewText || isDragged ? undefined : recordHistory,
      isSuperseded
    })
  }, [mode, activePlateIndex, addInstance, buildPlacement, editingPartKey,
    editingObjectKeyRef, footprintCenterForRef, groupByKeyRef, hostKeyRef, importStore,
    pointedRef, previousSelectedKeyRef, promotingRef, recordHistory, refreshAddedPartMeshes,
    regenerateThumbnailRef, restoreTokenRef, resolveFace, selectedKeyRef, selectObject, setGizmoPart,
    setEditingHost, setEditingObject, setEditingPartKey, setState, stateRef, updatePlates, value])

  /** Whether the text being edited still stands, so that an edit has something to land on. */
  const hasText = useCallback((): boolean => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    const objectKey = editingObjectKeyRef.current
    if (objectKey != null) return Boolean(plate?.instances.some((entry) => entry.key === objectKey))
    if (editingPartKey != null) return findEditorAddedTextPart(stateRef.current, plate, editingPartKey) != null
    return promotingRef.current != null && Boolean(plate?.instances.some((entry) => entry.key === hostKeyRef.current))
  }, [activePlateIndex, editingObjectKeyRef, editingPartKey, hostKeyRef, promotingRef, stateRef])

  /**
   * The value whose build began last, or that was opened as it is. The same one is never built twice: a new text landing, or the
   * tool closing, would otherwise build it again and leave an undo step that changes nothing.
   */
  const startedValueRef = useRef<TextToolValue | null>(null)
  /**
   * Whether a text is still being made, which takes a font download and a round trip. Until it
   * lands there is nothing for an edit to change, so building one then would make a second text.
   */
  const isCreatingRef = useRef(false)
  /** Moves when a text has been made, so that an edit that waited for it is built. */
  const [createdToken, setCreatedToken] = useState(0)
  // One flag rather than both: an edit that finishes in the open tool must not build once more.
  const isActive = mode === 'text' || isUnfinished

  useEffect(() => {
    if (!isActive) return
    if (startedValueRef.current === value) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      // Loading a saved record is not an edit. Compare its value rather than swallowing the next
      // callback, which might be the user's first real Placement or Operation change.
      const loaded = loadedValueRef.current
      loadedValueRef.current = null
      if (loaded && textToolValuesEqual(loaded, value)) {
        // The part already is this value, so loading its font later must not build it again.
        startedValueRef.current = value
        settleValue(value)
        return
      }
      if (isCreatingRef.current) return
      // After closing, only a text that is still there takes its last edit. A removed one must not
      // come back, and one that was never made is not started now.
      if (mode !== 'text' && !hasText()) {
        settleValue(value)
        return
      }
      // An edit whose font is missing waits. It is not marked as started, so loading that font, which
      // changes `applyTextPart` but not the value, builds it.
      if (!isFontFamilyAvailable(value.family)) {
        settleValue(value)
        return
      }
      startedValueRef.current = value
      const isCreating = editingPartKey == null && editingObjectKeyRef.current == null
      isCreatingRef.current = isCreating
      void applyTextPart().catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : tr('editor.text.update-failed'))
      }).finally(() => {
        settleValue(value)
        if (!isCreating) return
        isCreatingRef.current = false
        setCreatedToken((token) => token + 1)
      })
    }, 200)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [mode, isActive, hasText, applyTextPart, value, loadedValueRef, settleValue, createdToken,
    editingPartKey, editingObjectKeyRef])

  /** Register a picked font and select it; a read failure keeps the current face. */
  const loadTextFontFile = useCallback(async (file: File) => {
    try {
      const face = await loadUserFont(file)
      setUserFaces((current) => [...current.filter((entry) => entry.id !== face.id), face])
      editValue((current) => ({ ...current, family: face.family, bold: false, italic: false }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr('editor.text.font-unreadable'))
    }
  }, [setUserFaces, editValue])

  return { applyTextPart, loadTextFontFile }
}

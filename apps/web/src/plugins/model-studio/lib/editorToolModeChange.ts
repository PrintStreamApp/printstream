/**
 * Routes editor tool openings that need a session, rather than only a gizmo mode. Text and SVG
 * reopen authored parts; Layers requires an object. EditorView supplies the live selection and
 * panel setters while this module owns the transition order and history policy.
 */
import { canonicalThreeMfPartSubtype, type SceneEditPartSubtype } from '@printstream/shared'
import type { SvgPartRecord } from '@printstream/shared/three-mf'
import type { Vector3 } from 'three'
import type { GizmoMode } from '../editorGeometry'
import type { EditorAddedPart, EditorPlate } from './editorModel'
import type { BakedAuthoredPart } from './editorAuthoredPartLookup'
import { resolveEditorTextSession } from './editorTextSession'
import type { StandaloneArtwork } from './standaloneArtwork'
import type { TextToolValue } from './textToolValue'

/**
 * The saved text part a session will replace on its first rebuild.
 *
 * `transform` is the placement the replacement takes, with any gizmo scale already taken out.
 * `studioAngle` is set for a text BambuStudio made: the angle it opened at, which is the angle its
 * matrix already carries.
 */
export interface BakedTextPromotion {
  hostId: number
  partIndex: number
  transform: number[]
  studioAngle?: number | null
}

/** What a tool opens on: the selection, or the part a menu was opened from. */
export interface ToolModePartTarget {
  selectedKey: string | null
  selectedBakedPart: { objectId: number; partIndex: number } | null
  selectedAddedPartKey: string | null
}

export interface ToolModeChangeOptions extends ToolModePartTarget {
  mode: GizmoMode
  activePlateRef: { current: EditorPlate | null | undefined }
  reeditBakedPartRef: { current: BakedTextPromotion | null }
  editingTextSurfaceRef: { current: { point: Vector3; normal: Vector3 } | null }
  textApplyLoadedRef: { current: TextToolValue | null }
  textTool: TextToolValue
  openLayerHeightFor: (key: string) => void
  findBakedAuthoredPart: (objectId: number, partIndex: number) => BakedAuthoredPart | null
  findAddedSvgPart: (key: string) => { part: EditorAddedPart; hostId: number } | null
  /** The artwork the selected object consists of, for opening it without picking a part. */
  findStandaloneArtwork: (selectedKey: string) => StandaloneArtwork | null
  findAddedTextPart: (key: string) => { part: EditorAddedPart; hostInstanceKey: string } | null
  /** `savedPartIndex` is the saved part to measure when its record does not say how wide it is. */
  reopenSvgArtwork: (
    record: SvgPartRecord, hostId: number, operation: SceneEditPartSubtype, savedPartIndex: number | null
  ) => Promise<void>
  clearSvgReedit: () => void
  recordHistory: () => void
  setTextTool: (value: TextToolValue) => void
  setEditingTextPartKey: (key: string | null) => void
  setEditingTextHost: (key: string | null) => void
  setEditingTextObject: (key: string | null) => void
  setGizmoMode: (mode: GizmoMode) => void
}

/**
 * Open a tool from the rail. A stale baked-text promotion is cleared before every early return,
 * including Layers and SVG; only reopening that exact baked part may set it again.
 */
export function changeEditorToolMode(options: ToolModeChangeOptions): void {
  const {
    mode, selectedKey, selectedBakedPart, selectedAddedPartKey, activePlateRef,
    reeditBakedPartRef, editingTextSurfaceRef, textApplyLoadedRef, textTool
  } = options

  reeditBakedPartRef.current = null
  if (mode === 'layerHeight') {
    if (selectedKey) options.openLayerHeightFor(selectedKey)
    return
  }

  if (mode === 'svg') {
    const bakedSvg = selectedBakedPart
      ? options.findBakedAuthoredPart(selectedBakedPart.objectId, selectedBakedPart.partIndex)
      : null
    const addedSvg = selectedAddedPartKey ? options.findAddedSvgPart(selectedAddedPartKey) : null
    const record = bakedSvg?.part.svgPart ?? addedSvg?.part.svgPart ?? null
    const hostId = bakedSvg?.hostId ?? addedSvg?.hostId ?? null
    if (record && hostId != null) {
      // Looking at saved settings changes nothing. The later SVG commit owns its history step.
      void options.reopenSvgArtwork(record, hostId, canonicalThreeMfPartSubtype(
        bakedSvg?.part.subtype ?? addedSvg?.part.subtype ?? null
      ), bakedSvg?.partIndex ?? null)
      options.setGizmoMode(mode)
      return
    }
    const whole = selectedKey ? options.findStandaloneArtwork(selectedKey) : null
    if (whole) {
      void options.reopenSvgArtwork(whole.record, whole.hostId, 'normal_part', whole.savedPartIndex)
      options.setGizmoMode(mode)
      return
    }
    options.clearSvgReedit()
  }

  if (mode === 'text') {
    const selectedInstance = selectedKey
      ? activePlateRef.current?.instances.find((entry) => entry.key === selectedKey) ?? null
      : null
    const baked = selectedBakedPart
      ? options.findBakedAuthoredPart(selectedBakedPart.objectId, selectedBakedPart.partIndex)
      : null
    const added = selectedAddedPartKey ? options.findAddedTextPart(selectedAddedPartKey) : null
    const session = resolveEditorTextSession({
      current: textTool, selectedInstance, baked, added,
      hostInstances: activePlateRef.current?.instances
    })
    // Opening is never an edit, even when a gizmo scale was folded into the value: the panel then
    // shows the size the text already has, so every branch below records the value as LOADED and
    // nothing rebuilds until the user changes something.

    if (session.kind === 'standalone') {
      options.setTextTool(session.value)
      options.setEditingTextPartKey(null)
      options.setEditingTextHost(null)
      editingTextSurfaceRef.current = null
      options.setEditingTextObject(session.objectKey)
      textApplyLoadedRef.current = session.value
      options.setGizmoMode(mode)
      return
    }
    if (session.kind === 'baked') {
      options.setTextTool(session.value)
      textApplyLoadedRef.current = session.value
      options.setEditingTextPartKey(null)
      options.setEditingTextHost(session.hostKey)
      editingTextSurfaceRef.current = null
      reeditBakedPartRef.current = {
        hostId: session.hostId,
        partIndex: session.partIndex,
        transform: session.transform,
        studioAngle: session.studioAngle
      }
      options.setEditingTextObject(null)
      options.setGizmoMode(mode)
      return
    }
    if (session.kind === 'added') {
      options.setTextTool(session.value)
      textApplyLoadedRef.current = session.value
      options.setEditingTextPartKey(session.partKey)
      options.setEditingTextHost(session.hostKey)
      // The saved surface hit can be stale after moving the part or rotating its host.
      editingTextSurfaceRef.current = null
    } else {
      // The step that takes the new text away again. Opening an existing text changes nothing, so it
      // records none: each change to it records its own as it lands.
      options.recordHistory()
      options.setEditingTextPartKey(null)
      options.setTextTool(session.value)
      options.setEditingTextHost(null)
      editingTextSurfaceRef.current = null
    }
    options.setEditingTextObject(null)
  }

  options.setGizmoMode(mode)
}

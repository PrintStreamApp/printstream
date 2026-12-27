/**
 * Undo/redo + unsaved-edit tracking for the 3MF project editor.
 *
 * Thin React wrapper over the framework-free {@link EditorHistoryModel}: it owns the
 * scene-restore side effects (cloning, setState, slice-config restore) and mirrors the
 * model's flags into React state so the toolbar/Save button re-render. It also wraps
 * the slice controller's structural edits, printer target, nozzle, plate type, material
 * add/remove, so those route through the same undo/redo as scene edits. Pulled out of
 * EditorView so the component body keeps to scene wiring and rendering.
 *
 * The slice config lives in the host `SliceFileModal`, not in the editor's scene state, so
 * it is snapshotted through the controller's `configSnapshot`/`restoreConfig` pair rather
 * than cloned here. A user gesture must reach this wrapper as ONE call: the controller
 * exposes combined actions (`selectPrinter`, `selectPrinterModel`) for the picks that would
 * otherwise be two setter calls, because two calls would push two history frames and cost
 * two Ctrl+Z to reverse one action.
 *
 * Dirtiness rules live in EditorHistoryModel: undoable edits clear when fully undone;
 * non-undoable material profile/colour edits stay dirty until save. A save asks for a
 * `captureSavePoint()` when it reads the project and hands it to `markSaved()` once it succeeds,
 * so an edit that lands while the file is being written is still unsaved work.
 *
 * `projectRevisionRef` is the one counter every change to the project passes through. Work that
 * runs while the page stays live (arranging, orienting) reads it when it starts and drops its
 * result if it has moved since.
 *
 * Undo and redo also bring back the viewed plate and the selection (`lib/editorHistoryView.ts`) and
 * queue the thumbnails of the other plates they changed.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { setAppBusy } from '../../lib/appBusy'
import { positionsAfterAdding } from '../../components/library/mixedMaterialSlots'
import { reorderEditorMaterials, replaceEditorMaterial } from './lib/materialReplacement'
import { type SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { cloneEditorState, type EditorState } from './lib/editorModel'
import { rebaseMaterialSlotsSnapshot } from '../../components/library/useMaterialSlots'
import { type EditorHistoryEntry } from './editorGeometry'
import { EditorHistoryModel, type SavePoint } from './editorHistoryModel'
import { readHistoryView, viewAfterRestore, type EditorHistoryView, type EditorViewAccess } from './lib/editorHistoryView'
import { platesWithChangedContent } from './lib/plateContentChange'

/** Max retained undo steps. */
const HISTORY_LIMIT = 100

/** What a save wrote: the project's history position and the machine target, at the moment it was read. */
export interface EditorSavePoint extends SavePoint {
  retargetSignature: string | null
}

export interface EditorHistoryParams {
  /** Live pointer to the current editable state (mutated outside React by gizmo drags). */
  stateRef: MutableRefObject<EditorState | null>
  setState: Dispatch<SetStateAction<EditorState | null>>
  setSelectedKey: Dispatch<SetStateAction<string | null>>
  setActivePlateIndex: Dispatch<SetStateAction<number>>
  /** Bumped on restore to force a plate re-render; owned by the caller (shared with other mutations). */
  setRebuildToken: Dispatch<SetStateAction<number>>
  /**
   * The viewed plate and the selection, for a step to remember and to bring back. Bound by the
   * editor after its selection hook; without it a restore keeps the current view where it can.
   */
  viewRef?: MutableRefObject<EditorViewAccess | null>
  /** The strip's queue of plates whose thumbnail has to be redrawn. The viewed plate draws its own. */
  setStaleEmbeddedPlates?: Dispatch<SetStateAction<ReadonlySet<number>>>
  sliceConfig: SliceSettingsController | undefined
  /** Live set of materials any object/part/layer/paint or process setting references (replacement prompt). */
  usedFilamentIds: Set<number>
  /** Base materials whose untouched source paint has not been exhaustively inspected. */
  unverifiedFilamentIds?: ReadonlySet<number>
  /** Subset of {@link usedFilamentIds} used only by settings, also used by the materials summary. */
  supportOnlyFilamentIds: Set<number>
  /**
   * The project was CREATED in the editor (new-project scaffold / fileless start). Its seeded
   * machine target is genuinely unsaved work, the scaffold has no machine of its own, so the
   * retarget term of {@link EditorHistory.hasUnsavedChanges} counts from the start instead of
   * baselining the seed as "what the file carries".
   */
  editorBorn?: boolean
}

export interface EditorHistory {
  /** Live mirror of whether the project has unsaved edits (read by the close guard). */
  dirtyRef: MutableRefObject<boolean>
  /** Name the project as it is now. Call it when a save reads the project, before anything is awaited. */
  captureSavePoint: () => EditorSavePoint
  /** Adopt what a successful save wrote as the saved baseline. Later edits stay unsaved. */
  markSaved: (point: EditorSavePoint) => void
  /**
   * Re-point retained frames' material `sourceIndex` values at the base list a save just rewrote.
   *
   * The frames need nothing else: each carries its own slot LIST plus the per-slot maps and the
   * scene that reference those ids, so it is coherent on its own terms however the file has moved
   * since. `sourceIndex` is the single field that reaches outside a frame.
   */
  rebaseFilamentSources: (sourceRemap: Map<number, number>) => void
  /**
   * `isDirty` OR a machine target the FILE does not carry yet (a seeded target on a new/machineless
   * project, tracked as a signature-vs-baseline diff: see the retarget-signature block).
   */
  hasUnsavedChanges: boolean
  /** Monotonic signal that an output-affecting scene or slice-settings operation occurred. */
  revision: number
  /**
   * Moves with every change to the project, undo and redo included, and at once rather than with
   * the next render. Saving does not move it. For background work to tell whether its result still
   * describes the project.
   */
  projectRevisionRef: MutableRefObject<number>
  /** Move {@link projectRevisionRef} for a change that is no undo step, such as a plate taking the size of another bed. */
  noteProjectChange: () => void
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
  undoRef: MutableRefObject<() => void>
  redoRef: MutableRefObject<() => void>
  /** Snapshot the current scene before a scene mutation begins. */
  recordHistory: () => void
  /**
   * Make an edit as part of a run, such as the presses of a field's arrow. Edits of the same run share
   * one undo step, until something else changes the project or it is saved.
   */
  applyInRun: (run: symbol, edit: () => void) => void
  recordHistoryRef: MutableRefObject<() => void>
  /** Moves each time an undo or redo puts another scene in place, for a tool that edits one live. */
  restoreToken: number
  restoreTokenRef: MutableRefObject<number>
  /** Snapshot scene and slice configuration for one action that changes both. */
  recordCombinedHistory: () => void
  /** Snapshot the current slice configuration before a settings mutation begins. */
  recordSliceConfigHistory: () => void
  /** Slice controller wrapped so settings edits record an undo checkpoint first. */
  sliceConfigForPanel: SliceSettingsController | undefined
}

export function useEditorHistory({
  stateRef,
  setState,
  setSelectedKey,
  setActivePlateIndex,
  setRebuildToken,
  viewRef,
  setStaleEmbeddedPlates,
  sliceConfig,
  usedFilamentIds,
  unverifiedFilamentIds,
  supportOnlyFilamentIds,
  editorBorn = false
}: EditorHistoryParams): EditorHistory {
  // useRef (not useMemo) so the undo stacks persist for the editor's lifetime, a
  // useMemo value may be discarded and recreated by React, which would drop history.
  const modelRef = useRef<EditorHistoryModel | null>(null)
  modelRef.current ??= new EditorHistoryModel(HISTORY_LIMIT)

  // True once the project has unsaved edits; mirrors the model so the close guard (a ref
  // read) and the Save button (reactive state) both see the latest value.
  const dirtyRef = useRef(false)
  const [dirty, setDirty] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [revision, setRevision] = useState(0)
  const projectRevisionRef = useRef(0)
  const [restoreToken, setRestoreToken] = useState(0)
  const restoreTokenRef = useRef(0)

  // Push the model's flags into refs/state after any operation that changes them.
  const syncFlags = useCallback(() => {
    const model = modelRef.current!
    projectRevisionRef.current = model.revision
    dirtyRef.current = model.isDirty
    setDirty(model.isDirty)
    setCanUndo(model.canUndo)
    setCanRedo(model.canRedo)
    setRevision((current) => current + 1)
    // Unsaved edits block an automatic reload onto a new build (`lib/appStaleness.ts`).
    // The `beforeunload` guard below cannot cover that: a scripted reload never triggers
    // it, and mobile Safari ignores it outright.
    setAppBusy('editor-edits', model.isDirty)
  }, [])

  const noteProjectChange = useCallback(() => {
    modelRef.current!.noteChange()
    projectRevisionRef.current = modelRef.current!.revision
  }, [])

  // Closing the editor with unsaved edits must release the hold, or a discarded project
  // would pin the whole app on an old build for the rest of the session.
  useEffect(() => () => setAppBusy('editor-edits', false), [])

  // Warn on page refresh / navigation away while there are unsaved edits (the in-app
  // close already warns via handleCloseRequest; this covers the browser-level exit).
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  // Slice-settings edits live in the slice controller; refs keep undo/redo reading the latest
  // snapshot/restore without re-creating those callbacks on every controller render.
  const configSnapshotRef = useRef(sliceConfig?.configSnapshot)
  configSnapshotRef.current = sliceConfig?.configSnapshot
  const restoreConfigRef = useRef(sliceConfig?.restoreConfig)
  restoreConfigRef.current = sliceConfig?.restoreConfig

  // A pending machine retarget the FILE does not yet carry is unsaved work, so it enables Save
  // even though nothing recorded: the case this covers is a SEEDED target (a new-project
  // scaffold, or a machineless file), where no user gesture ran through the recording wrappers.
  // `retargetTarget != null` alone cannot express that: the controller materializes it whenever a
  // machine + process are resolved, i.e. ALWAYS in a working session, which kept Save lit
  // permanently (before and after every save). Instead we compare a signature of the target's
  // ESSENTIALS against a baseline:
  // - The baseline is captured from the first resolved target while the session is still
  //   pristine (nothing recorded, not dirty), the seeds mirror the opened file, and re-captured
  //   by `markSaved`, since the save just baked exactly this target.
  // - An editor-born project captures NO initial baseline: its seeded target is real pending
  //   work (the scaffold has no machine), so any resolved target lights Save until the first save.
  // - The essentials deliberately EXCLUDE filamentMappings and processSettingOverrides: edits to
  //   those mark dirty through their own listeners, and both embed per-session filament ids that
  //   a save renumbers, including them would re-light Save right after saving (the original bug,
  //   reintroduced through the side door).
  const retargetSignature = sliceConfig?.retargetTarget
    ? JSON.stringify({
        printerProfileId: sliceConfig.retargetTarget.printerProfileId,
        printerModel: sliceConfig.retargetTarget.printerModel,
        plateType: sliceConfig.retargetTarget.plateType,
        nozzleDiameters: sliceConfig.retargetTarget.nozzleDiameters,
        processProfileId: sliceConfig.retargetTarget.processProfileId
      })
    : null
  // State (not a ref): markSaved re-baselines after a save where `dirty` may already be false
  // (a seeded-target-only save), and the Save button must still grey, that needs a render.
  const [retargetBaseline, setRetargetBaseline] = useState<string | null>(null)
  const retargetSignatureRef = useRef(retargetSignature)
  retargetSignatureRef.current = retargetSignature
  useEffect(() => {
    // Track the signature as the baseline for as long as the session is PRISTINE (nothing
    // recorded, nothing dirty): the target resolves in stages as its inputs arrive (the project
    // index first, the profile catalogue after), so a baseline captured at the first resolve
    // drifts as the later inputs land, lighting Save on a freshly-opened untouched project. The first
    // user gesture records history BEFORE mutating (see sliceConfigForPanel), so canUndo/dirty
    // are already true by the time the gesture's signature arrives: the baseline freezes on the
    // pre-gesture value exactly. An editor-born project never baselines its seeds: a scaffold
    // has no machine of its own, so its seeded target is genuinely unsaved work.
    if (editorBorn) return
    const model = modelRef.current!
    if (model.isDirty || model.canUndo) return
    setRetargetBaseline(retargetSignature)
  }, [editorBorn, retargetSignature])
  const hasUnsavedChanges = dirty || (retargetSignature != null && retargetSignature !== retargetBaseline)

  // A save renumbers the live session's filament ids, but the retained frames must NOT follow:
  // each frame carries its own slot list, its own per-slot maps and a scene that references those
  // same ids, so it is self-consistent: translating half of it is what would break it. Only
  // `sourceIndex` points outside the frame, into the file's slot order, so only that moves.
  const rebaseFilamentSources = useCallback((sourceRemap: Map<number, number>) => {
    modelRef.current!.mapFrames((entry) => (entry.sliceConfig
      ? { ...entry, sliceConfig: { ...entry.sliceConfig, ...rebaseMaterialSlotsSnapshot(entry.sliceConfig, sourceRemap) } }
      : entry))
  }, [])

  /** The plate and objects on screen with this scene, or nothing while the editor has not bound its view. */
  const viewOf = useCallback((state: EditorState): { view?: EditorHistoryView } => {
    const access = viewRef?.current
    return access ? { view: readHistoryView(access, state.plates) } : {}
  }, [viewRef])

  /** The run whose edit is being made right now. */
  const openRunRef = useRef<symbol | null>(null)
  /** The run that made the newest change, and the revision that change left. */
  const lastRunRef = useRef<{ run: symbol; revision: number } | null>(null)

  /** Snapshot the current scene before a scene mutation begins, unless the edit continues a run. */
  const recordHistory = useCallback(() => {
    const current = stateRef.current
    if (!current) return
    const model = modelRef.current!
    const run = openRunRef.current
    const last = lastRunRef.current
    if (run && last?.run === run && last.revision === model.revision) model.noteChange()
    else model.record({ state: cloneEditorState(current), sliceConfig: null, ...viewOf(current) })
    lastRunRef.current = run ? { run, revision: model.revision } : null
    syncFlags()
  }, [syncFlags, stateRef, viewOf])
  const applyInRun = useCallback((run: symbol, edit: () => void) => {
    openRunRef.current = run
    try {
      edit()
    } finally {
      openRunRef.current = null
    }
  }, [])
  const recordHistoryRef = useRef(recordHistory)
  recordHistoryRef.current = recordHistory

  /** Snapshot both ownership domains before one gesture changes geometry and material slots. */
  const recordCombinedHistory = useCallback(() => {
    const current = stateRef.current
    if (!current) return
    modelRef.current!.record({
      state: cloneEditorState(current),
      sliceConfig: configSnapshotRef.current ?? null,
      ...viewOf(current)
    })
    syncFlags()
  }, [syncFlags, stateRef, viewOf])

  /** Snapshot the current slice configuration before a settings mutation begins. */
  const recordSliceConfigHistory = useCallback(() => {
    const snapshot = configSnapshotRef.current
    const model = modelRef.current!
    // No snapshot to capture (e.g. the slice config not loaded): the edit still happened, but
    // it can't be undone, so fall back to a sticky non-undoable dirty mark.
    if (!snapshot) {
      model.markNonUndoableDirty()
      syncFlags()
      return
    }
    model.record({ state: null, sliceConfig: snapshot })
    syncFlags()
  }, [syncFlags])

  /**
   * How long a run of material edits counts as ONE undo step. A colour picker fires continuously
   * while the user drags, so snapshotting each call would bury every earlier action under dozens of
   * indistinguishable steps; snapshotting none is what made a colour change un-undoable at all.
   */
  const MATERIAL_EDIT_COALESCE_MS = 600
  const materialEditBurstRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /**
   * Record a material edit as an undoable step, coalescing a burst into one.
   *
   * The FIRST edit of a burst snapshots (callers run this before delegating to the controller, so
   * the snapshot is the pre-edit state, which is what undo must restore); later edits inside the
   * window only extend it. So a drag collapses to a single step whose target is the colour the user
   * started from, not an intermediate one they never chose. They still count as changes, because
   * background work must not miss one for being part of an earlier step.
   */
  const recordMaterialEdit = useCallback(() => {
    if (materialEditBurstRef.current == null) {
      recordSliceConfigHistory()
    } else {
      clearTimeout(materialEditBurstRef.current)
      noteProjectChange()
    }
    materialEditBurstRef.current = setTimeout(() => { materialEditBurstRef.current = null }, MATERIAL_EDIT_COALESCE_MS)
  }, [noteProjectChange, recordSliceConfigHistory])
  /** Let the next material edit start a step of its own. */
  const endMaterialEditBurst = useCallback(() => {
    if (materialEditBurstRef.current != null) clearTimeout(materialEditBurstRef.current)
    materialEditBurstRef.current = null
  }, [])
  useEffect(() => endMaterialEditBurst, [endMaterialEditBurst])

  // The "Choose material" picker Modal is rendered by the host slice dialog (which stays mounted
  // behind the editor), so a pick there calls the controller's raw `handleMaterialOptionChange` and
  // bypasses the markSettingsDirty-wrapped copy below. Register it as the controller's material-edit
  // listener so those picks still light the Save button.
  useEffect(() => {
    const ref = sliceConfig?.materialEditListenerRef
    if (!ref) return
    ref.current = recordMaterialEdit
    return () => { ref.current = null }
  }, [sliceConfig, recordMaterialEdit])

  // Global settings edits (the process profile switch, the process-settings dialog, and the
  // printer-settings dialog's "Apply to this project", all rendered by the host slice modal) call
  // this BEFORE mutating the controller. Snapshot the current material state, which now carries
  // processProfileId/processSettingOverrides/machineSettingOverrides, so the edit is undoable and
  // lights Save. Mirrors the material-picker listener (markSettingsDirty) above.
  useEffect(() => {
    const ref = sliceConfig?.settingsEditListenerRef
    if (!ref) return
    ref.current = recordSliceConfigHistory
    return () => { ref.current = null }
  }, [sliceConfig, recordSliceConfigHistory])

  /** Bring back the plate and selection the restored scene was last seen with. Returns the shown plate's index. */
  const restoreView = useCallback((restored: EditorState, view: EditorHistoryView | undefined): number | null => {
    const access = viewRef?.current
    if (!access || !view) {
      setSelectedKey((current) => (current && restored.plates.some((plate) => plate.instances.some((instance) => instance.key === current)) ? current : null))
      setActivePlateIndex((index) => (restored.plates.some((plate) => plate.index === index) ? index : (restored.plates[0]?.index ?? 1)))
      return null
    }
    const { plateIndex, selectedKeys } = viewAfterRestore(view, access.plateIndex, restored.plates)
    setActivePlateIndex(plateIndex)
    access.select(selectedKeys)
    return plateIndex
  }, [setSelectedKey, setActivePlateIndex, viewRef])

  const restoreHistoryState = useCallback((target: EditorState, view: EditorHistoryView | undefined) => {
    const replaced = stateRef.current
    const restored = cloneEditorState(target)
    const shownIndex = restoreView(restored, view)
    setState(restored)
    setRebuildToken((token) => token + 1)
    restoreTokenRef.current += 1
    setRestoreToken(restoreTokenRef.current)

    // Only the plate that is shown draws its own thumbnail again.
    const shownPlateId = restored.plates.find((plate) => plate.index === shownIndex)?.plateId
    const changed = platesWithChangedContent(replaced, restored).filter((plateId) => plateId !== shownPlateId)
    if (changed.length > 0) setStaleEmbeddedPlates?.((pending) => new Set([...pending, ...changed]))
  }, [restoreView, setRebuildToken, setStaleEmbeddedPlates, setState, stateRef])

  // Apply one history entry, returning the inverse entry for the opposite stack.
  const applyHistoryEntry = useCallback((entry: EditorHistoryEntry): EditorHistoryEntry => {
    const inverse: EditorHistoryEntry = { state: null, sliceConfig: null }
    if (entry.state) {
      const current = stateRef.current
      inverse.state = current ? cloneEditorState(current) : null
      if (current) Object.assign(inverse, viewOf(current))
      restoreHistoryState(entry.state, entry.view)
    }
    if (entry.sliceConfig) {
      inverse.sliceConfig = configSnapshotRef.current ?? null
      restoreConfigRef.current?.(entry.sliceConfig)
    }
    return inverse
  }, [restoreHistoryState, stateRef, viewOf])

  const undo = useCallback(() => {
    if (modelRef.current!.undo(applyHistoryEntry)) syncFlags()
  }, [applyHistoryEntry, syncFlags])

  const redo = useCallback(() => {
    if (modelRef.current!.redo(applyHistoryEntry)) syncFlags()
  }, [applyHistoryEntry, syncFlags])
  const undoRef = useRef(undo)
  undoRef.current = undo
  const redoRef = useRef(redo)
  redoRef.current = redo

  const captureSavePoint = useCallback((): EditorSavePoint => {
    // A later edit of the same run would fold into the step before this point and look saved.
    endMaterialEditBurst()
    lastRunRef.current = null
    return { ...modelRef.current!.savePoint(), retargetSignature: retargetSignatureRef.current }
  }, [endMaterialEditBurst])

  const markSaved = useCallback((point: EditorSavePoint) => {
    const model = modelRef.current!
    const changedSince = model.revision !== point.revision
    model.markSaved(point)
    // The save baked exactly this target, so it becomes the new baseline: Save greys until the
    // target genuinely changes again (see the retarget-signature block above). A target that only
    // finished resolving meanwhile, without any edit, is the one the save wrote.
    setRetargetBaseline(changedSince ? point.retargetSignature : retargetSignatureRef.current)
    syncFlags()
  }, [syncFlags])

  // The settings panel calls the controller's setters directly; wrap the ones that change the
  // saved project so each records an undo checkpoint first, routing settings edits through the
  // same undo/redo as scene edits (Ctrl+Z / the toolbar buttons).
  //
  // Every wrapped setter here must correspond to ONE user gesture. The printer picks arrive as
  // the controller's combined `selectPrinter`/`selectPrinterModel` actions for exactly that
  // reason: wrapping the underlying id/mode setters separately would record a frame each and
  // take two undos to reverse one pick.
  //
  // Changing the printer target also re-derives state the editor owns: the scene queries are
  // keyed on the target model, so each plate's bed and unprintable zones are rewritten when the
  // new target's scenes arrive (see the resync effect in EditorView). That rewrite is NOT
  // recorded, and must not be, it is derived, so undoing back to the previous target restores
  // the previous bed on its own from the cached scene.
  const sliceConfigForPanel = useMemo<SliceSettingsController | undefined>(() => {
    if (!sliceConfig) return undefined
    return {
      ...sliceConfig,
      // Printer target. A model switch re-resolves the process and filament presets, so the
      // snapshot these record deliberately spans the whole slice config, not just the target.
      selectPrinter: (printer) => { recordSliceConfigHistory(); sliceConfig.selectPrinter(printer) },
      selectPrinterModel: (model) => { recordSliceConfigHistory(); sliceConfig.selectPrinterModel(model) },
      selectPrinterProfile: (profileId) => { recordSliceConfigHistory(); sliceConfig.selectPrinterProfile(profileId) },
      setSelectedSlicerTargetId: (value) => { recordSliceConfigHistory(); sliceConfig.setSelectedSlicerTargetId(value) },
      setNozzleDiameter: (value) => { recordSliceConfigHistory(); sliceConfig.setNozzleDiameter(value) },
      setNozzleFlow: (extruderId, flow) => { recordSliceConfigHistory(); sliceConfig.setNozzleFlow(extruderId, flow) },
      materialNozzleSizes: sliceConfig.materialNozzleSizes && {
        ...sliceConfig.materialNozzleSizes,
        setMixed: (mixed) => { recordSliceConfigHistory(); sliceConfig.materialNozzleSizes?.setMixed(mixed) },
        setSize: (id, size) => { recordSliceConfigHistory(); sliceConfig.materialNozzleSizes?.setSize(id, size) }
      },
      // A new material goes before the mixes, so what parts and height ranges say about a mix moves on.
      onAddFilament: (choice) => {
        const added = Array.isArray(choice) ? choice.length : 1
        const positions = positionsAfterAdding(sliceConfig.projectFilaments, added)
        if (positions && stateRef.current) {
          recordCombinedHistory()
          const next = reorderEditorMaterials(stateRef.current, positions)
          stateRef.current = next
          setState(next)
        } else {
          recordSliceConfigHistory()
        }
        sliceConfig.onAddFilament(choice)
      },
      onSyncFilaments: (entries) => {
        sliceConfig.onSyncFilaments(entries, recordSliceConfigHistory)
      },
      onUpsertMixedFilament: (choice) => {
        recordSliceConfigHistory()
        sliceConfig.onUpsertMixedFilament(choice)
      },
      onReplaceWithMixedFilament: (choice, replacedMaterialId, beforeCommit) => {
        const ids = sliceConfig.projectFilaments.map((filament) => filament.projectFilamentId)
        sliceConfig.onReplaceWithMixedFilament(choice, replacedMaterialId, (mixId) => {
          // One checkpoint for the new mix, the removed material and the scene that used it.
          recordCombinedHistory()
          if (stateRef.current) {
            const next = replaceEditorMaterial(stateRef.current, [...ids, mixId], replacedMaterialId, mixId)
            stateRef.current = next
            setState(next)
            setRebuildToken((token) => token + 1)
          }
          beforeCommit?.(mixId)
        })
      },
      filamentInUse: (projectFilamentId: number) => usedFilamentIds.has(projectFilamentId),
      filamentRemovalNeedsReplacement: (projectFilamentId: number) =>
        usedFilamentIds.has(projectFilamentId) || (unverifiedFilamentIds?.has(projectFilamentId) ?? false),
      filamentSupportOnly: (projectFilamentId: number) => supportOnlyFilamentIds.has(projectFilamentId),
      onRemoveFilament: (projectFilamentId: number, replacementId?: number) => {
        const ids = sliceConfig.projectFilaments.map((filament) => filament.projectFilamentId)
        if (ids.length <= 1 || !ids.includes(projectFilamentId)) return
        if (replacementId !== undefined && (replacementId === projectFilamentId || !ids.includes(replacementId))) return
        if ((usedFilamentIds.has(projectFilamentId) || unverifiedFilamentIds?.has(projectFilamentId)) && replacementId === undefined) return

        sliceConfig.onRemoveFilament(projectFilamentId, replacementId, () => {
          recordCombinedHistory()
          if (stateRef.current) {
            // Unused deletion still shifts surviving positional settings. Its fallback is never
            // applied to a known use, because the guard above requires an explicit choice for those.
            const resolvedReplacement = replacementId ?? ids.find((id) => id !== projectFilamentId)!
            const next = replaceEditorMaterial(stateRef.current, ids, projectFilamentId, resolvedReplacement)
            stateRef.current = next
            setState(next)
            setRebuildToken((token) => token + 1)
          }
        })
      },
      // A reorder is one drop gesture, one checkpoint, one Ctrl+Z. The snapshot's sessionSlots
      // carry the order, so undo restores the pre-drag list (and the filament-INDEX overrides,
      // which live in the same snapshot).
      // Parts and height ranges name materials by position, so the scene changes in the same step.
      onReorderFilament: (fromIndex: number, insertAt: number) => {
        sliceConfig.onReorderFilament(fromIndex, insertAt, (remap) => {
          if (!stateRef.current) {
            recordSliceConfigHistory()
            return
          }
          recordCombinedHistory()
          const next = reorderEditorMaterials(stateRef.current, remap)
          stateRef.current = next
          setState(next)
        })
      },
      // The plate type feeds the plates' `plateType` (written as `curr_bed_type`) into the saved
      // 3MF and is part of the config snapshot, so it undoes like the rest of the target.
      setPlateType: (value) => { recordSliceConfigHistory(); sliceConfig.setPlateType(value) },
      // Material profile/colour edits feed `desiredFilaments` into the saved 3MF, so they count as
      // unsaved changes. They are applied through the controller's own picker Modal rather than
      // this wrapper (see materialEditListenerRef), so a checkpoint recorded here would capture
      // the wrong moment, they only flip the sticky dirty flag for the Save button.
      handleMaterialOptionChange: (projectFilamentId, option) => { recordMaterialEdit(); sliceConfig.handleMaterialOptionChange(projectFilamentId, option) },
      setFilamentColors: (value) => { recordMaterialEdit(); sliceConfig.setFilamentColors(value) },
      setFilamentToolheadIds: (value) => { recordMaterialEdit(); sliceConfig.setFilamentToolheadIds(value) }
    }
  }, [sliceConfig, recordSliceConfigHistory, recordMaterialEdit, usedFilamentIds, unverifiedFilamentIds, supportOnlyFilamentIds, recordCombinedHistory, stateRef, setState, setRebuildToken])

  return {
    dirtyRef,
    captureSavePoint,
    markSaved,
    rebaseFilamentSources,
    hasUnsavedChanges,
    revision,
    projectRevisionRef,
    noteProjectChange,
    canUndo,
    canRedo,
    undo,
    redo,
    undoRef,
    redoRef,
    recordHistory,
    applyInRun,
    recordHistoryRef,
    restoreToken,
    restoreTokenRef,
    recordCombinedHistory,
    recordSliceConfigHistory,
    sliceConfigForPanel
  }
}

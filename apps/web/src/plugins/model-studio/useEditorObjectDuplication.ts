/**
 * Owns linked and independent object-copy actions in the editor. EditorView owns history, plate
 * synchronization, and the prompt host; this hook keeps copy identity, placement, and import
 * re-homing together. A pending clone passes its mesh source to the staging controller because
 * React may not have committed the clone to the live plate when staging begins.
 */
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { toast } from '../../lib/toast'
import type { usePromptDialog } from '../../components/PromptDialogProvider'
import { assertAddedPartLimit } from './lib/addedPartLimit'
import { addedPartHostId, duplicateInstance, effectiveAddedParts, findFreePlatePosition, instanceLinkageKey,
  makeInstanceIndependent, placeInstanceAt, type EditorInstance, type EditorPlate, type EditorState } from './lib/editorModel'
import type { createEditorIndependentCopyImports, ProcessOverrideCopy } from './lib/editorIndependentCopyImports'
import { promptForCopyCount } from './lib/copyCountPrompt'
import { tr } from '../../localization/i18n'

interface ObjectDuplicationOptions {
  activePlateIndex: number
  state: EditorState | null
  stateRef: { current: EditorState | null }
  selectionFor: (key: string) => string[]
  updatePlates: (
    updater: (plates: EditorPlate[]) => EditorPlate[], kind?: 'structure', options?: { recordHistory?: boolean }
  ) => void
  selectExclusive: (key: string | null) => void
  independentCopyImports: ReturnType<typeof createEditorIndependentCopyImports>
  promptText: ReturnType<typeof usePromptDialog>['promptText']
  recordHistoryRef: { current: (() => void) | null }
  refreshAddedPartMeshes: () => void
  regenerateThumbnailRef: { current: (() => void) | null }
  setState: Dispatch<SetStateAction<EditorState | null>>
}

/** Return Duplicate, Clone, and Make independent actions for the current editor session. */
export function useEditorObjectDuplication(options: ObjectDuplicationOptions) {
  const {
    activePlateIndex, state, stateRef, selectionFor, updatePlates, selectExclusive,
    independentCopyImports, promptText, recordHistoryRef, refreshAddedPartMeshes,
    regenerateThumbnailRef, setState
  } = options
  const pendingMeshRestagesRef = useRef<Map<string, EditorState>>(new Map())

  useEffect(() => {
    for (const [key, sourceState] of pendingMeshRestagesRef.current) {
      if (state === sourceState) continue
      pendingMeshRestagesRef.current.delete(key)
      const live = state?.plates.some((plate) => plate.instances.some((instance) => instance.key === key))
      if (live) void independentCopyImports.restageMesh(key)
    }
  }, [independentCopyImports, state])

  /** Whether the project can hold independent copies of these objects. Says why not. */
  const hasRoomForCopies = useCallback((keys: readonly string[], copies: number): boolean => {
    const current = stateRef.current
    const instances = current?.plates.flatMap((plate) => plate.instances) ?? []
    const changes = instances.filter((instance) => keys.includes(instance.key)).map((instance) => ({
      hostId: null, count: copies * effectiveAddedParts(current, instance).length
    }))
    try {
      if (current) assertAddedPartLimit(current, changes)
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  }, [stateRef])

  /**
   * Give one copy an object and added volumes of its own, in place. Returns whose settings it takes:
   * the caller copies them for every new object in one change.
   */
  const detachInstance = useCallback((state: EditorState, instance: EditorInstance): ProcessOverrideCopy[] => {
    // A fresh import's identity lives in replacedObjectId, not objectId (which is 0).
    const sourceObjectId = addedPartHostId(instance)
    makeInstanceIndependent(state, instance)
    const cloneObjectId = addedPartHostId(instance)
    if (cloneObjectId == null) return []
    independentCopyImports.separateVolumes(cloneObjectId)
    return sourceObjectId == null ? [] : [{ sourceObjectId, cloneObjectId }]
  }, [independentCopyImports])

  /** Duplicate the current object selection as linked instances or independent objects. */
  const handleDuplicate = useCallback((key: string, independent = false, copies = 1) => {
    const keys = selectionFor(key)
    if (independent && !hasRoomForCopies(keys, copies)) return
    const state = stateRef.current
    const activePlate = state?.plates.find((plate) => plate.index === activePlateIndex)
    if (!state || !activePlate) return
    recordHistoryRef.current?.()

    // Made here rather than in the updater below, which React may run while it renders: giving a copy
    // its own settings changes another component.
    const clones: EditorInstance[] = []
    const settingsCopies: ProcessOverrideCopy[] = []
    for (const target of keys) {
      const source = activePlate.instances.find((entry) => entry.key === target)
      if (!source) continue
      for (let copy = 0; copy < copies; copy += 1) {
        const clone = duplicateInstance(source)
        if (independent) settingsCopies.push(...detachInstance(state, clone))
        // The clone is not on the live plate yet. Its mesh starts staging only after React commits
        // it; a clone removed before that commit has nothing to re-home.
        if (independent && clone.source.kind === 'import') pendingMeshRestagesRef.current.set(clone.key, state)
        // Search against the plate with earlier copies, so a batch does not stack them.
        const spot = findFreePlatePosition({ ...activePlate, instances: [...activePlate.instances, ...clones] })
        placeInstanceAt(clone, spot.x, spot.y)
        clones.push(clone)
      }
    }
    independentCopyImports.copyProcessOverrides(settingsCopies)
    updatePlates((plates) => plates.map((plate) => (
      plate.index === activePlateIndex ? { ...plate, instances: [...plate.instances, ...clones] } : plate
    )), 'structure', { recordHistory: false })
    const lastClone = clones.at(-1)
    if (lastClone) selectExclusive(lastClone.key)
  }, [activePlateIndex, detachInstance, hasRoomForCopies, independentCopyImports, recordHistoryRef, selectExclusive, selectionFor, stateRef, updatePlates])

  /** Prompt for BambuStudio's independent Clone count, then make that many copies. */
  const handleCloneWithCount = useCallback(async (key: string) => {
    const count = await promptForCopyCount(promptText)
    if (count !== null) handleDuplicate(key, true, count)
  }, [handleDuplicate, promptText])

  /** Count placed instances that still share this object's editable identity. */
  const linkedCopyCountFor = useCallback((key: string): number => {
    const instances = stateRef.current?.plates.flatMap((plate) => plate.instances) ?? []
    const instance = instances.find((entry) => entry.key === key)
    if (!instance) return 1
    const identity = instanceLinkageKey(instance)
    if (identity == null) return 1
    return instances.filter((entry) => instanceLinkageKey(entry) === identity).length
  }, [stateRef])

  /**
   * Split copies off into objects of their own and start re-staging what they no longer share.
   * Mutates `state` in place; the caller records the undo checkpoint and commits the state.
   */
  const unlinkInstances = useCallback((state: EditorState, instances: readonly EditorInstance[]) => {
    independentCopyImports.copyProcessOverrides(instances.flatMap((instance) => detachInstance(state, instance)))
    for (const instance of instances) void independentCopyImports.restageMesh(instance.key)
  }, [detachInstance, independentCopyImports])

  /** Repaint and commit after one or more copies were unlinked in place. */
  const commitUnlinked = useCallback(() => {
    refreshAddedPartMeshes()
    regenerateThumbnailRef.current?.()
    setState((current) => current ? { ...current } : current)
  }, [refreshAddedPartMeshes, regenerateThumbnailRef, setState])

  /** Unlink a placed copy while retaining its current scene edits and geometry. */
  const handleMakeIndependent = useCallback((key: string) => {
    const state = stateRef.current
    const instance = state?.plates.flatMap((plate) => plate.instances).find((entry) => entry.key === key)
    if (!state || !instance) return
    const identity = instanceLinkageKey(instance)
    const shared = state.plates.flatMap((plate) => plate.instances)
      .filter((entry) => instanceLinkageKey(entry) === identity)
    if (identity == null || shared.length < 2) {
      toast.error(tr('editor.copies.already-independent'))
      return
    }
    if (!hasRoomForCopies([key], 1)) return
    recordHistoryRef.current?.()
    unlinkInstances(state, [instance])
    commitUnlinked()
    toast.success(tr('editor.copies.now-independent'))
  }, [commitUnlinked, hasRoomForCopies, recordHistoryRef, stateRef, unlinkInstances])

  /**
   * Make every copy in `keys` except the first an independent object, as one undo step.
   *
   * The fix the by-object linked-copy warning offers: the engine merges linked copies into one
   * print object (see `lib/editorByObjectLinkedCopies.ts`), so giving each copy its own object is
   * what lets it print by object. The first copy stays the original, keeping its links elsewhere.
   */
  const handleMakeCopiesIndependent = useCallback((keys: readonly string[]) => {
    const state = stateRef.current
    if (!state) return
    const instances = state.plates.flatMap((plate) => plate.instances)
    const targets = keys.slice(1)
      .map((key) => instances.find((entry) => entry.key === key))
      .filter((entry): entry is EditorInstance => entry != null)
    if (targets.length === 0 || !hasRoomForCopies(targets.map((instance) => instance.key), 1)) return

    recordHistoryRef.current?.()
    unlinkInstances(state, targets)
    commitUnlinked()

    toast.success(tr('editor.copies.made-independent', { count: targets.length }))
  }, [commitUnlinked, hasRoomForCopies, recordHistoryRef, stateRef, unlinkInstances])

  return { handleDuplicate, handleCloneWithCount, linkedCopyCountFor, handleMakeIndependent, handleMakeCopiesIndependent }
}

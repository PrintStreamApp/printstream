/**
 * Owns the two actions that bring geometry together: Assemble, which makes selected objects the parts
 * of one object, and Merge into Single Part, which joins selected parts into one mesh. They share one
 * cancellable run, shown in a toast because neither has a panel.
 */
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type * as THREE from 'three'
import { toast } from '../../lib/toast'
import { afterNextPaint } from '../../lib/afterNextPaint'
import { joinSentences, tr } from '../../localization/i18n'
import type { createEditorIndependentCopyImports } from './lib/editorIndependentCopyImports'
import type { EditorImportStore } from './lib/editorImportStore'
import { addedPartHostId, type EditorInstance, type EditorState } from './lib/editorModel'
import { assembleObjects } from './lib/editorObjectAssembly'
import { canMergeParts, isPrintedMember, planPartMerge } from './lib/editorPartMerge'
import { stageVolumeList, writeVolumeList } from './lib/objectVolumes'
import type { FilamentResolver } from './lib/paintSources'
import { showRunProgressToast } from './lib/runProgressToast'
import type { PartMember } from './lib/selectionModel'
import { useCancellableRun } from './useCancellableRun'

interface PartGroupingOptions {
  activePlateIndex: number
  stateRef: { current: EditorState | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  selectedKeyRef: { current: string | null }
  allSelectedKeysRef: { current: () => string[] }
  importStore: EditorImportStore
  resolveFilamentIdRef: { readonly current: FilamentResolver }
  processOverrides: Pick<ReturnType<typeof createEditorIndependentCopyImports>, 'joinProcessOverrides'>
  projectRevisionRef: MutableRefObject<number>
  recordHistory: () => void
  /** Show a new state whose geometry changed. */
  publishGeometry: (next: EditorState) => void
  selectExclusive: (key: string | null) => void
  /** Select the parts just made, as clicking them would (`useEditorSelectionSession`). */
  selectNewParts: (instanceKey: string, objectId: number, partKeys: readonly string[]) => void
  setImporting: Dispatch<SetStateAction<boolean>>
}

/** Return Assemble and Merge into Single Part, with the check that offers the second one. */
export function useEditorPartGrouping(options: PartGroupingOptions) {
  const {
    activePlateIndex, stateRef, groupByKeyRef, selectedKeyRef, allSelectedKeysRef, importStore, resolveFilamentIdRef,
    processOverrides, projectRevisionRef, recordHistory, publishGeometry, selectExclusive, selectNewParts, setImporting
  } = options
  // Neither action has a panel to leave, so only Cancel and closing the editor stop it.
  const { start, cancel } = useCancellableRun(true, projectRevisionRef)

  /** Make the selected objects the parts of one new object, as one undo step. */
  const handleAssembleSelection = useCallback(() => start(async (run) => {
    const keys = allSelectedKeysRef.current()
    if (keys.length < 2) return

    setImporting(true)
    const notice = showRunProgressToast(tr('editor.objects.assembling'), cancel)
    try {
      await afterNextPaint()
      const result = await assembleObjects({
        keys,
        plateIndex: activePlateIndex,
        stateRef,
        groups: groupByKeyRef.current,
        importStore,
        resolveFilamentId: resolveFilamentIdRef.current,
        recordHistory: () => {
          run.assertCurrent()
          recordHistory()
        }
      })
      if (!result) return

      processOverrides.joinProcessOverrides([
        { targetId: addedPartHostId(result.instance)!, sourceIds: result.sourceObjectIds, own: {} }
      ])
      publishGeometry(result.state)
      selectExclusive(result.instance.key)
      toast.success(tr('editor.objects.assembled', { count: result.count }))
    } finally {
      notice.close()
      setImporting(false)
    }
  }, (error) => {
    toast.error(error instanceof Error ? error.message : tr('editor.objects.assemble-failed'))
  }), [activePlateIndex, allSelectedKeysRef, cancel, groupByKeyRef, importStore, processOverrides, publishGeometry,
    recordHistory, resolveFilamentIdRef, selectExclusive, setImporting, start, stateRef])

  /** The copy of the object the user is working on: the selected one, else the first on the plate. */
  const findSource = useCallback((objectId: number): EditorInstance | undefined => {
    const copies = stateRef.current?.plates.find((plate) => plate.index === activePlateIndex)
      ?.instances.filter((instance) => addedPartHostId(instance) === objectId) ?? []
    return copies.find((instance) => instance.key === selectedKeyRef.current) ?? copies[0]
  }, [activePlateIndex, selectedKeyRef, stateRef])

  const partSelectionMergeable = useCallback((objectId: number, members: readonly PartMember[]) =>
    canMergeParts(stateRef.current, findSource(objectId), members), [findSource, stateRef])

  /** Whether any of the selected parts prints, which is what splitting them needs. */
  const partSelectionPrinted = useCallback((objectId: number, members: readonly PartMember[]) => {
    const state = stateRef.current
    const owner = findSource(objectId)
    return Boolean(state && owner && members.some((member) => isPrintedMember(state, owner, member)))
  }, [findSource, stateRef])

  /** Join the selected parts of one object into one part, as one undo step. */
  const handleMergeParts = useCallback((objectId: number, members: readonly PartMember[]) => start(async (run) => {
    const state = stateRef.current
    const instance = findSource(objectId)
    const group = instance ? groupByKeyRef.current.get(instance.key) : undefined
    if (!state || !instance || !group || !canMergeParts(state, instance, members)) return

    setImporting(true)
    const notice = showRunProgressToast(tr('editor.part-merge.merging'), cancel)
    try {
      await afterNextPaint()
      const plan = await planPartMerge(state, instance, group, members, resolveFilamentIdRef.current, { ...run, onProgress: notice.report })
      if (!plan) throw new Error(tr('editor.part-merge.failed'))
      const importIds = await stageVolumeList(importStore, state, instance, plan.entries)
      // Painting changes in place, so comparing states alone would miss an edit made meanwhile.
      run.assertCurrent()
      if (stateRef.current !== state) return

      recordHistory()
      const written = writeVolumeList(state, instance, plan.entries, importIds)
      publishGeometry(written.state)
      selectNewParts(instance.key, objectId, [written.created[0]!.key])
      toast.success(joinSentences([
        tr('editor.part-merge.done', { count: plan.count }),
        plan.coarsened && tr('editor.paint.carried-coarser')
      ]))
    } finally {
      notice.close()
      setImporting(false)
    }
  }, (error) => {
    toast.error(error instanceof Error ? error.message : tr('editor.part-merge.failed'))
  }), [cancel, findSource, groupByKeyRef, importStore, publishGeometry, recordHistory, resolveFilamentIdRef,
    setImporting, selectNewParts, start, stateRef])

  return { handleAssembleSelection, partSelectionMergeable, handleMergeParts, partSelectionPrinted, findPartOwner: findSource }
}

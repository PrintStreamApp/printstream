/**
 * Owns Split to objects and Split to parts for one editor session: staging, the single undo step and
 * the messages. `lib/editorShellSplit.ts` decides what each makes. A staged result applies only
 * while the source state is still current, so a late response cannot revive a deleted object.
 */
import { joinSentences, tr } from '../../localization/i18n'
import type { PartMember } from './lib/selectionModel'
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import * as THREE from 'three'
import { toast } from '../../lib/toast'
import type { createEditorIndependentCopyImports } from './lib/editorIndependentCopyImports'
import { discardedHelperVolumeNotice } from './lib/editorGeometryActionMessages'
import type { EditorImportStore } from './lib/editorImportStore'
import { addedPartHostId, type EditorInstance, type EditorState } from './lib/editorModel'
import { planSplitToObjects, planSplitToParts, stageObjectPieces, writeObjectPieces } from './lib/editorShellSplit'
import { stageVolumeList, writeVolumeList } from './lib/objectVolumes'
import type { FilamentResolver } from './lib/paintSources'

interface ShellSplitOptions {
  activePlateIndex: number
  stateRef: MutableRefObject<EditorState | null>
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  importStore: EditorImportStore
  /** Read when an action runs, because the project's materials change under the editor. */
  resolveFilamentIdRef: { readonly current: FilamentResolver }
  processOverrides: Pick<ReturnType<typeof createEditorIndependentCopyImports>, 'joinProcessOverrides'>
  recordHistory: () => void
  /** Show a new state whose geometry changed. */
  publishGeometry: (next: EditorState) => void
  selectExclusive: (key: string | null) => void
  setImporting: Dispatch<SetStateAction<boolean>>
}

/** Return the two Split actions, bound to the current plate and live scene. */
export function useEditorShellSplit(options: ShellSplitOptions) {
  const {
    activePlateIndex, stateRef, groupByKeyRef, importStore, resolveFilamentIdRef, processOverrides,
    recordHistory, publishGeometry, selectExclusive, setImporting
  } = options

  /** Run one split of the object with `key`, unless it is gone from the plate or the screen. */
  const runSplit = useCallback(async (
    key: string,
    failure: string,
    split: (source: { state: EditorState; instance: EditorInstance; group: THREE.Group; isCurrent: () => boolean }) => Promise<void>
  ) => {
    const state = stateRef.current
    const instance = state?.plates.find((entry) => entry.index === activePlateIndex)
      ?.instances.find((entry) => entry.key === key)
    const group = groupByKeyRef.current.get(key)
    if (!state || !instance || !group) return

    setImporting(true)
    try {
      await split({
        state, instance, group,
        isCurrent: () => stateRef.current === state && groupByKeyRef.current.get(key) === group
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : failure)
    } finally {
      setImporting(false)
    }
  }, [activePlateIndex, groupByKeyRef, setImporting, stateRef])

  /** Give each part, or each loose piece of a single part, an object of its own. */
  const handleSplitToObjects = useCallback((key: string) => runSplit(key, tr('editor.split.failed'), async (source) => {
    const { state, instance, group, isCurrent } = source
    const { pieces, discardedHelpers } = planSplitToObjects(state, instance, group, resolveFilamentIdRef.current)
    const staged = await stageObjectPieces(importStore, pieces)
    if (!isCurrent()) return

    recordHistory()
    const written = writeObjectPieces(state, instance, pieces, staged, importStore.meshUrl)
    const sourceId = addedPartHostId(instance)
    processOverrides.joinProcessOverrides(written.objectIds.map((targetId, index) => ({
      targetId,
      sourceIds: sourceId == null ? [] : [sourceId],
      own: pieces[index]!.settings
    })))
    publishGeometry(written.state)
    selectExclusive(written.instances[0]?.key ?? null)
    toast.success(joinSentences([
      tr('editor.split.into-objects', { name: instance.name, count: pieces.length }),
      discardedHelperVolumeNotice(discardedHelpers)
    ]))
  }), [importStore, processOverrides, publishGeometry, recordHistory, resolveFilamentIdRef, runSplit, selectExclusive])

  /** Take the object's parts, or only the chosen ones, apart into more parts of the same object. */
  const handleSplitToParts = useCallback((key: string, chosen?: readonly PartMember[]) => runSplit(key, tr('editor.split.parts-failed'), async (source) => {
    const { state, instance, group, isCurrent } = source
    const { entries, printedCount } = planSplitToParts(state, instance, group, chosen)
    const importIds = await stageVolumeList(importStore, state, instance, entries)
    if (!isCurrent()) return

    recordHistory()
    publishGeometry(writeVolumeList(state, instance, entries, importIds).state)
    selectExclusive(instance.key)
    toast.success(tr('editor.split.into-parts', { name: instance.name, count: printedCount }))
  }), [importStore, publishGeometry, recordHistory, runSplit, selectExclusive])

  return { handleSplitToObjects, handleSplitToParts }
}

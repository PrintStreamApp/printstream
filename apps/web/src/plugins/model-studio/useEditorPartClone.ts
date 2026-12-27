/**
 * Owns Clone for a part selection: the number of copies, a staged mesh for each, and one undo step.
 * `lib/clonePart.ts` decides what a copy takes from its source.
 */
import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type * as THREE from 'three'
import type { usePromptDialog } from '../../components/PromptDialogProvider'
import { toast } from '../../lib/toast'
import { tr } from '../../localization/i18n'
import { assertAddedPartLimit } from './lib/addedPartLimit'
import { stageAddedPartGeometry } from './lib/addedParts'
import { addPartCopies, partCopyStep, readPartCopies } from './lib/clonePart'
import { promptForCopyCount } from './lib/copyCountPrompt'
import type { EditorImportStore } from './lib/editorImportStore'
import { addedPartHostId, effectiveAddedParts, type EditorState } from './lib/editorModel'
import { inBatches } from './lib/inBatches'
import type { PartMember } from './lib/selectionModel'

interface PartCloneOptions {
  activePlateIndex: number
  stateRef: { current: EditorState | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  selectedKeyRef: { current: string | null }
  importStore: EditorImportStore
  promptText: ReturnType<typeof usePromptDialog>['promptText']
  recordHistory: () => void
  setState: Dispatch<SetStateAction<EditorState | null>>
  setImporting: Dispatch<SetStateAction<boolean>>
  /** Select the parts just made, as clicking them would (`useEditorSelectionSession`). */
  selectNewParts: (instanceKey: string, objectId: number, partKeys: readonly string[]) => void
  refreshAddedPartMeshes: () => void
  regenerateThumbnailRef: { current: (() => void) | null }
}

/** Return the action that copies the selected parts inside their object. */
export function useEditorPartClone(options: PartCloneOptions) {
  const {
    activePlateIndex, stateRef, groupByKeyRef, selectedKeyRef, importStore, promptText, recordHistory,
    setState, setImporting, selectNewParts, refreshAddedPartMeshes, regenerateThumbnailRef
  } = options

  return useCallback(async (objectId: number, members: readonly PartMember[]) => {
    const count = await promptForCopyCount(promptText)
    const state = stateRef.current
    const placed = state?.plates.find((plate) => plate.index === activePlateIndex)
      ?.instances.filter((entry) => addedPartHostId(entry) === objectId) ?? []
    const instance = placed.find((entry) => entry.key === selectedKeyRef.current) ?? placed[0]
    const group = instance ? groupByKeyRef.current.get(instance.key) : undefined
    if (count === null || !state || !instance || !group) return

    const sources = readPartCopies(state, instance, group, members)
    const step = partCopyStep(group, members)
    if (sources.length === 0) return

    const { length: existing } = effectiveAddedParts(state, instance)
    try {
      assertAddedPartLimit(state, [{ hostId: objectId, count: existing + count * sources.length }])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return
    }

    // Every copy needs a mesh of its own, because painting is saved against the mesh.
    setImporting(true)
    let copies: Parameters<typeof addPartCopies>[2]
    try {
      const wanted = Array.from({ length: count }, (_unused, copy) => sources.map((source) => ({
        source,
        offset: step.clone().multiplyScalar(copy + 1)
      }))).flat()
      copies = await inBatches(wanted, async (copy) => {
        const { soup, name } = copy.source.part
        return { ...copy, importId: (await stageAddedPartGeometry(importStore, { kind: 'soup', soup, name }, 0)).importId }
      })
    } catch (error) {
      console.warn('[editor] could not stage a copy of a part', error)
      toast.error(tr('editor.part-clone.failed'))
      return
    } finally {
      setImporting(false)
    }
    // Something else changed the project meanwhile, so these copies describe a part that is gone.
    if (stateRef.current !== state) return

    recordHistory()
    const added = addPartCopies(state, objectId, copies)
    setState((current) => current ? { ...current } : current)
    refreshAddedPartMeshes()
    selectNewParts(instance.key, objectId, added.map((part) => part.key))
    regenerateThumbnailRef.current?.()
  }, [activePlateIndex, groupByKeyRef, importStore, promptText, recordHistory, refreshAddedPartMeshes,
    regenerateThumbnailRef, selectedKeyRef, setImporting, selectNewParts, setState, stateRef])
}

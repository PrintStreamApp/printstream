/**
 * Owns "Split into new object" for a part selection: the availability check, the copy of an unsaved
 * import, and the single undo step. `lib/splitPartsToObject.ts` decides what each object keeps.
 */
import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type * as THREE from 'three'
import { toast } from '../../lib/toast'
import { tr } from '../../localization/i18n'
import type { createEditorIndependentCopyImports } from './lib/editorIndependentCopyImports'
import type { EditorImportStore } from './lib/editorImportStore'
import { addedPartHostId, type EditorInstance, type EditorState } from './lib/editorModel'
import { restageInstanceImport } from './lib/importRestaging'
import { measurePartSplit } from './lib/partSplitGeometry'
import type { PartMember } from './lib/selectionModel'
import { canSplitPartsToObject, splitPartsToObject } from './lib/splitPartsToObject'

interface PartSplitOptions {
  activePlateIndex: number
  stateRef: { current: EditorState | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  selectedKeyRef: { current: string | null }
  importStore: EditorImportStore
  independentCopyImports: Pick<ReturnType<typeof createEditorIndependentCopyImports>, 'copyProcessOverrides'>
  recordHistory: () => void
  setState: Dispatch<SetStateAction<EditorState | null>>
  setImporting: Dispatch<SetStateAction<boolean>>
  setRebuildToken: Dispatch<SetStateAction<number>>
  selectExclusive: (key: string | null) => void
  refreshAddedPartMeshes: () => void
  regenerateThumbnailRef: { current: (() => void) | null }
}

/** Return the split action and the check that decides whether the menu offers it. */
export function useEditorPartSplit(options: PartSplitOptions) {
  const {
    activePlateIndex, stateRef, groupByKeyRef, selectedKeyRef, importStore, independentCopyImports,
    recordHistory, setState, setImporting, setRebuildToken, selectExclusive,
    refreshAddedPartMeshes, regenerateThumbnailRef
  } = options

  /** The copy of the object the user is working on: the selected one, else the first on the plate. */
  const findSource = useCallback((objectId: number): EditorInstance | undefined => {
    const copies = stateRef.current?.plates.find((plate) => plate.index === activePlateIndex)
      ?.instances.filter((instance) => addedPartHostId(instance) === objectId) ?? []
    return copies.find((instance) => instance.key === selectedKeyRef.current) ?? copies[0]
  }, [activePlateIndex, selectedKeyRef, stateRef])

  const partSelectionSplittable = useCallback((objectId: number, members: readonly PartMember[]) =>
    canSplitPartsToObject(stateRef.current, findSource(objectId), members), [findSource, stateRef])

  /** Move the selected parts into a new object that stands where they already are. */
  const handleSplitParts = useCallback(async (objectId: number, members: readonly PartMember[]) => {
    const state = stateRef.current
    const instance = findSource(objectId)
    const group = instance ? groupByKeyRef.current.get(instance.key) : undefined
    if (!state || !instance || !group || !canSplitPartsToObject(state, instance, members)) return

    let importCopy: { importId: string; meshUrl: string } | undefined
    if (instance.source.kind === 'import') {
      // Staged BEFORE anything changes: two objects sharing one import would save each other's
      // removed parts, so the split may not exist until the new object has an import of its own.
      setImporting(true)
      try {
        const importId = await restageInstanceImport(importStore, instance, state.removedParts?.[objectId])
        importCopy = { importId, meshUrl: importStore.meshUrl(importId) }
      } catch (error) {
        console.warn('[editor] could not copy an import to split its parts', error)
        toast.error(tr('editor.part-split.failed'))
        return
      } finally {
        setImporting(false)
      }
      if (stateRef.current !== state || groupByKeyRef.current.get(instance.key) !== group) return
    }

    recordHistory()
    const split = splitPartsToObject(state, {
      instance,
      members,
      groupName: tr('editor.part-split.new-object'),
      ...(importCopy ? { importCopy } : {}),
      ...measurePartSplit(group, members)
    })
    if (!split) return

    const newObjectId = addedPartHostId(split.instance)
    if (newObjectId != null) independentCopyImports.copyProcessOverrides([{ sourceObjectId: objectId, cloneObjectId: newObjectId }])
    stateRef.current = split.state
    setState(split.state)
    refreshAddedPartMeshes()
    selectExclusive(split.instance.key)
    setRebuildToken((token) => token + 1)
    regenerateThumbnailRef.current?.()
    toast.success(tr('editor.part-split.done', { name: split.instance.name }))
  }, [findSource, groupByKeyRef, importStore, independentCopyImports, recordHistory, refreshAddedPartMeshes,
    regenerateThumbnailRef, selectExclusive, setImporting, setRebuildToken, setState, stateRef])

  return { partSelectionSplittable, handleSplitParts }
}

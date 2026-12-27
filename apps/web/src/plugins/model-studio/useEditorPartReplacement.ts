/**
 * Owns Replace for an object of several parts: swapping one part for a file's mesh, and asking
 * before the whole object is swapped for one. A piece of a cut is refused, as BambuStudio does
 * (`can_replace_with_stl`), because its connectors and its other pieces belong to its shape. `lib/editorPartReplacement.ts` decides what changes;
 * an object of a single part is replaced as a whole by `lib/editorGeometryReplacement.ts`.
 */
import { useCallback, type MutableRefObject } from 'react'
import type * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import type { usePromptDialog } from '../../components/PromptDialogProvider'
import { toast } from '../../lib/toast'
import { joinSentences, tr } from '../../localization/i18n'
import { centredImportSoup } from './lib/addedParts'
import type { EditorImportStore } from './lib/editorImportStore'
import { addedPartHostId, type EditorInstance, type EditorState } from './lib/editorModel'
import { importedPartSource } from './lib/importedMeshSource'
import { commitPartReplacement, planPartReplacement, soleReplaceablePart } from './lib/editorPartReplacement'
import { objectVolumeMembers, stageVolumeList } from './lib/objectVolumes'
import type { FilamentResolver } from './lib/paintSources'
import type { PartMember } from './lib/selectionModel'
import { belongsToCut } from './lib/splitPartsToObject'
import { restLinkedInstancesOnBed } from './useEditorSimplify'

interface PartReplacementOptions {
  activePlateIndex: number
  stateRef: { current: EditorState | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  selectedKeyRef: { current: string | null }
  importStore: EditorImportStore
  resolveFilamentIdRef: { readonly current: FilamentResolver }
  projectRevisionRef: MutableRefObject<number>
  confirm: ReturnType<typeof usePromptDialog>['confirm']
  recordHistory: () => void
  publishGeometry: (next: EditorState) => void
  /** Select the parts just made, as clicking them would (`useEditorSelectionSession`). */
  selectNewParts: (instanceKey: string, objectId: number, partKeys: readonly string[]) => void
}

/** Return the part-level Replace and the decision an object-level one needs. */
export function useEditorPartReplacement(options: PartReplacementOptions) {
  const {
    activePlateIndex, stateRef, groupByKeyRef, selectedKeyRef, importStore, resolveFilamentIdRef, projectRevisionRef,
    confirm, recordHistory, publishGeometry, selectNewParts
  } = options

  const instancesOnPlate = useCallback((): EditorInstance[] =>
    stateRef.current?.plates.find((plate) => plate.index === activePlateIndex)?.instances ?? [], [activePlateIndex, stateRef])

  /** Swap one part's mesh for a staged model, as one undo step. False when nothing was changed. */
  const replacePart = useCallback(async (objectId: number, member: PartMember, staged: StagedImport): Promise<boolean> => {
    const state = stateRef.current
    const copies = instancesOnPlate().filter((entry) => addedPartHostId(entry) === objectId)
    const instance = copies.find((entry) => entry.key === selectedKeyRef.current) ?? copies[0]
    const group = instance ? groupByKeyRef.current.get(instance.key) : undefined
    if (!state || !instance || !group) return false
    if (belongsToCut(state, instance)) throw new Error(tr('editor.import.replace-cut'))
    if (staged.parts.length > 1) throw new Error(tr('editor.import.replace-part-several', { name: staged.name }))

    const revision = projectRevisionRef.current
    const { soup, centre } = await centredImportSoup(importStore, staged.importId)
    const mesh = { soup, source: importedPartSource(staged, centre) }
    const plan = await planPartReplacement(state, instance, group, member, mesh, resolveFilamentIdRef.current)
    if (!plan) throw new Error(tr('editor.import.replace-failed'))
    const importIds = await stageVolumeList(importStore, state, instance, plan.entries)
    if (projectRevisionRef.current !== revision || stateRef.current !== state) {
      throw new Error(tr('editor.import.replace-changed'))
    }

    recordHistory()
    const written = commitPartReplacement(state, instance, plan, importIds)
    publishGeometry(restLinkedInstancesOnBed(written.state, written.hostId, plan.printedSoup, plan.printedSoupBefore))
    selectNewParts(instance.key, objectId, [written.partKey])
    toast.success(joinSentences([
      tr('editor.import.replaced-part-with', { name: staged.name }),
      plan.coarsened && tr('editor.paint.carried-coarser')
    ]))
    return true
  }, [groupByKeyRef, importStore, instancesOnPlate, projectRevisionRef, publishGeometry, recordHistory,
    resolveFilamentIdRef, selectedKeyRef, selectNewParts, stateRef])

  /**
   * Settle what replacing an object means before its geometry goes. Returns true when the whole
   * object is to be replaced, and false when that is done here or was turned down.
   */
  const shouldReplaceWhole = useCallback(async (key: string, staged: StagedImport): Promise<boolean> => {
    const state = stateRef.current
    const instance = instancesOnPlate().find((entry) => entry.key === key)
    const group = groupByKeyRef.current.get(key)
    if (!state || !instance || !group) return true
    if (belongsToCut(state, instance)) throw new Error(tr('editor.import.replace-cut'))
    const partCount = objectVolumeMembers(state, instance).length
    if (partCount < 2) return true

    const sole = staged.parts.length === 1 ? soleReplaceablePart(state, instance, group) : null
    if (sole) {
      await replacePart(addedPartHostId(instance)!, sole, staged)
      return false
    }
    return confirm({
      title: tr('editor.import.replace-whole-title', { name: instance.name }),
      description: tr('editor.import.replace-whole', { count: partCount }),
      confirmLabel: tr('editor.import.replace-whole-confirm'),
      color: 'danger'
    })
  }, [confirm, groupByKeyRef, instancesOnPlate, replacePart, stateRef])

  return { replacePart, shouldReplaceWhole }
}

/**
 * Gives an independent copy imports of its own: its added volumes at once, its staged model by
 * staging it again after the synchronous clone. `EditorView` owns the plate mutation and history
 * checkpoint. This controller re-reads live state after each await so undo or deletion cannot attach
 * a late import to a removed copy.
 */
import { copyAddedPartPaint } from './addedPartPaint'
import type { EditorImportStore } from './editorImportStore'
import { addedPartHostId, type EditorInstance, type EditorState } from './editorModel'
import { joinedObjectProcessOverrides } from './editorObjectProcessSettings'
import { restageInstanceImport } from './importRestaging'

type EditorStateRef = { current: EditorState | null }

interface PerObjectSettings {
  value: Record<string, Record<string, string | string[]>>
  onChange: (next: Record<string, Record<string, string | string[]>>) => void
}

/** A new object, and the object whose settings it starts with. */
export interface ProcessOverrideCopy {
  sourceObjectId: number
  cloneObjectId: number
}

interface IndependentCopyImportsContext {
  stateRef: EditorStateRef
  importStore: EditorImportStore
  getPerObjectSettings: () => PerObjectSettings | null | undefined
  onImportsChanged: () => void
}

/**
 * Keep independent copies' process overrides and mesh imports separate from their sources.
 * A model that cannot be staged again is logged and keeps the source's import rather than losing its geometry.
 */
export function createEditorIndependentCopyImports(context: IndependentCopyImportsContext) {
  const { stateRef, importStore, getPerObjectSettings, onImportsChanged } = context

  /** Read the current instance again after asynchronous staging, never a captured plate snapshot. */
  function findInstance(key: string): EditorInstance | null {
    return stateRef.current?.plates.flatMap((plate) => plate.instances)
      .find((entry) => entry.key === key) ?? null
  }

  return {
    /**
     * Copy unsaved per-object process overrides to new object identities. All of them in one change,
     * for the reason {@link joinProcessOverrides} gives.
     */
    copyProcessOverrides(copies: readonly ProcessOverrideCopy[]): void {
      const perObjectSettings = getPerObjectSettings()
      if (!perObjectSettings) return
      const copied = copies.flatMap(({ sourceObjectId, cloneObjectId }) => {
        const existing = perObjectSettings.value[String(sourceObjectId)]
        return existing && Object.keys(existing).length > 0 ? [[String(cloneObjectId), { ...existing }] as const] : []
      })
      if (copied.length > 0) perObjectSettings.onChange({ ...perObjectSettings.value, ...Object.fromEntries(copied) })
    },

    /**
     * Give new objects the settings of the objects they came from, the first source's values
     * winning, with what a part had of its own on top. All of them in one change: the controller's
     * value is only read again on its next render, so a second change would undo the first.
     */
    joinProcessOverrides(
      targets: ReadonlyArray<{ targetId: number; sourceIds: readonly number[]; own: Record<string, string> }>
    ): void {
      const perObjectSettings = getPerObjectSettings()
      if (!perObjectSettings) return
      const { value } = perObjectSettings
      const joined = targets.flatMap(({ targetId, sourceIds, own }) => {
        const overrides = { ...joinedObjectProcessOverrides(value, sourceIds), ...own }
        return Object.keys(overrides).length > 0 ? [[String(targetId), overrides] as const] : []
      })
      if (joined.length > 0) perObjectSettings.onChange({ ...value, ...Object.fromEntries(joined) })
    },

    /** Give a committed independent import its own mesh without moving its placed geometry. */
    async restageMesh(instanceKey: string): Promise<void> {
      const instance = findInstance(instanceKey)
      if (!instance || instance.source.kind !== 'import') return
      const sourceImportId = instance.source.importId

      let importId: string
      try {
        const hostId = addedPartHostId(instance)
        importId = await restageInstanceImport(
          importStore, instance, hostId == null ? [] : stateRef.current?.removedParts?.[hostId])
      } catch (error) {
        console.warn('[editor] could not re-stage an independent copy\'s mesh', error)
        return
      }

      const live = findInstance(instanceKey)
      if (!live || live.source.kind !== 'import' || live.source.importId !== sourceImportId) return
      live.source = {
        ...live.source,
        importId,
        meshUrl: importStore.meshUrl(importId)
      }
      onImportsChanged()
    },

    /**
     * Give each added volume of a new copy an import and painting of its own.
     *
     * Painting is kept by import, so until then painting the copy would paint its source. That is
     * why this is one step with the copy itself, and why it writes into the state in place, like
     * the copy does (`copySessionEditsOntoClone`).
     */
    separateVolumes(cloneObjectId: number): void {
      const state = stateRef.current
      const parts = state?.addedParts?.[cloneObjectId]
      if (!state?.addedParts || !parts) return

      state.addedParts[cloneObjectId] = parts.map((part) => {
        let importId: string
        try {
          importId = importStore.duplicate(part.importId)
        } catch (error) {
          console.warn('[editor] could not give an independent copy\'s volume a mesh of its own', error)
          return part
        }
        copyAddedPartPaint(state, part.importId, importId)
        return { ...part, importId }
      })
    }
  }
}

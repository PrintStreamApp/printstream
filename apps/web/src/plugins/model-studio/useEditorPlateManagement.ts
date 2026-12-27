/**
 * Owns plate creation, removal, naming, settings, and strip reordering for one editor session.
 *
 * `updatePlates` remains the session's history and scene-sync boundary. IDs and target indexes
 * are chosen before its updater runs, so a deferred or repeated React update cannot mint extra
 * IDs or focus the wrong plate. Naming and settings are inert edits; reorder skips no-op drops.
 */
import { tr } from '../../localization/i18n'
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { toast } from '../../lib/toast'
import { MAX_ARRANGED_PLATES as MAX_PLATES } from './lib/arrangeAllPlates'
import type { ConfirmDialogOptions, TextPromptDialogOptions } from '../../components/PromptDialogProvider'
import type { PlateSettingsDraft } from './PlateSettingsDialog'
import {
  appendEmptyPlate,
  mintPlateId,
  movePlate,
  reindexPlates,
  type EditorPlate,
  type EditorState
} from './lib/editorModel'
import { defaultPlateName, plateDisplayName, resolvePlateRename } from './lib/plateName'

interface PlateManagementOptions {
  stateRef: MutableRefObject<EditorState | null>
  updatePlates: (updater: (plates: EditorPlate[]) => EditorPlate[], kind?: 'structure' | 'transform' | 'inert') => void
  setActivePlateIndex: Dispatch<SetStateAction<number>>
  setSelectedKey: Dispatch<SetStateAction<string | null>>
  setPlateSettingsId: Dispatch<SetStateAction<number | null>>
  promptText: (options: TextPromptDialogOptions) => Promise<string | null>
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>
}

/** Return the plate strip and settings actions for the mounted editor session. */
export function useEditorPlateManagement({
  stateRef,
  updatePlates,
  setActivePlateIndex,
  setSelectedKey,
  setPlateSettingsId,
  promptText,
  confirm
}: PlateManagementOptions) {
  const handleAddPlate = useCallback(() => {
    const newIndex = (stateRef.current?.plates.length ?? 0) + 1
    if (newIndex > MAX_PLATES) {
      toast.error(tr('editor.plate-strip.too-many-plates', { max: MAX_PLATES }))
      return
    }
    const plateId = mintPlateId()
    updatePlates((plates) => appendEmptyPlate(plates, plateId))
    setActivePlateIndex(newIndex)
    setSelectedKey(null)
  }, [setActivePlateIndex, setSelectedKey, stateRef, updatePlates])

  /**
   * Delete a plate. BambuStudio keeps the models of a deleted plate beside the plates; here there is
   * no such place, so they go with it, and the user is asked first.
   */
  const handleRemovePlate = useCallback(async (index: number) => {
    const plateId = stateRef.current?.plates.find((plate) => plate.index === index)?.plateId
    const modelCount = stateRef.current?.plates.find((plate) => plate.index === index)?.instances.length ?? 0
    if (modelCount > 0) {
      const isConfirmed = await confirm({
        title: tr('editor.plate-strip.delete-title', { index }),
        description: tr('editor.plate-strip.delete-models', { count: modelCount }),
        confirmLabel: tr('editor.plate-strip.delete-confirm'),
        color: 'danger'
      })
      // The question stays open while the project can change, so look the plate up again.
      const isSamePlate = stateRef.current?.plates.some((plate) => plate.index === index && plate.plateId === plateId)
      if (!isConfirmed || !isSamePlate) return
    }
    // Capture the old count before the updater: a synchronous state mirror must not make the
    // focus calculation subtract the removed plate twice.
    const remaining = Math.max((stateRef.current?.plates.length ?? 1) - 1, 1)
    updatePlates((plates) => {
      if (plates.length <= 1) return plates
      return reindexPlates(plates.filter((plate) => plate.index !== index))
    })
    setSelectedKey(null)
    setActivePlateIndex((current) => {
      if (current > remaining) return Math.max(remaining, 1)
      if (current >= index) return Math.max(current - 1, 1)
      return current
    })
  }, [confirm, setActivePlateIndex, setSelectedKey, stateRef, updatePlates])

  const handleRenamePlate = useCallback(async (index: number) => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === index)
    if (!plate) return
    const name = await promptText({
      title: tr('editor.plate-name.rename-title', { index }),
      label: tr('editor.plate-name.label'),
      placeholder: defaultPlateName(index),
      initialValue: plateDisplayName(plate.name, index),
      confirmLabel: tr('common.rename')
    })
    if (name === null) return
    const nextName = resolvePlateRename(name, index)
    if (nextName === (plate.name?.trim() || null)) return
    // The plate strip reads this name from React state; no 3D rebuild is needed.
    updatePlates((plates) => plates.map((entry) => entry.index === index ? { ...entry, name: nextName } : entry), 'inert')
  }, [promptText, stateRef, updatePlates])

  /** Settings are history-worthy but leave scene geometry in place. */
  const handleApplyPlateSettings = useCallback((plateId: number, settings: PlateSettingsDraft) => {
    updatePlates(
      (plates) => plates.map((entry) => entry.plateId === plateId ? { ...entry, ...settings } : entry),
      'inert'
    )
    setPlateSettingsId(null)
  }, [setPlateSettingsId, updatePlates])

  /** Move a plate into a 0-based insertion gap without remapping plate-ID thumbnail caches. */
  const handleReorderPlate = useCallback((fromIndex: number, insertAt: number) => {
    const plates = stateRef.current?.plates ?? []
    const from = plates.findIndex((plate) => plate.index === fromIndex)
    if (from < 0) return
    const gap = Math.max(0, Math.min(plates.length, insertAt))
    const target = gap > from ? gap - 1 : gap
    if (target === from) return
    updatePlates((current) => movePlate(current, fromIndex, insertAt))
    setActivePlateIndex(target + 1)
  }, [setActivePlateIndex, stateRef, updatePlates])

  return {
    handleAddPlate,
    handleRemovePlate,
    handleRenamePlate,
    handleApplyPlateSettings,
    handleReorderPlate
  }
}

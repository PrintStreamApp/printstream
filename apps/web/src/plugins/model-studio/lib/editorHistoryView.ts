/**
 * What an undo step remembers about the screen: the plate being viewed and the selected objects.
 *
 * Plain identities, never scene objects, so a step costs a few strings and cannot hold on to
 * geometry. A step restores the view its state was last seen with, as far as it still exists: the
 * plate by its `plateId` (its position may have changed) and only objects standing on that plate,
 * since a selection never reaches across plates.
 */
import type { EditorPlate } from './editorModel'

/** The view a step was recorded with. */
export interface EditorHistoryView {
  plateId: number | null
  /** Instance keys, the primary selection first. */
  selectedKeys: readonly string[]
}

/** The editor's live view, as the history reads and restores it. */
export interface EditorViewAccess {
  plateIndex: number
  selectedKeys: () => readonly string[]
  /** Make these the selected objects, the first one primary. */
  select: (keys: readonly string[]) => void
}

/** Read the view for a step that is being recorded. */
export function readHistoryView(access: EditorViewAccess, plates: readonly EditorPlate[]): EditorHistoryView {
  return {
    plateId: plates.find((plate) => plate.index === access.plateIndex)?.plateId ?? null,
    selectedKeys: [...access.selectedKeys()]
  }
}

/**
 * Where a restored project is shown: the remembered plate, else the one in the position viewed now,
 * else the first. Objects that are not on that plate any more are left out of the selection.
 */
export function viewAfterRestore(
  view: EditorHistoryView,
  viewedIndex: number,
  plates: readonly EditorPlate[]
): { plateIndex: number; selectedKeys: string[] } {
  const shown = plates.find((plate) => plate.plateId === view.plateId)
    ?? plates.find((plate) => plate.index === viewedIndex)
    ?? plates[0]
  const onPlate = new Set(shown?.instances.map((instance) => instance.key))
  return {
    plateIndex: shown?.index ?? 1,
    selectedKeys: view.selectedKeys.filter((key) => onPlate.has(key))
  }
}

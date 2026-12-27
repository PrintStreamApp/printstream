/**
 * The one check on how many added parts a project would end up with, for every action that makes many
 * at once. Saving does not need it, because a save bakes in the tab, but an edit that is sent to the
 * server may hold no more (`MAX_ADDED_PARTS`), and being told then is too late.
 */
import { MAX_ADDED_PARTS } from '@printstream/shared'
import { tr } from '../../../localization/i18n'
import { addedPartHostId, type EditorPlate, type EditorState } from './editorModel'

/** How many added parts an object will have. A null host is an object that does not exist yet. */
export interface AddedPartChange {
  hostId: number | null
  count: number
}

/**
 * Refuse an action that would leave the project with too many added parts.
 *
 * @param plates the plates as they will be, so that objects the action takes away do not count
 * @throws with the reason to show
 */
export function assertAddedPartLimit(
  state: Pick<EditorState, 'plates' | 'addedParts'>,
  changes: readonly AddedPartChange[] = [],
  plates: readonly EditorPlate[] = state.plates
): void {
  const placed = new Set(plates.flatMap((plate) => plate.instances).map(addedPartHostId))
  for (const { hostId } of changes) placed.delete(hostId)
  const unchanged = [...placed].reduce((total: number, hostId) =>
    total + (hostId === null ? 0 : state.addedParts?.[hostId]?.length ?? 0), 0)
  const count = changes.reduce((total, change) => total + change.count, unchanged)
  if (count > MAX_ADDED_PARTS) {
    throw new Error(tr('editor.objects.too-many-added-parts', { count, max: MAX_ADDED_PARTS }))
  }
}

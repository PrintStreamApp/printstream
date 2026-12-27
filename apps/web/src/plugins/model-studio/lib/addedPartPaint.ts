/** Moves the painting of a part added this session along with the part's mesh. */
import { addedPartPaintKey, type EditorState } from './editorModel'
import { TRIANGLE_PAINT_SOURCES } from './meshParseCore'

/**
 * Give one import the painting of another with the same triangles in the same order.
 *
 * Painting is kept by import, so a part that gets a new one would lose it, and a copy that kept its
 * source's would share it. Writes into the state in place, in the step that changes the import.
 */
export function copyAddedPartPaint(state: EditorState | null, fromImportId: string, toImportId: string): void {
  for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
    const maps = state?.[userDataKey]
    const codes = maps?.[addedPartPaintKey(fromImportId)]
    if (maps && codes) maps[addedPartPaintKey(toImportId)] = { ...codes }
  }
}

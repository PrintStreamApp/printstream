/**
 * The one rule for numbering a new material.
 *
 * A material keeps its id for as long as the session lasts, and paint, assignments and mixes name
 * it by that id. A new one therefore must not take a number that anything could still hold: one
 * past the highest id among the materials now in the list AND those of the file, because a file
 * material removed in this session is still named by the file's own paint and by undo history.
 *
 * Whoever predicts an id (an import that paints with materials it is about to add) uses this same
 * rule through `MaterialSlots.nextMaterialId`, so the prediction and the list cannot disagree.
 */
export function nextMaterialId(...idLists: ReadonlyArray<ReadonlyArray<{ projectFilamentId: number }>>): number {
  let highest = 0
  for (const list of idLists) {
    for (const entry of list) highest = Math.max(highest, entry.projectFilamentId)
  }
  return highest + 1
}

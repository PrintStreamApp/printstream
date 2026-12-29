/**
 * Picks the bead groups one pass of a heavy plate draws (`gcodeBeadRecordsView.ts`).
 *
 * This runs over every group of the plate in the middle of a frame, while the graphics chip waits,
 * so it is written for the JavaScript engine: plain typed arrays, whole numbers, and a small
 * function called once per layer. As one long loop inside a closure it took ten times as long.
 */

/** A list of template instances to draw, which grows as needed and is reused every frame. */
export interface InstanceList {
  items: Uint32Array
  count: number
}

export function createInstanceList(): InstanceList {
  return { items: new Uint32Array(1024), count: 0 }
}

/** What stays the same for a plate. */
export interface GroupTables {
  /** 1 for a group drawn with the "loose" template, 0 for the "run" one. */
  looseGroups: Uint8Array
  /** What the template instance needs to know to find the group's beads. */
  groupInstance: Uint32Array
}

function makeRoom(list: InstanceList, extra: number): void {
  if (list.count + extra <= list.items.length) return
  const grown = new Uint32Array(Math.max(list.items.length * 2, list.count + extra))
  grown.set(list.items.subarray(0, list.count))
  list.items = grown
}

/**
 * Add the wanted groups of a range that are not drawn yet to the lists, and mark them drawn.
 *
 * @param wanted 1 per group to draw.
 * @param drawn 1 per group already drawn this frame; updated.
 * @param limit most groups to add.
 * @returns how many were added.
 */
export function takeGroups(
  tables: GroupTables,
  wanted: Uint8Array,
  drawn: Uint8Array,
  firstGroup: number,
  endGroup: number,
  limit: number,
  runs: InstanceList,
  loose: InstanceList
): number {
  makeRoom(runs, endGroup - firstGroup)
  makeRoom(loose, endGroup - firstGroup)
  const { looseGroups, groupInstance } = tables
  const runItems = runs.items
  const looseItems = loose.items
  let runCount = runs.count
  let looseCount = loose.count
  let added = 0
  for (let group = firstGroup; group < endGroup && added < limit; group++) {
    if (wanted[group] === 0 || drawn[group] === 1) continue
    drawn[group] = 1
    added++
    if (looseGroups[group] === 1) looseItems[looseCount++] = groupInstance[group]!
    else runItems[runCount++] = groupInstance[group]!
  }
  runs.count = runCount
  loose.count = looseCount
  return added
}

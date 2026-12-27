/**
 * Keeps mixed materials in step with the physical ones they are made of.
 *
 * The slicer only accepts a mix whose materials have LOWER slot numbers than any mix, so physical
 * materials always come first and every mix after them. Adding or syncing a material can therefore
 * move the mixes, and settings that name a slot by its number have to move along.
 */
import { MAX_PROJECT_FILAMENTS, mixFilamentColors, type MeasuredMixTable } from '@printstream/shared'
import { normalizeSliceFilamentColor } from '../../lib/slicingPresetMatching'
import type { SessionFilamentSlot } from './useMaterialSlots'

type SlotKind = Pick<SessionFilamentSlot, 'mixedFilament'>

/** Where a new physical material goes: before the first mix, else at the end. */
export function physicalInsertIndex(slots: readonly SlotKind[]): number {
  const firstMix = slots.findIndex((slot) => slot.mixedFilament)
  return firstMix < 0 ? slots.length : firstMix
}

/**
 * How slot numbers move when one is inserted at a 0-based index, or null when none do.
 *
 * Covers every possible number rather than the current list, because several materials can be added
 * in one go before the list is rendered again.
 */
export function insertionRemap(slots: readonly SlotKind[], insertIndex: number): Map<number, number> | null {
  if (insertIndex >= slots.length) return null
  const remap = new Map<number, number>()
  for (let position = 1; position <= MAX_PROJECT_FILAMENTS; position += 1) {
    remap.set(position, position > insertIndex ? position + 1 : position)
  }
  return remap
}

/**
 * Where a dragged slot may land, as a 0-based index: a physical material stays ahead of every mix, and
 * a mix stays behind every physical material, because the slicer refuses the project otherwise.
 */
export function reorderTarget(slots: readonly SlotKind[], fromIndex: number, wantedIndex: number): number {
  const firstMix = physicalInsertIndex(slots)
  return slots[fromIndex]?.mixedFilament ? Math.max(wantedIndex, firstMix) : Math.min(wantedIndex, firstMix - 1)
}

export interface SyncedSlotPlan {
  /** Ids of the physical slots that stay, by their new order; null where a new slot is made. */
  physicalIds: Array<number | null>
  /** Mixes that stay because everything they are made of does, in order. */
  keptMixIds: number[]
  /** 1-based positions to remove, highest first so each one is still correct when its turn comes. */
  removedPositions: number[]
  /** How the remaining positions move afterwards, or null when they do not. */
  remap: Map<number, number> | null
}

/**
 * Plan a new list of physical materials.
 *
 * @param physicalIds The existing slots to keep, by their new order; null where a new one is made.
 */
export function planMaterialSync(slots: readonly SessionFilamentSlot[], physicalIds: ReadonlyArray<number | null>): SyncedSlotPlan {
  const kept = new Set(physicalIds)
  const keptMixIds = slots
    .filter((slot) => slot.mixedFilament?.componentIds.every((id) => kept.has(id)))
    .map((slot) => slot.projectFilamentId)

  const survivors = slots.filter((slot) => kept.has(slot.projectFilamentId) || keptMixIds.includes(slot.projectFilamentId))
  const removedPositions = slots.flatMap((slot, index) => survivors.includes(slot) ? [] : [index + 1]).reverse()
  const finalOrder = [...physicalIds, ...keptMixIds]
  const remap = new Map(survivors.map((slot, index) => [index + 1, finalOrder.indexOf(slot.projectFilamentId) + 1]))
  return {
    physicalIds: [...physicalIds],
    keptMixIds,
    removedPositions,
    remap: [...remap].some(([from, to]) => from !== to) ? remap : null
  }
}

/** The colour a slot shows: the user's pick, else the file's. */
function slotColor(slot: SessionFilamentSlot | undefined): string {
  return normalizeSliceFilamentColor(slot?.pickedColor ?? slot?.color ?? null)
}

function recipeKey(slot: SessionFilamentSlot): string {
  return JSON.stringify([slot.mixedFilament?.componentIds, slot.mixedFilament?.ratios])
}

/**
 * Recolour the mixes whose materials changed colour, or were swapped for others. A mix nobody touched
 * keeps the colour its project came with, so opening a file never changes it.
 */
export function recolorMixes(
  before: readonly SessionFilamentSlot[],
  after: readonly SessionFilamentSlot[],
  table: MeasuredMixTable | null
): SessionFilamentSlot[] {
  const previous = new Map(before.map((slot) => [slot.projectFilamentId, slotColor(slot)]))
  const current = new Map(after.map((slot) => [slot.projectFilamentId, slotColor(slot)]))
  const recipes = new Map(before.map((slot) => [slot.projectFilamentId, recipeKey(slot)]))
  return after.map((slot) => {
    const mix = slot.mixedFilament
    const known = recipes.get(slot.projectFilamentId)
    const hasNewRecipe = known !== undefined && known !== recipeKey(slot)
    if (!mix || !(hasNewRecipe || mix.componentIds.some((id) => previous.get(id) !== current.get(id)))) return slot
    const colors = mix.componentIds.map((id) => current.get(id))
    if (colors.some((color) => color === undefined)) return slot
    return { ...slot, pickedColor: mixFilamentColors(colors as string[], mix.ratios, table) }
  })
}

/**
 * Each material's old and new 1-based position when `added` physical materials join the list, or null
 * when none moves. They go before the mixes, which the slicer wants last.
 */
export function positionsAfterAdding(
  slots: ReadonlyArray<Parameters<typeof physicalInsertIndex>[0][number]>,
  added: number
): Map<number, number> | null {
  const insertIndex = physicalInsertIndex([...slots])
  if (added <= 0 || insertIndex >= slots.length) return null
  return new Map(slots.map((_slot, index) => [index + 1, index < insertIndex ? index + 1 : index + 1 + added]))
}

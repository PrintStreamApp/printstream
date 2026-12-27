/**
 * Which slots a report says are being loaded or unloaded, and which of them is under way.
 *
 * `print.ams.csl` (`cs` on older firmware) lists the slots, `cfs_m` has the steps of each when there
 * are several, and `print.mc_task` counts through them. Mirrors BambuStudio's `DevFilaSystem`
 * (`DecodeFilamentChangingSlot`, `GetCurrentChangingSlot`), `is_target_slot_unload` and `DevMcTask`.
 */
import { isExternalTrayIndex, isRackAmsUnitId, type AmsSlotAddress, type NozzleRackSlot, type PrinterFilamentChange } from '@printstream/shared'

/** In place of a slot, this code asks for whatever is loaded; a rack-built AMS counts down from it. */
const UNLOAD_SLOT_CODE = 0xff
/** The highest slot index a command or report can name. */
const MAX_SLOT_ID = 15

export type ChangingSlots = Pick<PrinterFilamentChange, 'slots' | 'direction'>

/** One entry: the unit in the high byte, the slot or the unload code in the low one. */
function decodeEntry(encoded: number, hotends: readonly NozzleRackSlot[]): AmsSlotAddress | null {
  const amsId = (encoded >> 8) & 0xff
  const code = encoded & 0xff
  if (isExternalTrayIndex(amsId)) return { amsId, slotId: 0 }
  if (code <= MAX_SLOT_ID) return { amsId, slotId: code }
  if (!isExternalTrayIndex(code)) return null

  // Only a rack-built AMS says which slot it unloads; any other is asked for what it has loaded.
  if (code !== UNLOAD_SLOT_CODE || isRackAmsUnitId(amsId)) return { amsId, slotId: UNLOAD_SLOT_CODE - code }
  return hotends.find((hotend) => hotend.feedingSlot?.amsId === amsId)?.feedingSlot ?? null
}

/**
 * The slots in a `csl` list, and whether they are unloaded, which the first entry decides. Entries
 * that name nothing known are left out; nothing at all is returned for a list that names no slot.
 *
 * @param hotends The rack's hotends, which tell what an AMS attached to it has loaded.
 */
export function decodeChangingSlots(list: unknown, hotends: readonly NozzleRackSlot[]): ChangingSlots {
  if (!Array.isArray(list)) return {}
  const encoded = list.filter((entry): entry is number => Number.isInteger(entry) && entry >= 0)
  const slots = encoded.map((entry) => decodeEntry(entry, hotends)).filter((slot) => slot !== null)
  if (slots.length === 0) return {}
  return { slots, direction: isExternalTrayIndex(encoded[0]! & 0xff) ? 'unload' : 'load' }
}

/** Which of the slots is under way (`mc_task.step`, high byte), or null when no task is counting. */
export function currentChangingSlotIndex(task: unknown): number | null {
  if (task === null || typeof task !== 'object') return null
  const { id, step } = task as Record<string, unknown>
  return typeof id === 'number' && id >= 0 && typeof step === 'number' ? (step >> 8) & 0xff : null
}

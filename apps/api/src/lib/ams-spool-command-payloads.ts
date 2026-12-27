/**
 * Wire payloads for the spool and hotend commands only newer printers understand: choosing backup
 * spools by hand, loading or unloading several slots at once, setting a spool's weight, and moving a
 * hotend between the rack and the toolhead. Shapes follow BambuStudio 2.9
 * (`DevFilaAutoRefillMgrCtrl.cpp`, `command_multi_slot_ams_change_filament`).
 *
 * The printer may refuse any of them. It answers with a result code we do not wait for: the next
 * status report shows whether the change took, as with every other command. The one answer we read is
 * to a question: which slots it would take as a backup.
 */
import { z } from 'zod'
import {
  amsBackupGroupOf,
  filamentWeightSlotId,
  isRackAmsUnitId,
  NOZZLE_RACK_POSITION_ID_BASE,
  isAmsBackupWarning,
  type AmsBackupObstacle,
  type AmsBackupObstacleReason,
  type AmsSlotAddress,
  type NozzleRackHotendMove,
  type PrinterStatus
} from '@printstream/shared'

/** `refill_command` value that takes every spool added by hand out of a group. */
const REFILL_RESET = 1

/** `refill_command` value that changes a backup chain. */
const REFILL_EDIT = 3

/** `refill_command` values that ask which slots may head a new chain, and which may join one. */
const REFILL_QUERY = 5
const REFILL_QUERY_NEXT = 6

/**
 * What the printer has against a slot, by its code (`DevFilaRefillBlockCode`). Null is no objection:
 * 21 marks a slot that already holds the asked place. A code that is not listed keeps the slot out.
 */
const REFILL_BLOCK_REASONS: Readonly<Record<number, AmsBackupObstacleReason | null>> = {
  0: null,
  1: 'empty-slot',
  3: 'hotend-disconnected',
  4: 'not-a-hotend',
  5: 'rack-position-not-calibrated',
  6: 'not-loaded',
  7: 'not-loaded',
  8: 'material-unknown',
  9: 'in-other-group',
  10: 'in-other-group',
  20: 'material-unknown',
  21: null,
  22: 'hotend-mismatch',
  23: 'hotend-mismatch',
  24: 'material-mismatch',
  25: 'material-mismatch',
  26: 'material-mismatch',
  27: 'hotend-offset-not-calibrated',
  28: 'material-subtype',
  29: 'visible-layers',
  30: 'hotend-unknown'
}

/** The highest slot id an AMS slot address can carry (`amsSlotAddressSchema`). */
const MAX_SLOT_ID = 15

/** Slot id meaning "unload" on a unit that feeds a single hotend. */
const UNLOAD_SLOT_ID = 0xff

/** A slot as one number: AMS unit in the high byte, slot in the low byte. */
function slotPosition(slot: AmsSlotAddress): number {
  return ((slot.amsId & 0xff) << 8) | (slot.slotId & 0xff)
}

/** Put `backup` behind `main`: at the end of its chain, or in a new chain when it has none. */
export function addAmsBackupPayload(
  status: Pick<PrinterStatus, 'amsSettings'> | undefined,
  main: AmsSlotAddress,
  backup: AmsSlotAddress
): Record<string, unknown> {
  const last = amsBackupGroupOf(status, main)?.slots.at(-1)
  return {
    print: last
      ? { command: 'refill', version: 0, refill_command: REFILL_EDIT, pos: slotPosition(backup), to_pos: slotPosition(last), as_head: false }
      : { command: 'refill', version: 1, refill_command: REFILL_EDIT, to_pos: slotPosition(main), pos: [slotPosition(backup)] }
  }
}

/** The `print` fields that ask which slots may go behind `main`, or head a chain of their own without it. */
export function queryAmsBackupFields(main: AmsSlotAddress | null): { command: 'refill' } & Record<string, unknown> {
  return main
    ? { command: 'refill', version: 0, refill_command: REFILL_QUERY_NEXT, to_pos: slotPosition(main) }
    : { command: 'refill', version: 0, refill_command: REFILL_QUERY }
}

/**
 * What a query's reply has against each slot, or null when it does not answer the question: a failure
 * code, or a shape we do not know (`DevFilaAutoRefillEdit::ParseQueryResult`). A slot it does not
 * mention is free. A slot named several times keeps one reason, a refusal before a warning.
 */
export function parseAmsBackupObstacles(reply: Record<string, unknown>): AmsBackupObstacle[] | null {
  const parsed = refillQueryReplySchema.safeParse(reply)
  if (!parsed.success) return null

  const byPosition = new Map<number, AmsBackupObstacleReason>()
  for (const entry of parsed.data.blocked ?? []) {
    const blocked = blockedSlotSchema.safeParse(entry).data
    if (!blocked) continue
    const reason = blocked.block in REFILL_BLOCK_REASONS ? REFILL_BLOCK_REASONS[blocked.block] : 'refused'
    if (!reason) continue
    const known = byPosition.get(blocked.pos)
    if (!known || (isAmsBackupWarning(known) && !isAmsBackupWarning(reason))) byPosition.set(blocked.pos, reason)
  }
  return [...byPosition].map(([pos, reason]) => ({ amsId: (pos >> 8) & 0xff, slotId: pos & 0xff, reason }))
}

/** One slot a query rules out. Judged on its own, so that one odd entry does not cost the others. */
const blockedSlotSchema = z.object({
  pos: z.number().int().min(0).max(0xffff).refine((pos) => (pos & 0xff) <= MAX_SLOT_ID),
  block: z.number().int()
})

/** A successful answer to a `refill` query: 0 is success and 1 success with a warning. */
const refillQueryReplySchema = z.object({
  refill_command: z.union([z.literal(REFILL_QUERY), z.literal(REFILL_QUERY_NEXT)]),
  result: z.union([z.literal(0), z.literal(1)]),
  blocked: z.array(z.unknown()).optional()
})

/** Take a spool out of its chain, which the protocol writes as moving it onto itself. */
export function removeAmsBackupPayload(spool: AmsSlotAddress): Record<string, unknown> {
  const position = slotPosition(spool)
  return { print: { command: 'refill', version: 0, refill_command: REFILL_EDIT, pos: position, to_pos: position, as_head: false } }
}

/** Move a spool within its chain: right behind `member`, or in front of it as the first one used. */
export function moveAmsBackupPayload(spool: AmsSlotAddress, member: AmsSlotAddress, asFirst: boolean): Record<string, unknown> {
  return { print: { command: 'refill', version: 0, refill_command: REFILL_EDIT, pos: slotPosition(spool), to_pos: slotPosition(member), as_head: asFirst } }
}

/** Take every spool added by hand out of a chain. The ones the printer chained itself stay. */
export function resetAmsBackupsPayload(groupId: string): Record<string, unknown> {
  return { print: { command: 'refill', version: 0, refill_command: REFILL_RESET, group_tag: groupId } }
}

/**
 * Tell the printer a spool's total and remaining grams. `src_id` 1 is what BambuStudio sends
 * (`DevFilaSystem::CtrlSetFilamentWeight`). Studio sends it only after the printer accepted the
 * slot's filament settings; we send it on its own, since we do not wait for replies.
 */
export function setFilamentWeightPayload(weight: { amsId: number; slotId: number; totalGrams: number; remainGrams: number }): Record<string, unknown> {
  return {
    print: {
      command: 'set_filament_weight',
      ams_id: weight.amsId,
      slot_id: filamentWeightSlotId(weight.amsId, weight.slotId),
      total: weight.totalGrams,
      remain: weight.remainGrams,
      src_id: 1
    }
  }
}

/**
 * Pick a hotend up from a direct-feed rack or put the mounted one back. Rack positions count from
 * 0x10 and 0 is the toolhead (`DevNozzleRack::CtrlNozzleExchange`). `temper_check` is left out on
 * purpose: without it the printer runs its own check that the chamber is cool enough for the
 * filament in that hotend, and we never ask it to skip that.
 */
export function moveNozzleRackHotendPayload(action: NozzleRackHotendMove, address: number): Record<string, unknown> {
  const rackPosition = NOZZLE_RACK_POSITION_ID_BASE + address
  return {
    print: action === 'pick'
      ? { command: 'nozzle_exchange', from: rackPosition, to: 0 }
      : { command: 'nozzle_exchange', from: 0, to: rackPosition }
  }
}

/** Re-read one hotend (`DevNozzleRack::CrtlRackReadNozzle`), which names no `mode`, unlike a re-read of them all. */
export function rereadNozzleRackHotendPayload(address: number): Record<string, unknown> {
  return { print: { command: 'holder_nozzle_refresh', id: NOZZLE_RACK_POSITION_ID_BASE + address } }
}

/** Load or unload several slots in one go. Callers send a single slot with the ordinary command. */
export function changeAmsSpoolsPayload(action: 'load' | 'unload', slots: readonly AmsSlotAddress[]): Record<string, unknown> {
  return {
    print: {
      command: 'multi_slot_ams_change_filament',
      is_load: action === 'load',
      request_array: slots.map(({ amsId, slotId }) => ({
        ams_id: amsId,
        // A built-in AMS feeds one hotend per slot, so its unload code has to say which.
        slot_id: action === 'load' ? slotId : isRackAmsUnitId(amsId) ? UNLOAD_SLOT_ID - slotId : UNLOAD_SLOT_ID
      }))
    }
  }
}

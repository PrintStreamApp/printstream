/**
 * Which printer slot a slot editor is open on. The printer card and the print dialog's tray
 * mapping both open the same editors (`PrinterSlotEditDialog`), so this module owns the two
 * questions they share: which slot a mapping tray stands for, and what that slot looks like in
 * the latest status.
 */
import type { AmsSlot, AmsUnit, ExternalSpool, PrinterStatus } from '@printstream/shared'
import type { PrinterTrayOption } from './libraryViewHelpers'

/**
 * The slot being edited, carrying the snapshot taken when the editor opened. The snapshot keeps
 * the editor on screen through a status gap (a reconnect), while live status wins whenever the
 * slot is still reported.
 */
export type SlotEditTarget =
  | { kind: 'ams'; unit: AmsUnit; slot: AmsSlot }
  | { kind: 'external'; spool: ExternalSpool }

/**
 * The target as the latest status reports it, so the editor shows a rescan, a new RFID read or
 * another client's edit as it lands. Falls back to the opening snapshot when status no longer
 * lists the unit, slot or spool.
 */
export function resolveLiveSlotEditTarget(status: PrinterStatus | undefined, target: SlotEditTarget): SlotEditTarget {
  if (target.kind === 'external') {
    const spool = status?.externalSpools.find((entry) => entry.amsId === target.spool.amsId)
    return spool ? { kind: 'external', spool } : target
  }

  const unit = status?.ams.find((entry) => entry.unitId === target.unit.unitId)
  if (!unit) return target
  const slot = unit.slots.find((entry) => entry.slot === target.slot.slot) ?? target.slot
  return { kind: 'ams', unit, slot }
}

/**
 * The slot a print-mapping tray stands for, looked up in the status the tray was built from.
 * Returns null when status no longer reports it, so a caller never opens an editor on a slot
 * that has gone (an AMS unplugged between render and click).
 */
export function slotEditTargetForTray(
  status: PrinterStatus | undefined,
  tray: Pick<PrinterTrayOption, 'kind' | 'mappingValue' | 'amsUnitId' | 'amsSlotId'>
): SlotEditTarget | null {
  if (!status) return null

  // An external tray's mapping value is the spool's virtual tray id (254/255).
  if (tray.kind === 'external') {
    const spool = status.externalSpools.find((entry) => entry.amsId === tray.mappingValue)
    return spool ? { kind: 'external', spool } : null
  }

  if (tray.amsUnitId == null || tray.amsSlotId == null) return null
  const unit = status.ams.find((entry) => entry.unitId === tray.amsUnitId)
  const slot = unit?.slots.find((entry) => entry.slot === tray.amsSlotId)
  return unit && slot ? { kind: 'ams', unit, slot } : null
}

/** The filled AMS slots as choices, shared by the dialogs that pick spools (backups, several at once). */
import { amsSlotLabelText, printerExternalSpoolLabelText, resolveFilamentIdentity, type AmsSlot, type AmsSlotAddress, type ExternalSpool, type LocalizedText, type PrinterStatus } from '@printstream/shared'

export interface FilledAmsSlot {
  key: string
  address: AmsSlotAddress
  label: LocalizedText
  filamentType: string
  /** The product when the printer knows it, else the type. */
  material: string
  color: string | null
}

export const spoolKey = (slot: AmsSlotAddress) => `${slot.amsId}:${slot.slotId}`

/**
 * A slot's product: what the printer calls it, else the product line of its preset. A slot set by hand
 * keeps its preset but loses the printer's own name for it.
 */
function slotMaterial(slot: AmsSlot | ExternalSpool, filamentType: string): string {
  return slot.trayName || resolveFilamentIdentity(slot).subtype || filamentType
}

/** Every slot that holds an identified filament, in AMS order. */
export function listFilledAmsSlots(status: Pick<PrinterStatus, 'ams'>): FilledAmsSlot[] {
  return status.ams.flatMap((unit) => unit.slots.flatMap((slot) => {
    if (!slot.filamentType) return []
    const address = { amsId: unit.unitId, slotId: slot.slot }
    return [{
      key: spoolKey(address),
      address,
      label: amsSlotLabelText(unit.unitId, slot.slot),
      filamentType: slot.filamentType,
      material: slotMaterial(slot, slot.filamentType),
      color: slot.color
    }]
  }))
}

/** Every external spool whose filament is set, as the same kind of choice. */
export function listExternalSpools(status: Pick<PrinterStatus, 'externalSpools' | 'nozzleRack'>): FilledAmsSlot[] {
  return status.externalSpools.flatMap((spool) => {
    if (!spool.filamentType) return []
    const address = { amsId: spool.amsId, slotId: 0 }
    return [{
      key: spoolKey(address),
      address,
      label: printerExternalSpoolLabelText(status, spool.amsId),
      filamentType: spool.filamentType,
      material: slotMaterial(spool, spool.filamentType),
      color: spool.color
    }]
  })
}

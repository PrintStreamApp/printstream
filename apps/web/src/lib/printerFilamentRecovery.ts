/**
 * Builds the list of filament sources offered for recovery when a print is paused on a filament
 * runout: every AMS slot and external spool that can currently be loaded, with the load command
 * to run. Pure (no React): extracted from PrinterCard so the card's body stays render-focused.
 */
import {
  getAmsLoadFilamentAvailability,
  getExternalSpoolLoadAvailability,
  isPausedFilamentRunout,
  printerExternalSpoolLabelText,
  type AmsUnit,
  type ExternalSpool,
  type PrinterStatus
} from '@printstream/shared'
import { loadAmsSlotCommand, loadExternalSpoolCommand } from './amsSlotCommands'
import { amsSlotTitle } from './printerTrayMapping'
import { formatFilamentRecoverySourceDetail } from './printersViewHelpers'
import { trText } from '../localization/i18n'
import type { PrinterRecoveryFilamentSource } from './printerViewTypes'

export function computeFilamentRecoverySources(
  status: PrinterStatus | undefined,
  amsUnits: AmsUnit[],
  externalSpools: ExternalSpool[]
): PrinterRecoveryFilamentSource[] {
  if (!isPausedFilamentRunout(status)) return []

  const sources: PrinterRecoveryFilamentSource[] = []

  amsUnits.forEach((unit) => {
    unit.slots.forEach((slot) => {
      const availability = getAmsLoadFilamentAvailability(status, unit.unitId, slot.slot)
      if (!availability.allowed) return

      sources.push({
        key: `ams-${unit.unitId}-${slot.slot}`,
        label: amsSlotTitle(unit.unitId, slot.slot),
        detail: formatFilamentRecoverySourceDetail(slot),
        command: loadAmsSlotCommand(unit, slot, status)
      })
    })
  })

  externalSpools.forEach((spool) => {
    const availability = getExternalSpoolLoadAvailability(status, spool.amsId)
    if (!availability.allowed) return

    sources.push({
      key: `external-${spool.amsId}`,
      label: trText(printerExternalSpoolLabelText({ nozzleRack: status?.nozzleRack, externalSpools }, spool.amsId)),
      detail: formatFilamentRecoverySourceDetail(spool),
      command: loadExternalSpoolCommand(spool, status)
    })
  })

  return sources
}

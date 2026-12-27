/**
 * Telling the printer what a spool weighs, on the models that keep the figure themselves.
 *
 * BambuStudio offers this only where the printer's config sets `support_filament_remain_edit`
 * (H3C and P3C, `resources/printers/N10.json` and `N11.json`). Limits are Studio's
 * (`DevFilamentWeight.h`, `AMSMaterialsSetting.cpp`): 1 to 10000 g for both figures, remaining never
 * above the total, and a Bambu-tagged spool never above 1000 g remaining.
 */
import { isExternalTrayIndex } from './ams-tray-index.js'
import { hasBambuRfidTag } from './filament-identity.js'
import { text } from './messages/catalogs.js'
import { isPrinterBusyWithJob } from './nozzle-rack-readiness.js'
import type { PrinterActionAvailability } from './printer-actions.js'
import { printerModelHasDirectRack } from './printer-capabilities.js'
import {
  FILAMENT_WEIGHT_MAX_GRAMS,
  FILAMENT_WEIGHT_MIN_GRAMS,
  FILAMENT_WEIGHT_RFID_MAX_REMAIN_GRAMS,
  type PrinterStatus
} from './printer-contracts.js'

/** Whether this model stores a spool weight the user may edit. */
export function supportsFilamentWeightEdit(model: string): boolean {
  return printerModelHasDirectRack(model)
}

/** The spool in a slot or external holder; undefined when the slot does not exist. */
function spoolAt(status: Pick<PrinterStatus, 'ams' | 'externalSpools'>, amsId: number, slotId: number) {
  // An external holder has one spool, whatever slot a request names.
  if (isExternalTrayIndex(amsId)) return status.externalSpools.find((spool) => spool.amsId === amsId)
  return status.ams.find((unit) => unit.unitId === amsId)?.slots.find((slot) => slot.slot === slotId)
}

/** The slot id the printer expects with a weight: an external holder is always slot 0. */
export function filamentWeightSlotId(amsId: number, slotId: number): number {
  return isExternalTrayIndex(amsId) ? 0 : slotId
}

/**
 * The figures to start the weight form from. BambuStudio starts from the spool's own weight when
 * the printer reports one (a tagged 250 g or 500 g spool) and from 1000 g otherwise.
 */
export function initialFilamentWeight(spool: { totalWeightGrams?: number | null; remainPercent: number | null }): { totalGrams: number; remainGrams: number | null } {
  const totalGrams = spool.totalWeightGrams != null && spool.totalWeightGrams >= FILAMENT_WEIGHT_MIN_GRAMS
    ? Math.min(Math.round(spool.totalWeightGrams), FILAMENT_WEIGHT_MAX_GRAMS)
    : FILAMENT_WEIGHT_DEFAULT_TOTAL_GRAMS
  const remainGrams = spool.remainPercent != null ? Math.max(FILAMENT_WEIGHT_MIN_GRAMS, Math.round(spool.remainPercent * totalGrams / 100)) : null
  return { totalGrams, remainGrams }
}

/** Studio's starting total for a spool the printer has no weight for. */
const FILAMENT_WEIGHT_DEFAULT_TOTAL_GRAMS = 1000

/** Whether these weights may be written to this slot now; the web form and the API ask the same rule. */
export function getFilamentWeightEditAvailability(
  model: string,
  status: Pick<PrinterStatus, 'online' | 'stage' | 'ams' | 'externalSpools'> | null | undefined,
  weight: { amsId: number; slotId: number; totalGrams: number; remainGrams: number }
): PrinterActionAvailability {
  const block = (reason: PrinterActionAvailability['reason']): PrinterActionAvailability => ({ allowed: false, reason })

  if (status?.online !== true) return block(text('printer.action-blocked.filament-weight-needs-connection'))
  if (!supportsFilamentWeightEdit(model)) return block(text('printer.action-blocked.filament-weight-unsupported'))

  // BambuStudio closes the whole spool form during a print or a pause (`update_filament_editing`).
  if (isPrinterBusyWithJob(status)) return block(text('printer.action-blocked.filament-weight-needs-idle'))

  const spool = spoolAt(status, weight.amsId, weight.slotId)
  if (!spool) return block(text('printer.action-blocked.selected-ams-slot-unavailable'))
  // BambuStudio never sends a weight for a slot whose filament is not set.
  if (!spool.filamentType) return block(text('printer.action-blocked.filament-type-unknown-set-slot-filament'))
  const trayUuid = spool.trayUuid
  if (weight.remainGrams > weight.totalGrams) return block(text('printer.action-blocked.filament-weight-remain-above-total'))
  if (hasBambuRfidTag(trayUuid) && weight.remainGrams > FILAMENT_WEIGHT_RFID_MAX_REMAIN_GRAMS) {
    return block(text('printer.action-blocked.filament-weight-tagged-limit', { grams: FILAMENT_WEIGHT_RFID_MAX_REMAIN_GRAMS }))
  }
  return { allowed: true, reason: null }
}

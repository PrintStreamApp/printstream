/**
 * What a running spool load or unload is doing, for whoever shows it: the name of each step, which of
 * several slots is being worked on, and what the person at the printer has to do by hand.
 *
 * The status carries a step by its English label (`PrinterStatus.filamentChange`), which rules in
 * `printer-actions.ts` compare against. {@link filamentChangeStepText} is the only way to show one.
 */
import { AMS_3H_UNIT_ID, isExternalTrayIndex, isRackAmsUnitId } from './ams-tray-index.js'
import { text, type LocalizedText } from './messages/catalogs.js'
import { printerExternalSpoolLabelText, hasDirectFeedRack } from './nozzle-rack.js'
import { rackToolServedBySource } from './nozzle-rack-readiness.js'
import { amsSlotLabelText } from './print-compatibility.js'
import type { AmsSlotAddress, PrinterStatus } from './printer-contracts.js'
import { isFilamentChangeRunning } from './printer-idle.js'

/** `DevFilamentStep` (`DevDefs.h`), by wire code. */
export const FILAMENT_CHANGE_STEP_LABELS: Readonly<Record<number, string>> = {
  0: 'Idling...',
  1: 'Pause',
  2: 'Heat the nozzle',
  3: 'Cut filament',
  4: 'Pull back current filament',
  5: 'Push new filament into extruder',
  6: 'Grab new filament',
  7: 'Purge old filament',
  8: 'Check filament location',
  9: 'Switch extruder',
  10: 'Switch hotend',
  11: 'Wait for AMS cooling',
  12: 'Switch current filament at Filament Track Switch',
  13: 'Pull back current filament at Filament Track Switch',
  14: 'Switch track at Filament Track Switch',
  // Not a code BambuStudio has ever given this meaning: its "Confirm extruded" has always been 8
  // (`STEP_CONFIRM_EXTRUDED = 0x08`, declared after 0x0E, which is how it was read as the 15th
  // step here). Kept for printers without a direct-feed rack because the paused-print Continue and
  // Retry actions have keyed on this label since they were written, and no capture shows what, if
  // anything, such a printer means by 15. See `isFilamentExtrusionPromptOpen`.
  15: 'Confirm extruded',
  16: 'Nest hotend',
  17: 'Purge filament',
  18: 'Purge residual filament'
}

const PULL_BACK_STEP_LABEL = 'Pull back current filament'
const PUSH_STEP_LABEL = 'Push new filament into extruder'

/**
 * BambuStudio 2.9's meaning for step 15 (`STEP_BATCH_PULL_FILA`). Used only on a printer with a
 * direct-feed rack, the one place it is certain: those printers shipped with 2.9 and unload several
 * slots at once.
 */
export const BATCH_PULL_BACK_STEP_LABEL = 'Batch pull back the filaments'

/** Shown for a change that runs without having named a step yet. */
export const UNNAMED_FILAMENT_STEP_LABEL = 'Changing filament'

const STEP_TEXT_BY_LABEL: Readonly<Record<string, LocalizedText>> = {
  'Idling...': text('filament.step.idling'),
  Pause: text('filament.step.pause'),
  'Heat the nozzle': text('filament.step.heat-nozzle'),
  'Cut filament': text('filament.step.cut'),
  [PULL_BACK_STEP_LABEL]: text('filament.step.pull-back'),
  [PUSH_STEP_LABEL]: text('filament.step.push'),
  'Grab new filament': text('filament.step.grab'),
  'Purge old filament': text('filament.step.purge-old'),
  'Check filament location': text('filament.step.check-location'),
  'Switch extruder': text('filament.step.switch-extruder'),
  'Switch hotend': text('filament.step.switch-hotend'),
  'Wait for AMS cooling': text('filament.step.ams-cooling'),
  'Switch current filament at Filament Track Switch': text('filament.step.track-switch-push'),
  'Pull back current filament at Filament Track Switch': text('filament.step.track-switch-pull'),
  'Switch track at Filament Track Switch': text('filament.step.track-switch-track'),
  'Confirm extruded': text('filament.step.confirm-extruded'),
  'Nest hotend': text('filament.step.nest-hotend'),
  'Purge filament': text('filament.step.purge'),
  'Purge residual filament': text('filament.step.purge-residual'),
  [BATCH_PULL_BACK_STEP_LABEL]: text('filament.step.batch-pull-back'),
  [UNNAMED_FILAMENT_STEP_LABEL]: text('filament.step.changing')
}

/** A step's name to show, or null for a label this version does not know, which is then shown as it is. */
export function filamentChangeStepText(label: string): LocalizedText | null {
  return STEP_TEXT_BY_LABEL[label] ?? null
}

type FilamentChangeStatus = Pick<PrinterStatus, 'filamentChange' | 'ams' | 'externalSpools' | 'nozzleRack'>

/** One of the slots a running change covers. */
export interface FilamentChangeSlot {
  slot: AmsSlotAddress
  label: LocalizedText
  /** The hotend it feeds, counted from 1, on a direct-feed rack; null elsewhere. */
  hotendNumber: number | null
  state: 'done' | 'active' | 'pending'
}

/** Whether every slot of an unload is now waiting for its filament to be pulled out. */
function isBatchPull(status: FilamentChangeStatus): boolean {
  return hasDirectFeedRack(status) && status.filamentChange.currentStepLabel === BATCH_PULL_BACK_STEP_LABEL
}

/**
 * The slots of the running change and how far each has got; empty when none runs or the printer does
 * not name them. While several filaments wait to be pulled out together there is no current slot, and
 * a slot is done once its hotend is empty.
 */
export function filamentChangeSlots(status: FilamentChangeStatus | null | undefined): FilamentChangeSlot[] {
  if (!status || !isFilamentChangeRunning(status)) return []
  const { slots = [], currentSlotIndex = null } = status.filamentChange
  const pulledTogether = isBatchPull(status)

  return slots.map((slot, index) => {
    const { address, tool } = hasDirectFeedRack(status) ? rackToolServedBySource(status, slot) : { address: null, tool: null }
    const stateInTurn = currentSlotIndex === null || index > currentSlotIndex ? 'pending' : index < currentSlotIndex ? 'done' : 'active'
    return {
      slot,
      label: isExternalTrayIndex(slot.amsId) ? printerExternalSpoolLabelText(status, slot.amsId) : amsSlotLabelText(slot.amsId, slot.slotId),
      hotendNumber: address === null ? null : address + 1,
      state: pulledTogether ? (tool?.filamentAtInlet === true ? 'active' : 'done') : stateInTurn
    }
  })
}

/**
 * What someone has to do at the printer for the change to go on, or null when it goes on by itself.
 *
 * The built-in AMS of an H3C feeds a filament but cannot pull it back, that of a P3C does neither, and
 * an external spool is always moved by hand (`filament_step_style`, `BuilderFilamentChangeStatus.cpp`).
 */
export function filamentHandPrompt(status: FilamentChangeStatus | null | undefined): LocalizedText | null {
  if (!status || !hasDirectFeedRack(status)) return null
  const slots = filamentChangeSlots(status)

  if (isBatchPull(status)) {
    const waiting = slots.filter((entry) => entry.state === 'active').map((entry) => entry.hotendNumber)
    return waiting.length > 0 ? text('filament.change.pull-several', { slots: waiting.join(', ') }) : null
  }

  const current = slots.find((entry) => entry.state === 'active') ?? (slots.length === 1 ? slots[0] : undefined)
  if (!current || current.hotendNumber === null) return null
  const { slot: { amsId }, hotendNumber: number } = current

  if (status.filamentChange.currentStepLabel === PULL_BACK_STEP_LABEL) {
    if (isExternalTrayIndex(amsId)) return text('filament.change.pull-from-hotend', { number })
    return isRackAmsUnitId(amsId) ? text('filament.change.pull-from-slot', { number }) : null
  }
  if (status.filamentChange.currentStepLabel === PUSH_STEP_LABEL) {
    if (isExternalTrayIndex(amsId)) return text('filament.change.push-into-hotend', { number })
    return isRackAmsUnitId(amsId) && amsId !== AMS_3H_UNIT_ID ? text('filament.change.push-from-slot', { number }) : null
  }
  return null
}

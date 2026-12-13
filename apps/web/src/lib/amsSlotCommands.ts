/**
 * The printer commands behind an AMS slot's quick actions (load, unload, rescan, reset) and the
 * confirmation each one shows. The printer card's slot menu and the print dialog's slot menu both
 * send these, so the two cannot drift on a command's shape or its heater target.
 */
import type { AmsSlot, AmsUnit, PrinterCommand } from '@printstream/shared'
import { resolveFilamentChangeTargetTemp } from './printersViewHelpers'
import { tr } from '../localization/i18n'

export type AmsSlotQuickAction = 'load' | 'unload' | 'rescan' | 'reset'

/** Heater target for load/unload when the slot's filament names no temperature range. */
export const FALLBACK_FILAMENT_CHANGE_TEMP = 220

/**
 * The command for one quick action on one slot. Load and unload heat to the slot's configured
 * filament profile, exactly as the slot editor's own filament buttons do.
 */
export function amsSlotQuickActionCommand(action: AmsSlotQuickAction, unit: AmsUnit, slot: AmsSlot): PrinterCommand {
  const coordinates = { amsId: unit.unitId, slotId: slot.slot }

  switch (action) {
    case 'rescan':
      return { type: 'rescanAmsSlot', ...coordinates }
    case 'reset':
      return { type: 'resetAmsSlot', ...coordinates }
    case 'load':
    case 'unload':
      return {
        type: action === 'load' ? 'loadAmsFilament' : 'unloadAmsFilament',
        ...coordinates,
        extruderId: unit.nozzleId ?? undefined,
        nozzleTemp: resolveFilamentChangeTargetTemp(slot) ?? FALLBACK_FILAMENT_CHANGE_TEMP
      }
  }
}

/**
 * The success toast for a slot quick-action command, or null for any other command. Commands are
 * fire-and-forget, so each message says the request was sent, not that the slot changed.
 */
export function amsSlotQuickActionSuccessMessage(command: PrinterCommand): string | null {
  switch (command.type) {
    case 'rescanAmsSlot':
      return tr('printer.toast.rescan-requested')
    case 'resetAmsSlot':
      return tr('printer.toast.slot-reset')
    case 'loadAmsFilament':
      return tr('printer.toast.filament-load-requested')
    case 'unloadAmsFilament':
      return tr('printer.toast.filament-unload-requested')
    default:
      return null
  }
}

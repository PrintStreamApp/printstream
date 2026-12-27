/**
 * The printer commands behind an AMS slot's quick actions (load, unload, rescan, reset) and the
 * confirmation each one shows. The printer card's slot menu and the print dialog's slot menu both
 * send these, so the two cannot drift on a command's shape or its heater target.
 */
import type { AmsSlot, AmsUnit, ExternalSpool, PrinterCommand, PrinterStatus } from '@printstream/shared'
import { resolveFilamentChangeTargetTemp } from './printersViewHelpers'
import { tr } from '../localization/i18n'

export type AmsSlotQuickAction = 'load' | 'unload' | 'rescan' | 'reset'

/** Heater target for load/unload when the slot's filament names no temperature range. */
export const FALLBACK_FILAMENT_CHANGE_TEMP = 220

type CommandOf<Type extends PrinterCommand['type']> = Extract<PrinterCommand, { type: Type }>
type LoadedSpools = Pick<PrinterStatus, 'ams' | 'externalSpools'>

/** What a load or unload heats the nozzle to for a spool: the middle of its filament's range. */
function filamentChangeTemp(spool: AmsSlot | ExternalSpool): number {
  return resolveFilamentChangeTargetTemp(spool) ?? FALLBACK_FILAMENT_CHANGE_TEMP
}

/**
 * The temperature for pulling back the filament now in a nozzle, which a load sends beside its own:
 * PETG does not come out at the temperature of the PLA that replaces it. Nothing when that nozzle is
 * empty or its filament has no known temperature.
 *
 * @param nozzleId The nozzle the load feeds; null when the printer does not say which.
 */
function pullBackTemp(status: LoadedSpools | undefined, nozzleId: number | null | undefined): { currentNozzleTemp?: number } {
  if (!status) return {}
  const feedsNozzle = (source: { nozzleId: number | null }) => nozzleId == null || source.nozzleId === null || source.nozzleId === nozzleId
  const loaded = status.ams.filter(feedsNozzle).flatMap((unit) => unit.slots).find((slot) => slot.active)
    ?? status.externalSpools.filter(feedsNozzle).find((spool) => spool.active)
  const temperature = resolveFilamentChangeTargetTemp(loaded)
  return temperature === null ? {} : { currentNozzleTemp: temperature }
}

function amsSlotChange(unit: AmsUnit, slot: AmsSlot) {
  return { amsId: unit.unitId, slotId: slot.slot, extruderId: unit.nozzleId ?? undefined, nozzleTemp: filamentChangeTemp(slot) }
}

/**
 * The command that loads an AMS slot, heated for its filament.
 *
 * @param status The printer's live status, which says what the load has to pull out first.
 */
export function loadAmsSlotCommand(unit: AmsUnit, slot: AmsSlot, status: LoadedSpools | undefined): CommandOf<'loadAmsFilament'> {
  return { type: 'loadAmsFilament', ...amsSlotChange(unit, slot), ...pullBackTemp(status, unit.nozzleId) }
}

/** The command that loads an external spool, as {@link loadAmsSlotCommand} does a slot. */
export function loadExternalSpoolCommand(spool: ExternalSpool, status: LoadedSpools | undefined): CommandOf<'loadExternalSpool'> {
  return { type: 'loadExternalSpool', ...externalSpoolChange(spool), ...pullBackTemp(status, spool.nozzleId) }
}

function externalSpoolChange(spool: ExternalSpool) {
  return { amsId: spool.amsId, extruderId: spool.nozzleId ?? undefined, nozzleTemp: filamentChangeTemp(spool) }
}

/**
 * The command for one quick action on one slot.
 *
 * @param status See {@link loadAmsSlotCommand}; the other actions do not look at it.
 */
export function amsSlotQuickActionCommand(action: AmsSlotQuickAction, unit: AmsUnit, slot: AmsSlot, status: LoadedSpools | undefined): PrinterCommand {
  const coordinates = { amsId: unit.unitId, slotId: slot.slot }

  switch (action) {
    case 'rescan':
      return { type: 'rescanAmsSlot', ...coordinates }
    case 'reset':
      return { type: 'resetAmsSlot', ...coordinates }
    case 'load':
      return loadAmsSlotCommand(unit, slot, status)
    case 'unload':
      return { type: 'unloadAmsFilament', ...amsSlotChange(unit, slot) }
  }
}

/** The command that loads or unloads an external spool, heated for its filament. */
export function externalSpoolChangeCommand(action: 'load' | 'unload', spool: ExternalSpool, status: LoadedSpools | undefined): PrinterCommand {
  return action === 'load' ? loadExternalSpoolCommand(spool, status) : { type: 'unloadExternalSpool', ...externalSpoolChange(spool) }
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
    case 'loadExternalSpool':
      return tr('printer.toast.filament-load-requested')
    case 'unloadAmsFilament':
    case 'unloadExternalSpool':
      return tr('printer.toast.filament-unload-requested')
    default:
      return null
  }
}

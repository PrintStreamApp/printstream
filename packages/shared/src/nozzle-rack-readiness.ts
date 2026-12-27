/**
 * When a direct-feed nozzle rack (H3C, P3C) may be moved, fed or emptied.
 *
 * None of these commands has been tried on a real printer, so a state the printer has not reported
 * refuses just as a bad one does. The rules follow BambuStudio's hotend page: `BlockIfBusy`
 * (`ResolverDeviceState.cpp`) for what the printer is doing, and `can_load` / `can_unload`
 * (`PageHotend.cpp`) for the hotend a slot feeds. The API enforces them and the web shows the same
 * reasons, both through the availability functions in `printer-actions.ts`,
 * `nozzle-rack-hotend-actions.ts` and `filament-weight.ts`.
 */
import { AMS_3H_UNIT_ID, amsTrayIndex, isExternalTrayIndex, isRackAmsUnitId, VIRTUAL_TRAY_DEPUTY_ID } from './ams-tray-index.js'
import { text, type LocalizedText } from './messages/catalogs.js'
import { hasDirectFeedRack, isRackHotend, rackToolServedBySlot } from './nozzle-rack.js'
import type { AmsSlotAddress, NozzleRackSlot, PrinterStatus } from './printer-contracts.js'
import { isFilamentChangeRunning, isKnownIdleStage } from './printer-idle.js'

/** What keeps a direct-feed rack from being used: a job, a filament change, or the rack itself. */
export type DirectRackObstacle = 'job' | 'filamentChange' | 'rack'

type RackActivity =
  Pick<PrinterStatus, 'stage' | 'filamentChange'>
  & Partial<Pick<PrinterStatus, 'nozzleRack'>>

type RackSources = Pick<PrinterStatus, 'ams' | 'externalSpools'> & Partial<Pick<PrinterStatus, 'nozzleRack'>>

/**
 * Whether the printer is busy with a job, a running self-calibration included (see `isKnownIdleStage`).
 * A paused print counts, because `is_in_printing_status` lists `PAUSE`, and so does a stage that was
 * never reported, because it may hide one.
 */
export function isPrinterBusyWithJob(status: Pick<PrinterStatus, 'stage'>): boolean {
  return !isKnownIdleStage(status.stage)
}

/**
 * The first thing in the way of using a direct-feed rack, or null when the printer reports an idle
 * stage, no filament change, and a rack at rest with no job and no hotend being read. `unknown` is
 * not idle, and a missing job or reading count is not zero: all three go back to unknown when the
 * printer drops offline (`staleNozzleRack`), so nothing is sent until fresh reports arrive.
 */
export function directRackObstacle(status: RackActivity): DirectRackObstacle | null {
  if (isPrinterBusyWithJob(status)) return 'job'
  if (isFilamentChangeRunning(status)) return 'filamentChange'
  const rack = status.nozzleRack
  return rack?.status === 'idle' && rack.job === 0 && rack.readingCount === 0 ? null : 'rack'
}

/** Why the rack must not be moved now, in the words the rack dialog uses; null when it may. */
export function directRackMotionRefusal(status: RackActivity): LocalizedText | null {
  switch (directRackObstacle(status)) {
    case 'job':
      return text('printer.action-blocked.finish-stop-print-moving-nozzle-rack')
    case 'filamentChange':
      return text('printer.action-blocked.finish-filament-change-moving-nozzle-rack')
    case 'rack':
      return text('printer.action-blocked.wait-nozzle-rack-finish-current-operation')
    case null:
      return null
  }
}

/**
 * Whether this printer has a hotend per slot, also before it has reported its rack: the built-in AMS
 * and the external holders below 254 exist on no other printer. Its slots must never fall back to
 * the looser rules of a printer that feeds every slot through one toolhead.
 */
export function feedsHotendsDirectly(status: RackSources): boolean {
  return hasDirectFeedRack(status)
    || status.ams.some((unit) => isRackAmsUnitId(unit.unitId))
    || status.externalSpools.some((spool) => spool.amsId < VIRTUAL_TRAY_DEPUTY_ID)
}

/** Why a spool must not be loaded or unloaded while the printer is busy with something else. */
function busyRefusal(status: RackActivity): LocalizedText | null {
  switch (directRackObstacle(status)) {
    case 'job':
      return status.stage === 'paused'
        ? text('printer.action-blocked.spool-change-paused')
        : text('printer.action-blocked.spool-change-needs-idle')
    case 'filamentChange':
      return text('printer.action-blocked.current-extruder-busy-changing-filament')
    case 'rack':
      return text('printer.action-blocked.wait-nozzle-rack-finish-current-operation')
    case null:
      return null
  }
}

/** The rack position a slot or external holder feeds, with what is there now. */
export function rackToolServedBySource(status: RackSources, source: AmsSlotAddress): ReturnType<typeof rackToolServedBySlot> {
  const unit = status.ams.find((entry) => entry.unitId === source.amsId)
  const trayIndex = unit ? amsTrayIndex(unit.type, unit.unitId, source.slotId) : source.amsId
  return rackToolServedBySlot({ nozzleRack: status.nozzleRack ?? null }, trayIndex, source)
}

/** Whether the filament now in a hotend came from this slot or holder. */
function isFedFrom(hotend: NozzleRackSlot, source: AmsSlotAddress): boolean {
  // An external holder has one spool, so its id alone names it.
  return hotend.feedingSlot?.amsId === source.amsId
    && (isExternalTrayIndex(source.amsId) || hotend.feedingSlot.slotId === source.slotId)
}

/**
 * Whether this is an H3C's TPU285 hotend and its built-in AMS slot. BambuStudio binds such a hotend to
 * its external holder alone (`DevNozzleSystemParser::sTraverseBindAmsSlot`), except while its filament
 * did come from that slot. The P3C has no such rule.
 */
function takesExternalSpoolOnly(hotend: NozzleRackSlot, source: AmsSlotAddress): boolean {
  return source.amsId === AMS_3H_UNIT_ID && hotend.flow === 'tpu-285' && !isFedFrom(hotend, source)
}

/** Whether a source is an AMS attached beside the rack, which can pull its own filament back. */
function isAttachedAms(amsId: number): boolean {
  return !isExternalTrayIndex(amsId) && !isRackAmsUnitId(amsId)
}

/**
 * Why what the hotend already holds rules out this load or unload.
 *
 * BambuStudio unloads only a slot that is loaded, and loads only into a hotend with nothing at its
 * inlet. The one exception is its dialog for an attached AMS, which may swap between its own slots.
 */
function loadedFilamentRefusal(hotend: NozzleRackSlot, action: 'load' | 'unload', source: AmsSlotAddress): LocalizedText | null {
  const feeding = hotend.feedingSlot ?? null
  const fedFromElsewhere = feeding !== null && !isFedFrom(hotend, source)

  if (action === 'unload') {
    if (hotend.filamentAtInlet !== true) return text('printer.action-blocked.hotend-holds-no-filament')
    return fedFromElsewhere ? text('printer.action-blocked.hotend-loaded-from-other-spool') : null
  }

  if (hotend.filamentAtInlet !== true) return null
  if (!fedFromElsewhere) return text('printer.action-blocked.selected-filament-source-already-loaded')
  const swapsWithinAttachedAms = isAttachedAms(source.amsId) && isAttachedAms(feeding.amsId)
  return swapsWithinAttachedAms ? null : text('printer.action-blocked.hotend-loaded-from-other-spool')
}

/**
 * Why a spool must not be loaded from, or unloaded to, this slot or external holder of a direct-feed
 * rack; null when the printer vouches for everything the command relies on.
 *
 * @param source The AMS slot, or an external holder by its virtual tray id with slot 0.
 */
export function rackSpoolChangeRefusal(
  status: RackActivity & RackSources,
  action: 'load' | 'unload',
  source: AmsSlotAddress
): LocalizedText | null {
  const busy = busyRefusal(status)
  if (busy) return busy

  const { address, tool } = rackToolServedBySource(status, source)
  // An attached AMS no hotend lists may be plugged in anywhere; BambuStudio offers nothing for it.
  if (address === null) return text('printer.action-blocked.slot-hotend-not-reported')
  if (!tool || tool.presenceReported !== true) return text('printer.action-blocked.hotend-not-there')
  if (!isRackHotend(tool)) return text('printer.action-blocked.position-holds-tool')
  if (tool.health !== 'normal') return text('printer.action-blocked.hotend-not-confirmed-healthy')
  if (action === 'load' && takesExternalSpoolOnly(tool, source)) return text('printer.action-blocked.tpu285-hotend-external-only')
  return loadedFilamentRefusal(tool, action, source)
}

/**
 * Whether two of these slots feed one hotend, which includes naming a slot twice. One hotend holds one
 * filament, so such a request cannot mean what it says. A slot whose hotend is unknown never matches.
 */
export function slotsShareHotend(status: RackSources, slots: readonly AmsSlotAddress[]): boolean {
  const addresses = slots.map((slot) => rackToolServedBySource(status, slot).address).filter((address) => address !== null)
  const names = slots.map((slot) => `${slot.amsId}:${slot.slotId}`)
  return new Set(addresses).size < addresses.length || new Set(names).size < names.length
}

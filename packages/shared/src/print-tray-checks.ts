/**
 * Whether a print's chosen slots can be printed from at all: the slot must be one the printer has,
 * and on a direct-feed nozzle rack (H3C, P3C) every used filament needs one, because there the slot
 * decides the hotend, and that hotend has to be in the printer.
 *
 * The rack itself can stop a print too: a tool that came off its holder, or no docking calibration.
 *
 * Unlike the material, size and flow checks these are never waived: no answer from the user makes a
 * print from a missing hotend work. The API refuses with these sentences before anything is uploaded
 * and again right before the start command, and the print dialogs show the same ones.
 *
 * Counterpart: `findPrintNozzleDiameterIssues` (`nozzle-rack.ts`) grades the size and flow of a
 * hotend that is there, and only warns about one the printer does not vouch for.
 */
import { amsTrayIndex, isExternalTrayIndex, isRackAmsUnitId, trayIndexToAmsSlot, VIRTUAL_TRAY_DEPUTY_ID } from './ams-tray-index.js'
import { text, type LocalizedText } from './messages/catalogs.js'
import { hasDirectFeedRack, isRackHotend, rackSlotAtAddress, rackToolServedBySlot } from './nozzle-rack.js'
import { printerModelHasDirectRack } from './printer-capabilities.js'
import type { PrinterStatus } from './printer-contracts.js'

export type PrintTrayIssueKind =
  /** A used filament has no slot, on a printer whose slot decides the hotend. */
  | 'unmapped'
  /** The printer does not report the chosen slot or external holder. */
  | 'notReported'
  /** The hotend the slot feeds is reported missing. */
  | 'hotendMissing'
  /** The position the slot feeds holds a cutter, pen, laser or fan. */
  | 'notAHotend'
  /** The position the slot feeds has not completed docking calibration, though another one has. */
  | 'positionNotCalibrated'
  /** A tool came off its holder somewhere in the rack, whether this print uses it or not. */
  | 'toolDetached'
  /** No position of the rack has completed docking calibration. */
  | 'dockingNotCalibrated'

export interface PrintTrayIssue {
  kind: PrintTrayIssueKind
  /** 1-based project filament; null when the file does not say which filaments it uses. */
  filamentId: number | null
  /** Zero-based rack position, for the kinds that are about one position. */
  hotendAddress: number | null
}

export interface PrintTrayCheckInput {
  printerModel: string | null | undefined
  status: Pick<PrinterStatus, 'online' | 'ams' | 'externalSpools' | 'nozzleRack'> | null | undefined
  /** The filaments the plate prints; null when the file could not be read or does not say. */
  plateFilaments: ReadonlyArray<{ id: number }> | null
  /** Positional over the project's filaments, as `ams_mapping` is. */
  amsMapping: readonly number[] | null | undefined
  /** Whether the file is a project whose filaments need slots; a plain G-code file does not say. */
  needsMapping: boolean
}

/** A filament with the slot chosen for it, or no slot. */
interface ChosenTray {
  filamentId: number | null
  trayIndex: number | null
}

/**
 * The slots to check. Only the plate's own filaments count when they are known: the dialogs write 0
 * for a filament the plate does not use. Without that list a 0 says nothing, so it is left out.
 */
function chosenTrays(input: PrintTrayCheckInput): ChosenTray[] {
  const mapping = input.amsMapping ?? []
  if (input.plateFilaments) {
    return input.plateFilaments.map(({ id }) => {
      const trayIndex = mapping[id - 1]
      return { filamentId: id, trayIndex: trayIndex !== undefined && trayIndex >= 0 ? trayIndex : null }
    })
  }
  const named = mapping.filter((trayIndex) => trayIndex > 0).map((trayIndex) => ({ filamentId: null, trayIndex }))
  return mapping.some((trayIndex) => trayIndex >= 0) ? named : [{ filamentId: null, trayIndex: null }]
}

/** Every tray index this printer reports, AMS slots and external holders alike. */
function reportedTrays(status: NonNullable<PrintTrayCheckInput['status']>): ReadonlySet<number> {
  return new Set([
    ...status.ams.flatMap((unit) => unit.slots.map((slot) => amsTrayIndex(unit.type, unit.unitId, slot.slot))),
    ...status.externalSpools.map((spool) => spool.amsId)
  ])
}

/** Whether a tray index exists only on a printer with a direct-feed rack: its built-in AMS or a holder below 254. */
function isRackOnlyTray(trayIndex: number): boolean {
  if (isExternalTrayIndex(trayIndex)) return trayIndex < VIRTUAL_TRAY_DEPUTY_ID
  return isRackAmsUnitId(trayIndexToAmsSlot(trayIndex)?.amsId ?? -1)
}

/**
 * Whether the printer says this position still needs docking calibration while others are done. When none
 * is, the whole rack is refused with one sentence instead ({@link findRackPrintIssues}).
 */
function isPositionUncalibrated(status: Pick<PrinterStatus, 'nozzleRack'>, address: number): boolean {
  const calibrated = status.nozzleRack?.dockingCalibratedPositions ?? []
  return calibrated.length > 0 && !calibrated.includes(address)
}

/**
 * What is wrong with the hotend a slot feeds, or null when it is there or cannot be told.
 *
 * A position counts as empty only when the printer sent its presence list. One it leaves out of the
 * list is empty too, unless a tool on the toolhead has not said where it belongs: that could be it.
 */
function hotendIssue(status: Pick<PrinterStatus, 'nozzleRack'>, trayIndex: number): Pick<PrintTrayIssue, 'kind' | 'hotendAddress'> | null {
  const ref = trayIndexToAmsSlot(trayIndex)
  if (!ref) return null
  const { address, tool } = rackToolServedBySlot(status, trayIndex, { amsId: ref.amsId, slotId: ref.slotId ?? 0 })
  if (address === null) return null
  if (tool) {
    if (!isRackHotend(tool)) return { kind: 'notAHotend', hotendAddress: address }
    return isPositionUncalibrated(status, address) ? { kind: 'positionNotCalibrated', hotendAddress: address } : null
  }

  const tools = status.nozzleRack?.nozzles ?? []
  const listed = rackSlotAtAddress(status, address)
  const presenceKnown = listed ? listed.presenceReported === true : tools.some((slot) => slot.presenceReported === true)
  const strayOnToolhead = tools.some((slot) => slot.present && !slot.onRack && slot.address === null)
  return presenceKnown && !strayOnToolhead ? { kind: 'hotendMissing', hotendAddress: address } : null
}

/**
 * Why nothing can print from this slot of a direct-feed rack: its hotend is reported missing, or its
 * position holds another tool or is not calibrated. BambuStudio's slot picker disables the same slots
 * (`HotendSlotState`). Null when it can print, and on every other printer.
 */
export function findSlotHotendIssue(status: Pick<PrinterStatus, 'nozzleRack'>, trayIndex: number): PrintTrayIssue | null {
  const issue = hasDirectFeedRack(status) ? hotendIssue(status, trayIndex) : null
  return issue && { filamentId: null, ...issue }
}

/** Whether {@link findSlotHotendIssue} finds one. The automatic spool choice leaves such a slot out. */
export function slotCannotPrint(status: Pick<PrinterStatus, 'nozzleRack'>, trayIndex: number): boolean {
  return findSlotHotendIssue(status, trayIndex) !== null
}

/**
 * What stops any print on this rack, whichever slots it uses, as in BambuStudio's
 * `SelectMachineDialog::CheckErrorRackStatus`. Both need the printer to say so: a bitmap it leaves out
 * never refuses.
 *
 * A detached tool is one its holder is connected for and the presence list leaves out. A tool on the
 * toolhead has left its place on purpose, so a position it claims is not judged, and none is while the
 * tool there has not said where it belongs.
 */
export function findRackPrintIssues(status: Pick<PrinterStatus, 'nozzleRack'>): PrintTrayIssue[] {
  const rack = status.nozzleRack
  if (rack?.layout !== 'direct') return []

  const mounted = rack.nozzles.filter((slot) => slot.present && !slot.onRack)
  const isExplained = (address: number | null) => mounted.some((slot) => slot.address === null || slot.address === address)
  const detached = rack.nozzles.filter((slot) => slot.onRack && !slot.present && slot.presenceReported === true
    && slot.toolConnected === true && !isExplained(slot.address))
  if (detached.length > 0) {
    return detached.map((slot) => ({ kind: 'toolDetached', filamentId: null, hotendAddress: slot.address ?? slot.nozzleId }))
  }
  return rack.dockingCalibratedPositions?.length === 0 ? [{ kind: 'dockingNotCalibrated', filamentId: null, hotendAddress: null }] : []
}

/**
 * Everything that stops this print from using its chosen slots; empty when they can be printed from.
 *
 * A printer that feeds its slots through one toolhead accepts every mapping it always did. The one
 * refusal there is a slot that exists only on a nozzle rack. A printer that is offline has no slots to
 * compare with, so only a missing choice is reported.
 */
export function findPrintTrayIssues(input: PrintTrayCheckInput): PrintTrayIssue[] {
  const slotDecidesHotend = hasDirectFeedRack(input.status) || printerModelHasDirectRack(input.printerModel ?? '')
  const status = input.status?.online === true ? input.status : null
  const reported = status ? reportedTrays(status) : null

  const slotIssues = chosenTrays(input).flatMap(({ filamentId, trayIndex }): PrintTrayIssue[] => {
    if (trayIndex === null) {
      return slotDecidesHotend && input.needsMapping ? [{ kind: 'unmapped', filamentId, hotendAddress: null }] : []
    }
    if (!status || !reported) return []
    const mustBeReported = slotDecidesHotend || isRackOnlyTray(trayIndex)
    if (mustBeReported && !reported.has(trayIndex)) return [{ kind: 'notReported', filamentId, hotendAddress: null }]

    const issue = slotDecidesHotend ? hotendIssue(status, trayIndex) : null
    return issue ? [{ ...issue, filamentId }] : []
  })
  // A slot's own problem comes first: the API answers with one sentence, and that one names the choice.
  const named = new Set(slotIssues.map((issue) => issue.hotendAddress))
  const unnamedRackIssues = status ? findRackPrintIssues(status).filter((issue) => issue.hotendAddress === null || !named.has(issue.hotendAddress)) : []
  return [...slotIssues, ...unnamedRackIssues]
}

/** The sentence for one issue, naming the filament or the hotend by the number the user sees. */
export function printTrayIssueText(issue: PrintTrayIssue): LocalizedText {
  switch (issue.kind) {
    case 'unmapped':
      return issue.filamentId === null
        ? text('error.print.no-slot-chosen')
        : text('error.print.filament-without-slot', { number: issue.filamentId })
    case 'notReported':
      return issue.filamentId === null
        ? text('error.print.slot-not-reported')
        : text('error.print.filament-slot-not-reported', { number: issue.filamentId })
    case 'hotendMissing':
      return text('error.print.slot-hotend-missing', { number: (issue.hotendAddress ?? 0) + 1 })
    case 'notAHotend':
      return text('error.print.slot-tool-not-hotend', { number: (issue.hotendAddress ?? 0) + 1 })
    case 'positionNotCalibrated':
      return text('error.print.slot-hotend-not-calibrated', { number: (issue.hotendAddress ?? 0) + 1 })
    case 'toolDetached':
      return text('error.print.rack-tool-detached', { number: (issue.hotendAddress ?? 0) + 1 })
    case 'dockingNotCalibrated':
      return text('error.print.rack-docking-not-calibrated')
  }
}

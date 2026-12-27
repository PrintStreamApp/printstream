/**
 * Which hotend a filament source feeds on a direct-feed nozzle rack (H3C, P3C).
 *
 * On those machines every hotend keeps its own filament path, so choosing a slot chooses the
 * hotend: slot `n` of the rack-built AMS and external spool `255 - n` both feed hotend `n`. An AMS
 * attached beside the rack can be plugged into any hotend, which only the hotend's own `bind_ams`
 * list says; without it such a slot resolves to nothing rather than to a guess. Mirrors BambuStudio's
 * `DevAmsTray::get_nozzle_pos_id` and `s_resolve_mapped_nozzle_addr_id`.
 */
import { isExternalTrayIndex, isRackAmsUnitId, trayIndexToAmsSlot, VIRTUAL_TRAY_MAIN_ID } from './ams-tray-index.js'
import { text, type LocalizedText } from './messages/catalogs.js'
import {
  buildRequiredNozzleDiametersByExtruder,
  externalSpoolLabelText,
  findNozzleDiameterCompatibilityIssues,
  formatNozzleLabel,
  normalizeNozzleDiameter,
  nozzleIssueSpecLabel,
  resolvePrinterNozzleDiameters,
  type NozzleDiameterCompatibilityIssue,
  type PrinterNozzleDiameterSelection
} from './print-compatibility.js'
import { findFittedNozzleFlowIssues } from './nozzle-flow-check.js'
import { printerModelHasDualNozzles } from './printer-capabilities.js'
import type { NozzleRackSlot, PrinterNozzleFlow, PrinterStatus } from './printer-contracts.js'

/** The least of a printer's status that says how its rack is built; a slice of the status will do. */
type RackLayoutSource = { nozzleRack?: Pick<NonNullable<PrinterStatus['nozzleRack']>, 'layout'> | null }

/** Whether this printer's rack feeds each hotend directly, rather than through one toolhead path. */
export function hasDirectFeedRack(status: RackLayoutSource | null | undefined): boolean {
  return status?.nozzleRack?.layout === 'direct'
}

/** Zero-based rack position a tray feeds, or null when the tray does not belong to one hotend. */
export function rackAddressForTray(trayIndex: number): number | null {
  if (isExternalTrayIndex(trayIndex)) return VIRTUAL_TRAY_MAIN_ID - trayIndex
  const ref = trayIndexToAmsSlot(trayIndex)
  return ref && isRackAmsUnitId(ref.amsId) ? ref.slotId : null
}

/**
 * Whether a rack position holds a hotend rather than a cutter, pen, laser or fan. Everything that
 * prints, calibrates, loads or slices asks this; moving a tool does not, because BambuStudio picks up
 * and puts back any tool (`build_hotend_menu_actions`).
 */
export function isRackHotend(slot: Pick<NozzleRackSlot, 'tool'>): boolean {
  return (slot.tool ?? 'nozzle') === 'nozzle'
}

/** The hotend a tray feeds on a direct-feed rack, wherever it is now; null when empty or unknown. */
export function rackHotendForTray(
  status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined,
  trayIndex: number
): NozzleRackSlot | null {
  const rack = status?.nozzleRack
  if (rack?.layout !== 'direct') return null
  const address = rackAddressForTray(trayIndex)
  if (address === null) return null
  // A mounted hotend reports id 0, so only a parked one can stand in for a missing address.
  return rack.nozzles.find((slot) => slot.present && isRackHotend(slot)
    && (slot.address ?? (slot.onRack ? slot.nozzleId : null)) === address) ?? null
}

/**
 * Zero-based rack position a tray feeds on THIS printer: its fixed position when it has one, else
 * the hotend whose attached-AMS list names the tray's unit. Null when the printer has not said.
 */
export function rackAddressFedByTray(
  status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined,
  trayIndex: number
): number | null {
  const rack = status?.nozzleRack
  if (rack?.layout !== 'direct') return null
  const fixedAddress = rackAddressForTray(trayIndex)
  if (fixedAddress !== null) return fixedAddress

  const unitId = trayIndexToAmsSlot(trayIndex)?.amsId
  if (unitId === undefined) return null
  // A hotend carries its list with it, so mounted and parked ones are both searched.
  return rack.nozzles.find((slot) => slot.address !== null && slot.boundAmsIds?.includes(unitId))?.address ?? null
}

/**
 * The rack position a hotend belongs to, or null for one fixed to a toolhead. A mounted hotend reports
 * id 0, so only a parked one's id can stand in for a missing address.
 */
export function nozzleRackPosition(slot: NozzleRackSlot): number | null {
  return slot.address ?? (slot.onRack ? slot.nozzleId : null)
}

/**
 * Whatever the rack reports at a position, present or not and hotend or not; null when it reports
 * nothing there. A report can list a position twice, as the tool now on the toolhead and as the place
 * it left, so the one that is present wins.
 */
export function rackSlotAtAddress(
  status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined,
  address: number
): NozzleRackSlot | null {
  const atAddress = (status?.nozzleRack?.nozzles ?? []).filter((slot) => nozzleRackPosition(slot) === address)
  return atAddress.find((slot) => slot.present) ?? atAddress[0] ?? null
}

/** The hotend a tray feeds, counting an AMS attached beside the rack; null when empty or unknown. */
export function rackHotendFedByTray(
  status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined,
  trayIndex: number
): NozzleRackSlot | null {
  const address = rackAddressFedByTray(status, trayIndex)
  if (address === null) return null
  const slot = rackSlotAtAddress(status, address)
  return slot?.present && isRackHotend(slot) ? slot : null
}

/**
 * The position a slot feeds and what is there now, counting a tool on the toolhead that reports no
 * position of its own.
 *
 * Such a tool leaves its slot looking empty. Its `snow` field then places it: it names the slot
 * feeding the hotend, and is the first thing BambuStudio binds a hotend to a slot by
 * (`DevNozzleSystemParser::sTraverseBindAmsSlot`).
 *
 * @returns `address` null when the printer has not said which position the slot feeds; `tool` null
 *   when it reports nothing present there. The tool may be something other than a hotend.
 */
export function rackToolServedBySlot(
  status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined,
  trayIndex: number,
  slot: { amsId: number; slotId: number }
): { address: number | null; tool: NozzleRackSlot | null } {
  const address = rackAddressFedByTray(status, trayIndex)
  // A slot number the built-in AMS does not have runs into the other unit's tray numbers.
  const isSlotOfRackAms = !isRackAmsUnitId(slot.amsId) || address === slot.slotId
  if (address === null || !isSlotOfRackAms) return { address: null, tool: null }

  const placed = rackSlotAtAddress(status, address)
  if (placed?.present) return { address, tool: placed }

  const mountedUnplaced = status?.nozzleRack?.nozzles.find((tool) => tool.present && !tool.onRack && tool.address === null
    && tool.feedingSlot?.amsId === slot.amsId && tool.feedingSlot.slotId === slot.slotId) ?? null
  return { address, tool: mountedUnplaced }
}

/**
 * Whether a pressure-advance profile can be filed for this slot. A profile belongs to one nozzle,
 * and on a direct-feed rack that is the slot's own hotend: when the printer has not said which one
 * an attached AMS feeds, or what it is, there is nothing to file it under, so the control is left
 * out rather than shown with an error. Every other printer always can.
 */
export function slotHasPressureAdvanceNozzle(
  status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined,
  trayIndex: number
): boolean {
  if (!hasDirectFeedRack(status)) return true
  const hotend = rackHotendFedByTray(status, trayIndex)
  return Boolean(hotend?.diameter && hotend.typeCode)
}

/**
 * How an external spool holder is named on this printer. A nozzle rack has one holder per hotend
 * and names each by the hotend's number, however many holders it reports: two holders on a rack are
 * "Ext-1" and "Ext-9", never the left and right of a dual-nozzle printer.
 */
export function printerExternalSpoolLabelText(
  status: (RackLayoutSource & { externalSpools: readonly unknown[] }) | null | undefined,
  amsId: number
): LocalizedText {
  if (hasDirectFeedRack(status)) return rackExternalSpoolLabelText(amsId)
  return externalSpoolLabelText(amsId, status?.externalSpools.length ?? 1)
}

/** The 1-based hotend a direct-feed rack's external spool holder belongs to. */
export function rackExternalSpoolNumber(amsId: number): number {
  return VIRTUAL_TRAY_MAIN_ID - amsId + 1
}

/** The name of a direct-feed rack's external spool holder ("Ext-3"). */
export function rackExternalSpoolLabelText(amsId: number): LocalizedText {
  return text('printer.external-spool.numbered', { number: rackExternalSpoolNumber(amsId) })
}

/**
 * A hotend's size, when the printer vouches for it. A hotend it marks unreliable (`stat` bit 0) or
 * anything but healthy may be reporting a stale or made-up size, so that size counts as unknown:
 * it warns, and never refuses a print or steers the spool choice. BambuStudio leaves such hotends
 * out of what it counts as installed and offers a re-read (`SelectMachine.cpp`).
 */
export function trustedRackHotendDiameter(hotend: NozzleRackSlot | null | undefined): string | null {
  if (!hotend || hotend.infoReliable === false) return null
  if (hotend.health != null && hotend.health !== 'normal') return null
  return normalizeNozzleDiameter(hotend.diameter)
}

/** A hotend's flow, on the same terms as {@link trustedRackHotendDiameter}; null when unknown. */
export function trustedRackHotendFlow(hotend: NozzleRackSlot | null | undefined): PrinterNozzleFlow | null {
  return trustedRackHotendDiameter(hotend) === null ? null : hotend?.flow ?? null
}

/**
 * The rack as it must be remembered once the printer drops offline: what it holds stays on screen,
 * but what it is DOING is no longer known. Status, job and reading count go back to "not reported",
 * and so does the docking calibration, which can be run while we cannot see it. So a command that needs a definite idle rack waits for a fresh report after reconnecting, while a
 * later partial report still fills in only the fields it carries.
 */
export function staleNozzleRack<Rack extends NonNullable<PrinterStatus['nozzleRack']>>(rack: Rack | null): Rack | null {
  return rack ? { ...rack, status: 'unknown', readingCount: null, readingIndex: null, steps: [], job: null, dockingCalibratedPositions: null } : null
}

export interface PrintNozzleDiameterInput {
  status: Pick<PrinterStatus, 'nozzles' | 'nozzleRack'> | null | undefined
  /** Sizes saved on the printer, used for an extruder whose size the printer does not report. */
  savedNozzleDiameters: readonly PrinterNozzleDiameterSelection[] | null | undefined
  /** The filaments the plate prints, with the nozzle size each was sliced for when known. */
  plateFilaments: ReadonlyArray<{ id: number; nozzleId?: number | null; nozzleDiameter?: string | null; nozzleFlow?: PrinterNozzleFlow | null }>
  /** Every nozzle size the plate was sliced for. */
  plateNozzleSizes: readonly string[] | null
  /** Positional over the project's filaments, as `ams_mapping` is. */
  amsMapping: readonly number[] | null | undefined
}

/**
 * Where a print needs a nozzle the printer would not use: another size, or another flow. The one rule behind both the print dialog's warning and the dispatch refusal.
 *
 * Most printers print with what is fitted to each extruder. A direct-feed rack prints each filament
 * with the hotend its slot feeds, so there the chosen slots are graded and the mounted nozzle means
 * nothing. An issue with no `selectedDiameter` means the size is unknown, which warns but must not
 * refuse. A slot whose hotend we cannot place raises nothing.
 *
 * Flow is compared only when the sliced file and the nozzle both state one, so a file that records
 * none is never held back. BambuStudio refuses the same print
 * ("no matched hotends", `SelectMachineDialog::CheckErrorExtruderNozzleWithSlicing`).
 */
export function findPrintNozzleDiameterIssues(input: PrintNozzleDiameterInput): NozzleDiameterCompatibilityIssue[] {
  if (!hasDirectFeedRack(input.status)) {
    const sizeIssues = findNozzleDiameterCompatibilityIssues(
      buildRequiredNozzleDiametersByExtruder(input.plateFilaments, input.plateNozzleSizes),
      resolvePrinterNozzleDiameters(input.status, input.savedNozzleDiameters)
    ).flatMap((issue) => gradeAgainstSharedPathRack(input.status, issue))
    return [...sizeIssues, ...findSharedPathRackFlowIssues(input, sizeIssues), ...findFittedNozzleFlowIssues({ ...input, sizeIssues })]
  }

  const onlySize = input.plateNozzleSizes?.length === 1 ? input.plateNozzleSizes[0] : null
  const issues = new Map<number, NozzleDiameterCompatibilityIssue>()
  for (const filament of input.plateFilaments) {
    const requiredDiameter = normalizeNozzleDiameter(filament.nozzleDiameter ?? onlySize)
    const trayIndex = input.amsMapping?.[filament.id - 1]
    if (!requiredDiameter || trayIndex === undefined || trayIndex < 0) continue

    const hotendAddress = rackAddressFedByTray(input.status, trayIndex)
    if (hotendAddress === null || issues.has(hotendAddress)) continue
    const hotend = rackHotendFedByTray(input.status, trayIndex)
    const selectedDiameter = trustedRackHotendDiameter(hotend)
    if (selectedDiameter !== requiredDiameter) {
      issues.set(hotendAddress, { extruderId: 0, hotendAddress, requiredDiameter, selectedDiameter })
      continue
    }

    const selectedFlow = trustedRackHotendFlow(hotend)
    if (filament.nozzleFlow && selectedFlow && filament.nozzleFlow !== selectedFlow) {
      issues.set(hotendAddress, { extruderId: 0, hotendAddress, requiredDiameter, selectedDiameter, requiredFlow: filament.nozzleFlow, selectedFlow })
    }
  }
  return [...issues.values()]
}

/** The H2C extruder that takes its hotends from the rack: the right one. */
const SHARED_PATH_EXTRUDER_ID = 0

/** Every hotend an H2C's right extruder can print with: the mounted one and those parked in the rack. */
function sharedPathRackHotends(rack: NonNullable<PrinterStatus['nozzleRack']>): NozzleRackSlot[] {
  return rack.nozzles.filter((slot) => slot.present && isRackHotend(slot)
    && (slot.onRack || slot.nozzleId === SHARED_PATH_EXTRUDER_ID))
}

/**
 * The nozzle sizes a printer can print with, one per hotend, null where a size is not known: what is
 * fitted to each extruder, and with a nozzle rack every hotend parked in it too. For showing what a
 * printer offers; {@link findPrintNozzleDiameterIssues} decides whether a print fits.
 */
export function printerHotendDiameters(
  status: PrintNozzleDiameterInput['status'],
  savedNozzleDiameters: PrintNozzleDiameterInput['savedNozzleDiameters']
): Array<string | null> {
  const rack = status?.nozzleRack
  if (rack && hasDirectFeedRack(status)) {
    return rack.nozzles.filter((slot) => slot.present && isRackHotend(slot)).map(trustedRackHotendDiameter)
  }

  const fitted = resolvePrinterNozzleDiameters(status, savedNozzleDiameters)
  if (!rack) return fitted.map((entry) => entry.diameter)
  return [
    ...fitted.filter((entry) => entry.extruderId !== SHARED_PATH_EXTRUDER_ID).map((entry) => entry.diameter),
    ...sharedPathRackHotends(rack).map((slot) => normalizeNozzleDiameter(slot.diameter))
  ]
}

/**
 * A size issue as it stands once an H2C's rack is counted: its right extruder swaps to a parked hotend
 * of the sliced size by itself, so the mounted one alone decides nothing (BambuStudio's
 * `CollectNozzles`, "no need to check right extruder nozzle when using nozzle rack"). A hotend whose
 * size is not known could be the match, which leaves an unknown size: that warns and never refuses.
 * Every other extruder and printer keeps the issue as it is.
 */
function gradeAgainstSharedPathRack(
  status: PrintNozzleDiameterInput['status'],
  issue: NozzleDiameterCompatibilityIssue
): NozzleDiameterCompatibilityIssue[] {
  const rack = status?.nozzleRack
  if (!rack || issue.extruderId !== SHARED_PATH_EXTRUDER_ID) return [issue]

  const sizes = sharedPathRackHotends(rack).map((slot) => normalizeNozzleDiameter(slot.diameter))
  if (sizes.includes(issue.requiredDiameter)) return []
  if (sizes.includes(null)) return [{ ...issue, selectedDiameter: null }]
  const rackDiameters = [...new Set(sizes.filter((size) => size !== null))].sort()
  return [rackDiameters.length > 0 ? { ...issue, rackDiameters } : issue]
}

/**
 * On an H2C the right extruder prints with whichever of its hotends suits the slice, the mounted
 * one or one parked in the rack, and the printer picks. So a filament sliced for a flow is fine as
 * long as SOME right-hand hotend of its size has that flow, and refused when none does. A hotend
 * whose flow is unknown could be the match, which leaves the print alone.
 */
function findSharedPathRackFlowIssues(
  input: PrintNozzleDiameterInput,
  sizeIssues: readonly NozzleDiameterCompatibilityIssue[]
): NozzleDiameterCompatibilityIssue[] {
  const rack = input.status?.nozzleRack
  const rightExtruderId = SHARED_PATH_EXTRUDER_ID
  if (!rack || sizeIssues.some((issue) => issue.extruderId === rightExtruderId)) return []

  const rightHotends = sharedPathRackHotends(rack)
  for (const filament of input.plateFilaments) {
    const requiredDiameter = normalizeNozzleDiameter(filament.nozzleDiameter)
    if (filament.nozzleId !== rightExtruderId || !requiredDiameter || !filament.nozzleFlow) continue

    const sized = rightHotends.filter((slot) => normalizeNozzleDiameter(slot.diameter) === requiredDiameter)
    const flows = sized.map(trustedRackHotendFlow)
    if (sized.length === 0 || flows.includes(null) || flows.includes(filament.nozzleFlow)) continue
    return [{
      extruderId: rightExtruderId,
      requiredDiameter,
      selectedDiameter: requiredDiameter,
      requiredFlow: filament.nozzleFlow,
      selectedFlow: flows[0]!
    }]
  }
  return []
}

/**
 * Why a nozzle does not fit the sliced file, which decides what the user can do about it:
 * - `slotHotendSize`: the chosen slot feeds a hotend of another size, so another slot is the way out.
 * - `slotHotendFlow`: the same for a hotend of the right size and another flow type.
 * - `flow`: the size fits and the flow type does not, on a printer where no slot chooses the hotend, so
 *   it takes another hotend or a new slice.
 * - `rackHotendSize`: no hotend of an H2C has the size, on its right toolhead or in its rack.
 * - `printerNozzleSize`: the size of the printer's nozzle, as fitted or as saved, is another one.
 */
export type NozzleMismatchCause = 'slotHotendSize' | 'slotHotendFlow' | 'flow' | 'rackHotendSize' | 'printerNozzleSize'

/** The {@link NozzleMismatchCause} of one issue from {@link findPrintNozzleDiameterIssues}. */
export function nozzleMismatchCause(issue: NozzleDiameterCompatibilityIssue): NozzleMismatchCause {
  if (issue.requiredFlow !== undefined) return issue.hotendAddress === undefined ? 'flow' : 'slotHotendFlow'
  if (issue.hotendAddress !== undefined) return 'slotHotendSize'
  return issue.rackDiameters === undefined ? 'printerNozzleSize' : 'rackHotendSize'
}

/**
 * One issue as a clause: "Nozzle: sliced for 0.6 mm, printer is set to 0.4 mm". The one wording for the
 * API's refusal and the queue's reason for skipping a printer.
 *
 * @param printerModel Says whether the printer has a second nozzle, so that a single one is not called
 *   the right one. The report cannot say it: a two-nozzle printer may state the size of only one.
 */
export function nozzleDiameterIssueText(issue: NozzleDiameterCompatibilityIssue, printerModel: string): LocalizedText {
  const isOnlyNozzle = issue.hotendAddress === undefined && issue.extruderId === 0 && !printerModelHasDualNozzles(printerModel)
  const values = {
    nozzle: (isOnlyNozzle ? text('printer.controls.nozzle') : nozzleDiameterIssueLabel(issue)) ?? text('error.print.required-nozzle'),
    // A flow mismatch names size and flow on both sides; a size mismatch names the sizes alone.
    required: nozzleIssueSpecLabel(issue.requiredDiameter, issue.requiredFlow),
    selected: nozzleIssueSpecLabel(issue.selectedDiameter ?? '', issue.selectedFlow)
  }
  switch (nozzleMismatchCause(issue)) {
    case 'printerNozzleSize': return text('error.print.nozzle-size-issue', values)
    case 'rackHotendSize': return text('error.print.rack-size-issue', { ...values, sizes: rackSizesLabel(issue) })
    default: return text('error.print.hotend-size-issue', values)
  }
}

/** The sizes of an H2C's right-hand hotends, as an issue names them: "0.4 mm, 0.6 mm". */
export function rackSizesLabel(issue: NozzleDiameterCompatibilityIssue): string {
  return (issue.rackDiameters ?? []).map((diameter) => `${diameter} mm`).join(', ')
}

/** Names the nozzle an issue is about: "Hotend 3" on a direct-feed rack, else the extruder's nozzle. */
export function nozzleDiameterIssueLabel(
  issue: NozzleDiameterCompatibilityIssue,
  nozzleCount?: number | null
): LocalizedText | null {
  return issue.hotendAddress === undefined
    ? formatNozzleLabel(issue.extruderId, 'long', nozzleCount)
    : text('printer.nozzle-rack.hotend-number', { number: issue.hotendAddress + 1 })
}

/**
 * What a print dialog should say about the hotends a print's slots feed on a direct-feed nozzle
 * rack (H3C, P3C), beyond the nozzle size, which `findPrintNozzleDiameterIssues` owns, and a missing
 * hotend, which `findPrintTrayIssues` refuses.
 *
 * Every finding here is ADVICE. BambuStudio keeps its Send button enabled for the same states
 * (`SelectMachine.cpp`, the `PrintStatus...Warning` group), and none of the fields behind them has
 * been compared with a real printer, so nothing in this module may refuse a print. A state the
 * printer has not reported raises nothing, because a missing field is not a fault.
 */
import { isExternalTrayIndex, isRackAmsUnitId, trayIndexToAmsSlot } from './ams-tray-index.js'
import { text, type LocalizedText } from './messages/catalogs.js'
import { hasDirectFeedRack, isRackHotend, rackAddressFedByTray, rackSlotAtAddress } from './nozzle-rack.js'
import type { AmsSlotAddress, NozzleRackSlot, PrinterStatus } from './printer-contracts.js'

export type RackPrintAdvisoryKind =
  /** The hotend does not answer the printer. */
  | 'hotendFault'
  /** The printer could not identify the hotend, or does not vouch for what it read. */
  | 'hotendUnidentified'
  /** Filament is at the hotend but may not be fully loaded. */
  | 'feedSuspect'
  /** The printer cannot feed this source itself, and it is not loaded yet. */
  | 'notLoaded'
  /** The hotend holds filament from a source that cannot pull it back, and another one is mapped. */
  | 'manualUnload'
  /** The built-in AMS and an attached AMS are both mapped to one hotend. */
  | 'mixedSources'
  /** TPU sits in the position where it can slip out when the hotend is changed. */
  | 'tpuSlip'

export interface RackPrintAdvisory {
  kind: RackPrintAdvisoryKind
  /** Zero-based rack position of the hotend the advice is about. */
  hotendAddress: number
}

export interface RackPrintAdvisoryInput {
  status: Pick<PrinterStatus, 'nozzleRack' | 'ams' | 'externalSpools'> | null | undefined
  printerModel: string | null | undefined
  /** The filaments the plate prints; the type stands in when the slot does not name one. */
  plateFilaments: ReadonlyArray<{ id: number; filamentType?: string | null }>
  /** Positional over the project's filaments, as `ams_mapping` is. */
  amsMapping: readonly number[] | null | undefined
}

/**
 * The 1-based hotend where TPU can slip out during a hotend change, per model. From BambuStudio's
 * `tpu_slip_on_toolchange_nozzle` (`resources/printers/N10.json`, `N11.json`).
 */
const TPU_SLIP_HOTEND_NUMBER: Readonly<Record<string, number>> = { H3C: 6, P3C: 4 }

/** A mapped filament with the hotend its slot feeds. */
interface MappedSource {
  filamentType: string | null
  slot: AmsSlotAddress
  isExternal: boolean
  isRackAms: boolean
  /** The built-in AMS of the P3C has no feeder, so its slots are pushed in by hand. */
  needsHandFeeding: boolean
  hotendAddress: number
}

/** The plate's mapped filaments whose hotend the printer lets us name; the rest raise nothing. */
function mappedSources(input: RackPrintAdvisoryInput): MappedSource[] {
  const sources: MappedSource[] = []
  for (const filament of input.plateFilaments) {
    const trayIndex = input.amsMapping?.[filament.id - 1]
    if (trayIndex === undefined || trayIndex < 0) continue

    const ref = trayIndexToAmsSlot(trayIndex)
    const hotendAddress = rackAddressFedByTray(input.status, trayIndex)
    if (!ref || hotendAddress === null) continue

    const isExternal = isExternalTrayIndex(trayIndex)
    const unit = input.status?.ams.find((entry) => entry.unitId === ref.amsId)
    const slotType = isExternal
      ? input.status?.externalSpools.find((spool) => spool.amsId === ref.amsId)?.filamentType ?? null
      : unit?.slots.find((entry) => entry.slot === ref.slotId)?.filamentType ?? null
    sources.push({
      filamentType: slotType ?? filament.filamentType ?? null,
      slot: { amsId: ref.amsId, slotId: ref.slotId ?? 0 },
      isExternal,
      isRackAms: isRackAmsUnitId(ref.amsId),
      needsHandFeeding: isExternal || unit?.type === 'ams-3p',
      hotendAddress
    })
  }
  return sources
}

/** Whether the hotend's inlet already holds this very source, so nothing has to happen first. */
function isFedBy(hotend: NozzleRackSlot, source: MappedSource): boolean {
  const feeding = hotend.feedingSlot
  if (hotend.filamentAtInlet !== true || !feeding) return false
  // An external spool has one slot, so its id alone names it.
  return feeding.amsId === source.slot.amsId && (source.isExternal || feeding.slotId === source.slot.slotId)
}

/** Whether the filament now in the hotend comes from a source that cannot pull it back out. */
function holdsFilamentItCannotRetract(hotend: NozzleRackSlot): boolean {
  const feeding = hotend.feedingSlot
  if (hotend.filamentAtInlet !== true || !feeding) return false
  return isExternalTrayIndex(feeding.amsId) || isRackAmsUnitId(feeding.amsId)
}

/** The advice about the hotend itself, most serious first; at most one, so a row is not repeated. */
function hotendConditionKind(hotend: NozzleRackSlot | null): RackPrintAdvisoryKind | null {
  if (!hotend) return null
  // A slot with no hotend, or with another tool, is refused rather than advised on (`print-tray-checks.ts`).
  if (!hotend.present || !isRackHotend(hotend)) return null
  if (hotend.health === 'abnormal') return 'hotendFault'
  if (hotend.health === 'unknown' || hotend.infoReliable === false) return 'hotendUnidentified'
  if (hotend.filamentEngagement === 'suspect') return 'feedSuspect'
  return null
}

/** The advice about getting one source into its hotend, or null when the printer manages alone. */
function feedKind(hotend: NozzleRackSlot | null, source: MappedSource): RackPrintAdvisoryKind | null {
  // Without the inlet bit we cannot tell loaded from empty, and must not guess either way.
  if (!hotend?.present || !isRackHotend(hotend) || hotend.filamentAtInlet == null) return null
  if (isFedBy(hotend, source)) return null
  if (holdsFilamentItCannotRetract(hotend)) return 'manualUnload'
  return source.needsHandFeeding ? 'notLoaded' : null
}

/**
 * Everything worth saying before this print starts, in the order a person would fix it. One entry
 * per hotend and kind. Empty for any printer without a direct-feed rack.
 */
export function findRackPrintAdvisories(input: RackPrintAdvisoryInput): RackPrintAdvisory[] {
  if (!hasDirectFeedRack(input.status)) return []

  const sources = mappedSources(input)
  const found = new Map<string, RackPrintAdvisory>()
  const add = (kind: RackPrintAdvisoryKind | null, hotendAddress: number) => {
    if (kind) found.set(`${kind}:${hotendAddress}`, { kind, hotendAddress })
  }

  for (const source of sources) {
    const hotend = rackSlotAtAddress(input.status, source.hotendAddress)
    add(hotendConditionKind(hotend), source.hotendAddress)
    add(feedKind(hotend, source), source.hotendAddress)
  }

  // Judged on the mapping alone: printing from both always needs a swap the built-in AMS cannot do.
  for (const source of sources) {
    const sharesWithAttachedAms = sources.some((other) =>
      other.hotendAddress === source.hotendAddress && !other.isExternal && !other.isRackAms)
    if (source.isRackAms && sharesWithAttachedAms) add('mixedSources', source.hotendAddress)
  }

  // A single filament never changes hotend, so it stays seated.
  const slipNumber = TPU_SLIP_HOTEND_NUMBER[input.printerModel ?? '']
  if (slipNumber !== undefined && input.plateFilaments.length > 1) {
    const slips = sources.some((source) =>
      source.hotendAddress + 1 === slipNumber && (source.filamentType ?? '').toUpperCase().includes('TPU'))
    if (slips) add('tpuSlip', slipNumber - 1)
  }

  return [...found.values()]
}

/** The sentence for one finding, naming the hotend by the number the printer shows. */
export function rackPrintAdvisoryText(advisory: RackPrintAdvisory): LocalizedText {
  const number = advisory.hotendAddress + 1
  switch (advisory.kind) {
    case 'hotendFault':
      return text('printer.nozzle-rack.advisory.hotend-fault', { number })
    case 'hotendUnidentified':
      return text('printer.nozzle-rack.advisory.hotend-unidentified', { number })
    case 'feedSuspect':
      return text('printer.nozzle-rack.advisory.feed-suspect', { number })
    case 'notLoaded':
      return text('printer.nozzle-rack.advisory.not-loaded', { number })
    case 'manualUnload':
      return text('printer.nozzle-rack.advisory.manual-unload', { number })
    case 'mixedSources':
      return text('printer.nozzle-rack.advisory.mixed-sources', { number })
    case 'tpuSlip':
      return text('printer.nozzle-rack.advisory.tpu-slip', { number })
  }
}

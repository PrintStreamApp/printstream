/**
 * Presentation helpers for the nozzle-changer (rack) surfaces: the printer
 * card chip and the controls-dialog section. Pure formatting only: the rack
 * data comes from `PrinterStatus.nozzleRack` (see the shared contract), which is
 * `null` on every machine without a rack, so callers must null-check first.
 */
import { formatNozzleDiameterLabel, hasDirectFeedRack, rackHotendFedByTray, trustedRackHotendDiameter, trustedRackHotendFlow, type NozzleRack, type NozzleRackSlot, type NozzleRackStatus, type PrinterStatus, type RackToolKind } from '@printstream/shared'
import { formatNozzleFlow, formatNozzleMaterial } from './printersViewHelpers'
import { tr } from '../localization/i18n'

const RACK_TOOL_LABELS: Record<Exclude<RackToolKind, 'nozzle'>, () => string> = {
  cutter: () => tr('nozzle-rack.tool.cutter'),
  pen: () => tr('nozzle-rack.tool.pen'),
  laser: () => tr('nozzle-rack.tool.laser'),
  fan: () => tr('nozzle-rack.tool.fan'),
  other: () => tr('nozzle-rack.tool.unknown')
}

/** The name of a tool that is not a hotend ("Cutter"), or null for a hotend, which goes by its size. */
export function formatRackTool(slot: NozzleRackSlot): string | null {
  const tool = slot.tool ?? 'nozzle'
  return tool === 'nozzle' ? null : RACK_TOOL_LABELS[tool]()
}

/** `0.4 mm · Hardened steel · High Flow` for one hotend, best-effort from what the printer reports; another tool's name. */
export function formatNozzleSlotHardware(slot: NozzleRackSlot): string {
  const tool = formatRackTool(slot)
  if (tool) return tool
  const parts: string[] = []
  const diameter = formatNozzleDiameterLabel(slot.diameter)
  if (diameter) parts.push(diameter)
  const material = formatNozzleMaterial(slot.material)
  if (material) parts.push(material)
  const flow = formatNozzleFlow(slot.flow)
  if (flow) parts.push(flow)
  if (parts.length === 0 && slot.typeCode) parts.push(slot.typeCode)
  return parts.length > 0 ? parts.join(' · ') : tr('printer.nozzle-rack.nozzle')
}

/**
 * The hotend a slot or external spool feeds, as size and flow ("0.4 mm High Flow"), for the slot
 * pickers of a rack that feeds its hotends directly, where choosing a slot chooses the hotend. Null
 * on every other printer, and where the printer does not vouch for what is there, as the print
 * checks treat it (`findPrintNozzleDiameterIssues`).
 */
export function formatSlotHotend(status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined, trayIndex: number): string | null {
  if (!hasDirectFeedRack(status)) return null
  const hotend = rackHotendFedByTray(status, trayIndex)
  const label = [formatNozzleDiameterLabel(trustedRackHotendDiameter(hotend)), formatNozzleFlow(trustedRackHotendFlow(hotend))]
  return label.filter(Boolean).join(' ') || null
}

const NOZZLE_RACK_STATUS_LABELS: Record<NozzleRackStatus, () => string> = {
  idle: () => tr('printer.nozzle-rack.status.idle'),
  hotendCentre: () => tr('printer.nozzle-rack.status.hotend-centre'),
  toolheadCentre: () => tr('printer.nozzle-rack.status.toolhead-centre'),
  calibrateHotendRack: () => tr('printer.nozzle-rack.status.calibrate-hotend-rack'),
  waitHotendHeating: () => tr('printer.nozzle-rack.status.wait-hotend-heating'),
  cutMaterial: () => tr('printer.nozzle-rack.status.cut-material'),
  unlockHotend: () => tr('printer.nozzle-rack.status.unlock-hotend'),
  liftHotendRack: () => tr('printer.nozzle-rack.status.lift-hotend-rack'),
  placeHotend: () => tr('printer.nozzle-rack.status.place-hotend'),
  pickHotend: () => tr('printer.nozzle-rack.status.pick-hotend'),
  lockHotend: () => tr('printer.nozzle-rack.status.lock-hotend'),
  move: () => tr('printer.nozzle-rack.status.move'),
  refreshHotendInfo: () => tr('printer.nozzle-rack.status.refresh-hotend-info'),
  unknown: () => tr('printer.nozzle-rack.status.unknown')
}

/** Human label for the rack motion state. */
export function formatNozzleRackStatus(status: NozzleRackStatus): string {
  return (NOZZLE_RACK_STATUS_LABELS[status] ?? NOZZLE_RACK_STATUS_LABELS.unknown)()
}

/** Whether the rack is doing anything, a re-read of its hotends included, which may leave its motion idle. */
export function isNozzleRackChanging(rack: NozzleRack): boolean {
  return (rack.status !== 'idle' && rack.status !== 'unknown') || isReadingHotends(rack)
}

function isReadingHotends(rack: NozzleRack): boolean {
  return rack.status === 'refreshHotendInfo' || (rack.readingCount ?? 0) > 0
}

/** What the rack is doing now, with how far a re-read of several hotends has got, as in Bambu Studio. */
export function formatNozzleRackActivity(rack: NozzleRack): string {
  const count = rack.readingCount ?? 0
  const index = rack.readingIndex ?? 0
  if (count > 1 && index > 0) return tr('nozzle-rack.reading-progress', { index, count })
  return formatNozzleRackStatus(isReadingHotends(rack) ? 'refreshHotendInfo' : rack.status)
}

/** The steps of the rack change now running and where it is, or null when the printer lists none. */
export function nozzleRackChangeSteps(rack: NozzleRack): { steps: string[]; currentStepIndex: number | null } | null {
  if (!rack.steps?.length || !isNozzleRackChanging(rack)) return null
  const current = rack.steps.indexOf(rack.status)
  return { steps: rack.steps.map(formatNozzleRackStatus), currentStepIndex: current === -1 ? null : current }
}

export interface NozzleRackSummary {
  /** Hotends currently mounted on a toolhead. */
  mounted: NozzleRackSlot[]
  /** Spare hotends parked in the rack. */
  spares: NozzleRackSlot[]
  /** True while the changer is mid-swap. */
  changing: boolean
  /** Compact label for the card chip, e.g. `3 in rack` or `Changing nozzle`. */
  chipLabel: string
}

/** Split a rack into mounted vs parked hotends and build the card-chip label. */
export function summarizeNozzleRack(rack: NozzleRack): NozzleRackSummary {
  // A position the printer reports as empty is not a hotend.
  const hotends = rack.nozzles.filter((slot) => slot.present)
  const mounted = hotends.filter((slot) => !slot.onRack)
  const spares = hotends.filter((slot) => slot.onRack)
  const changing = isNozzleRackChanging(rack)
  const chipLabel = changing
    ? isReadingHotends(rack) ? formatNozzleRackStatus('refreshHotendInfo') : tr('printer.nozzle-rack.changing')
    : tr('printer.nozzle-rack.in-rack', { count: spares.length })
  return { mounted, spares, changing, chipLabel }
}

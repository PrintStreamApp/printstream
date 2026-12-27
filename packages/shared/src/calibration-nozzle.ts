/**
 * Which nozzle a calibration test prints on, for printers that have several (H2D, H2D Pro, H2C, X2D,
 * H3C, P3C).
 *
 * On all of them the filament slot decides the nozzle: an AMS is plumbed to one extruder, and on a
 * direct-feed rack (H3C, P3C) slot `n` feeds hotend `n` (an AMS beside the rack feeds the hotend the
 * printer reports it attached to). So the user's pick is checked against what
 * the slot really feeds, never used to steer the print. Anything the printer does not say for certain
 * is refused with a reason rather than guessed, because a test printed on another nozzle would save a
 * value for the wrong one. Nothing here has been compared with a real printer.
 *
 * One nozzle cannot be named: on an H2C's right toolhead the printer picks a hotend of the sliced size
 * from its rack. The test is still offered there, and when those hotends differ in flow its result is
 * kept without a flow type (`flow: null`) instead of being filed under one of them.
 *
 * Pure: the API refuses with these reasons and the web shows the same ones before sending.
 * Counterpart: `apps/api/src/plugins/calibration/nozzle-target.ts` (adds the printer preset check).
 */
import { z } from 'zod'
import { amsTrayIndex, isExternalTrayIndex } from './ams-tray-index.js'
import { effectiveAmsNozzleId, isDualReachableAmsUnit } from './filament-track-switch.js'
import { text, type LocalizedText } from './messages/catalogs.js'
import { hasDirectFeedRack, isRackHotend, rackToolServedBySlot, trustedRackHotendDiameter } from './nozzle-rack.js'
import {
  formatNozzleLabel,
  normalizeNozzleDiameter,
  resolvePrinterNozzleDiameters,
  type PrinterNozzleDiameterSelection
} from './print-compatibility.js'
import { findRackPrintIssues, findSlotHotendIssue, printTrayIssueText } from './print-tray-checks.js'
import { getPrintStartAvailability } from './printer-actions.js'
import { printerNozzleFlowSchema, type NozzleRackSlot, type PrinterNozzleFlow, type PrinterStatus } from './printer-contracts.js'
import { isKnownIdleStage } from './printer-idle.js'

/** Nozzle sizes a calibration result can be saved for. */
export const CALIBRATION_NOZZLE_SIZES = ['0.2', '0.4', '0.6', '0.8'] as const

/** External spool ids on a two-extruder printer: the main (right) and deputy (left) spool holders. */
const EXTERNAL_SPOOL_EXTRUDER: Readonly<Record<number, number>> = { 255: 0, 254: 1 }

/** Two extruders, each with one fixed nozzle. */
const TWO_NOZZLE_MODELS: ReadonlySet<string> = new Set(['H2D', 'H2DPRO', 'X2D'])
/** One extruder that picks hotends from a rack, each with its own filament path. */
const DIRECT_RACK_MODELS: ReadonlySet<string> = new Set(['H3C', 'P3C'])
/** A fixed left nozzle plus a right toolhead that swaps hotends from a rack. */
const SWAP_RACK_MODEL = 'H2C'
/** The H2C extruder that prints with whichever racked hotend the printer picks. */
const SWAP_RACK_EXTRUDER = 0

/** The nozzle the user asked to calibrate: an extruder, and on a direct-feed rack the hotend's position. */
export const calibrationNozzleChoiceSchema = z.object({
  /** 0 is the right (or only) extruder, 1 the left. */
  extruderId: z.number().int().min(0).max(1),
  /** Zero-based rack position, on printers whose slots each feed their own hotend. */
  hotendAddress: z.number().int().min(0).max(15).nullable().default(null)
})
export type CalibrationNozzleChoice = z.infer<typeof calibrationNozzleChoiceSchema>

/** The nozzle a test was prepared for, kept on the run so the result can be traced to it. */
export const calibrationNozzleSchema = calibrationNozzleChoiceSchema.extend({
  /** Nozzle size in mm, such as `0.4`. */
  diameter: z.string(),
  /** The nozzle's flow type, which its result is saved for; null when it is not known for certain. */
  flow: printerNozzleFlowSchema.nullable().default(null),
  /** The flow type the test is sliced for, when `flow` does not say. Null means `flow`, else standard. */
  slicedFlow: printerNozzleFlowSchema.nullable().default(null),
  /** The printer's own type code, such as `HH01`. */
  typeCode: z.string().nullable().default(null)
})
export type CalibrationNozzle = z.infer<typeof calibrationNozzleSchema>

export type CalibrationNozzleResolution =
  | {
      ok: true
      nozzle: CalibrationNozzle | null
      /** What to tell the user about this nozzle before the test starts; none when all is known. */
      notices?: LocalizedText[]
    }
  | { ok: false; reason: LocalizedText }

type CalibrationNozzleStatus = Pick<PrinterStatus, 'ams' | 'nozzles' | 'nozzleRack'>

/** Whether a calibration on this model has to say which nozzle it is for. */
export function calibrationChoosesNozzle(model: string): boolean {
  return TWO_NOZZLE_MODELS.has(model) || DIRECT_RACK_MODELS.has(model) || model === SWAP_RACK_MODEL
}

function refuse(reason: LocalizedText): CalibrationNozzleResolution {
  return { ok: false, reason }
}

/** The flow type a test for this nozzle is sliced for: its own, else standard as the engine assumes. */
export function calibrationSliceFlow(nozzle: Pick<CalibrationNozzle, 'flow' | 'slicedFlow'>): PrinterNozzleFlow {
  return nozzle.slicedFlow ?? nozzle.flow ?? 'standard'
}

/** Whether two picks name the same nozzle. */
export function sameCalibrationNozzle(
  left: Pick<CalibrationNozzleChoice, 'extruderId' | 'hotendAddress'>,
  right: Pick<CalibrationNozzleChoice, 'extruderId' | 'hotendAddress'>
): boolean {
  return left.extruderId === right.extruderId && (left.hotendAddress ?? null) === (right.hotendAddress ?? null)
}

/** Whether the printer itself calls a hotend's reading unreliable or the hotend anything but healthy. */
function isDistrusted(hotend: NozzleRackSlot): boolean {
  return normalizeNozzleDiameter(hotend.diameter) !== null && trustedRackHotendDiameter(hotend) === null
}

/**
 * What will stop the finished test from printing on this rack for now: a detached tool, or missing
 * docking calibration. Said while preparing instead of refused, because it can be put right at the
 * printer while the test is sliced. Sending it is refused by the ordinary print checks.
 */
function rackPrintNotices(status: CalibrationNozzleStatus, trayIndex: number): LocalizedText[] {
  const slotIssue = findSlotHotendIssue(status, trayIndex)
  return [...(slotIssue ? [slotIssue] : []), ...findRackPrintIssues(status)].map(printTrayIssueText)
}

/** The hotend a slot feeds on a direct-feed rack, or why it cannot be told. */
function resolveRackHotend(status: CalibrationNozzleStatus, amsId: number, slotId: number): CalibrationNozzleResolution {
  if (!hasDirectFeedRack(status)) return refuse(text('error.calibration.nozzle-not-reported'))

  const unit = status.ams.find((entry) => entry.unitId === amsId)
  if (!unit && !isExternalTrayIndex(amsId)) return refuse(text('error.calibration.nozzle-slot-unknown'))
  const trayIndex = unit ? amsTrayIndex(unit.type, amsId, slotId) : amsId

  // An AMS attached beside the rack can be plugged into any hotend, so it counts only once the
  // printer has said which.
  const { address, tool: hotend } = rackToolServedBySlot(status, trayIndex, { amsId, slotId })
  if (address === null) return refuse(text('error.calibration.nozzle-slot-unknown'))
  if (!hotend) return refuse(text('error.calibration.nozzle-missing'))
  if (!isRackHotend(hotend)) return refuse(text('printer.action-blocked.position-holds-tool'))
  if (isDistrusted(hotend)) return refuse(text('error.calibration.nozzle-distrusted'))

  const diameter = normalizeNozzleDiameter(hotend.diameter)
  if (!diameter) return refuse(text('error.calibration.nozzle-size-unknown'))
  // The slice is made for one flow type, and nothing but the printer says which this hotend has.
  if (!hotend.flow) return refuse(text('error.calibration.nozzle-flow-unknown'))
  const notices = rackPrintNotices(status, trayIndex)
  return {
    ok: true,
    nozzle: { extruderId: 0, hotendAddress: address, diameter, flow: hotend.flow, slicedFlow: null, typeCode: hotend.typeCode },
    ...(notices.length > 0 ? { notices } : {})
  }
}

/** The extruder a slot feeds on a printer with two, or why it cannot be told. */
function resolveSlotExtruder(status: CalibrationNozzleStatus, amsId: number): { extruderId: number } | { reason: LocalizedText } {
  const external = EXTERNAL_SPOOL_EXTRUDER[amsId]
  if (external !== undefined) return { extruderId: external }

  const unit = status.ams.find((entry) => entry.unitId === amsId)
  if (!unit) return { reason: text('error.calibration.nozzle-slot-unknown') }
  // Behind a Filament Track Switch the unit reaches both nozzles, and which one the printer would
  // use for this test is not something we can promise.
  if (isDualReachableAmsUnit(unit)) return { reason: text('error.calibration.nozzle-track-switch') }

  const extruderId = effectiveAmsNozzleId(unit)
  return extruderId === 0 || extruderId === 1 ? { extruderId } : { reason: text('error.calibration.nozzle-slot-unknown') }
}

/**
 * The nozzle of the extruder a slot feeds, on a printer with two, or why it cannot be told.
 *
 * Its size falls back to the one saved on the printer, because the status can leave an extruder's
 * size out on these models. Its flow type has no saved copy: an unreported one is sliced as standard,
 * said so, and kept off the result.
 */
function resolveExtruderNozzle(
  model: string,
  status: CalibrationNozzleStatus,
  amsId: number,
  savedNozzleDiameters: readonly PrinterNozzleDiameterSelection[] | null | undefined
): CalibrationNozzleResolution {
  const slot = resolveSlotExtruder(status, amsId)
  if ('reason' in slot) return refuse(slot.reason)
  const { extruderId } = slot

  const fitted = status.nozzles.find((entry) => entry.extruderId === extruderId)
  const size = resolvePrinterNozzleDiameters(status, savedNozzleDiameters).find((entry) => entry.extruderId === extruderId)
  if (!fitted && !size) return refuse(text('error.calibration.nozzle-missing'))
  const diameter = normalizeNozzleDiameter(size?.diameter)
  if (!diameter) return refuse(text('error.calibration.nozzle-size-unknown'))

  const nozzle = { extruderId, hotendAddress: null, diameter, slicedFlow: null, typeCode: fitted?.typeCode ?? null }
  if (model === SWAP_RACK_MODEL && extruderId === SWAP_RACK_EXTRUDER) return resolveSwapRackNozzle(status, nozzle)

  const mounted = status.nozzleRack?.nozzles.find((hotend) => hotend.present && !hotend.onRack && hotend.nozzleId === extruderId)
  if (mounted && isDistrusted(mounted)) return refuse(text('error.calibration.nozzle-distrusted'))
  const flow = fitted?.flow ?? null
  return {
    ok: true,
    nozzle: { ...nozzle, flow },
    ...(flow ? {} : { notices: [text('calibration.nozzle-notice.flow-not-reported')] })
  }
}

/**
 * An H2C's right toolhead, where the printer picks a hotend of the sliced size: the one it holds or
 * one parked in the rack. When every such hotend has the same flow type the test is for that type.
 * Otherwise nothing says which one will print, so the result is kept without a flow type, and the
 * test is sliced as standard where the rack has one (the engine's own choice), else for a type it has.
 */
function resolveSwapRackNozzle(
  status: CalibrationNozzleStatus,
  nozzle: Omit<CalibrationNozzle, 'flow'>
): CalibrationNozzleResolution {
  const sized = (status.nozzleRack?.nozzles ?? []).filter((hotend) => hotend.present && isRackHotend(hotend)
    && (hotend.onRack || hotend.nozzleId === SWAP_RACK_EXTRUDER)
    && normalizeNozzleDiameter(hotend.diameter) === nozzle.diameter)
  if (sized.length > 0 && sized.every(isDistrusted)) return refuse(text('error.calibration.nozzle-distrusted'))

  const picks = text('calibration.nozzle-notice.printer-picks-hotend')
  const flows = sized.length > 0
    ? sized.map((hotend) => (isDistrusted(hotend) ? null : hotend.flow))
    : [status.nozzles.find((entry) => entry.extruderId === SWAP_RACK_EXTRUDER)?.flow ?? null]
  const [first] = flows
  if (first && flows.every((flow) => flow === first)) return { ok: true, nozzle: { ...nozzle, flow: first }, notices: [picks] }

  const known = flows.filter((flow): flow is PrinterNozzleFlow => flow !== null)
  const slicedFlow = known.length < flows.length || known.includes('standard') ? 'standard' : known[0] ?? 'standard'
  const doubt = new Set(known).size > 1
    ? text('calibration.nozzle-notice.hotend-flows-differ', { size: nozzle.diameter })
    : text('calibration.nozzle-notice.flow-not-reported')
  return { ok: true, nozzle: { ...nozzle, flow: null, slicedFlow }, notices: [picks, doubt] }
}

/**
 * The nozzle a calibration test from this slot prints on.
 *
 * A printer with one nozzle resolves to `null`: there is nothing to choose and it calibrates as it
 * always has. Otherwise the slot decides, and the result is a refusal when the printer is not
 * reporting, the slot's nozzle cannot be told, is missing, or is one the printer does not vouch for,
 * its size is unknown or not one a result can be saved for, its flow type is unknown on a direct-feed
 * rack, or the user's `choice` names a different nozzle than the slot feeds.
 *
 * @param input.savedNozzleDiameters The sizes saved on the printer, for one that reports none.
 */
export function resolveCalibrationNozzle(input: {
  model: string
  status: CalibrationNozzleStatus | null | undefined
  amsId: number
  slotId: number
  choice?: CalibrationNozzleChoice | null
  savedNozzleDiameters?: readonly PrinterNozzleDiameterSelection[] | null
}): CalibrationNozzleResolution {
  const { model, status, choice } = input
  if (!calibrationChoosesNozzle(model)) {
    const asksForAnother = choice != null && (choice.extruderId !== 0 || choice.hotendAddress != null)
    return asksForAnother ? refuse(text('error.calibration.nozzle-missing')) : { ok: true, nozzle: null }
  }
  if (!status) return refuse(text('error.calibration.nozzle-not-reported'))

  const resolved = DIRECT_RACK_MODELS.has(model)
    ? resolveRackHotend(status, input.amsId, input.slotId)
    : resolveExtruderNozzle(model, status, input.amsId, input.savedNozzleDiameters)
  if (!resolved.ok || !resolved.nozzle) return resolved

  if (choice && !sameCalibrationNozzle(choice, resolved.nozzle)) return refuse(text('error.calibration.nozzle-slot-mismatch'))
  if (!(CALIBRATION_NOZZLE_SIZES as readonly string[]).includes(resolved.nozzle.diameter)) {
    return refuse(text('error.calibration.nozzle-size-unsupported', { size: resolved.nozzle.diameter }))
  }
  return resolved
}

/**
 * Why a printer with several nozzles cannot take a calibration test right now, or null when it can.
 * It stops a test being sent. Preparing one only mentions it, because a test may be sliced while the
 * printer is still busy, and the nozzle is read again when it is sent.
 */
export function calibrationNozzlePrinterBusyReason(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'nozzleRack'> | null | undefined
): LocalizedText | null {
  // Only a stage the printer has named as idle: an unreported one, or `SLICING`, may be a job.
  if (status?.online !== true || !isKnownIdleStage(status.stage)) {
    return text('error.calibration.printer-must-online-idle')
  }
  if (hasDirectFeedRack(status) && !isRackAtRest(status.nozzleRack)) {
    return text('printer.action-blocked.wait-nozzle-rack-finish-current-operation')
  }
  return getPrintStartAvailability(status).reason
}

/**
 * Whether a direct-feed rack says it is at rest. An ordinary print also starts on a rack that has said
 * nothing, so that an unreadable report can never stop a printer from printing; a test can wait.
 */
function isRackAtRest(rack: PrinterStatus['nozzleRack']): boolean {
  return rack?.status === 'idle' && (rack.job ?? 0) === 0 && (rack.readingCount ?? 0) === 0
}

/** A nozzle's name: "Hotend 3" on a direct-feed rack, otherwise "Left nozzle" or "Right nozzle". */
export function calibrationNozzleLabel(nozzle: Pick<CalibrationNozzleChoice, 'extruderId' | 'hotendAddress'>): LocalizedText {
  if (nozzle.hotendAddress != null) return text('printer.nozzle-rack.hotend-number', { number: nozzle.hotendAddress + 1 })
  return formatNozzleLabel(nozzle.extruderId, 'long', 2) ?? text('printer.controls.nozzle')
}

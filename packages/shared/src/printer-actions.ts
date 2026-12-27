/**
 * Printer action-availability business logic: functions that decide whether a
 * user-facing action (resume, pause, stop, load filament, recovery actions, ...)
 * is allowed and, when blocked, return the English reason string the UI shows.
 * Also owns the recovery/paused action-list shapes with their UI label unions.
 *
 * Top layer of the printer contract: depends on the wire contracts and the
 * capability/stage helpers, and is never imported by either of them.
 */
import type { AmsSlotAddress, PrinterCommand, PrinterStage, PrinterStatus } from './printer-contracts.js'
import { isExternalTrayIndex } from './ams-tray-index.js'
import { hasDirectFeedRack } from './nozzle-rack.js'
import { directRackMotionRefusal, feedsHotendsDirectly, rackSpoolChangeRefusal, slotsShareHotend } from './nozzle-rack-readiness.js'
import { isPrinterActiveJobStage, printerModelSupportsFilamentChangeAbort } from './printer-capabilities.js'
import { hasPrinterErrorReport, isIntentionalPrintPause } from './printer-error-state.js'
import { isFilamentChangeFinishing, isFilamentChangeRunning, isKnownIdleStage } from './printer-idle.js'
import { isFilamentTrackSwitchInstalled, isFilamentTrackSwitchReady } from './filament-track-switch.js'
import { text, type LocalizedText } from './messages/catalogs.js'

export type PrinterActionAvailability = {
  allowed: boolean
  /** Why the action is blocked, as catalog text (render with `trText` / `renderText`). */
  reason: LocalizedText | null
}

type PrinterFilamentActionStatus = Pick<
  PrinterStatus,
  'online' | 'stage' | 'subStage' | 'deviceError' | 'hmsErrors' | 'filamentChange' | 'ams' | 'externalSpools'
> & Partial<Pick<PrinterStatus, 'filamentTrackSwitch' | 'nozzleRack' | 'gcodeFile'>>

type PrinterPausedActionStatus = Pick<
  PrinterStatus,
  'online' | 'stage' | 'subStage' | 'deviceError' | 'hmsErrors' | 'filamentChange' | 'jobId'
>

type PrinterRecoveryActionStatus = Pick<
  PrinterStatus,
  'online' | 'stage' | 'subStage' | 'deviceError' | 'hmsErrors' | 'filamentChange' | 'jobId' | 'ams' | 'externalSpools'
> & Partial<Pick<PrinterStatus, 'nozzleRack'>>

export type PausedPrinterActionId =
  | 'resume'
  | 'ignoreHmsError'
  | 'retryAmsFilamentChange'
  | 'confirmAmsFilamentExtruded'

export interface PausedPrinterAction {
  id: PausedPrinterActionId
  label: 'Resume' | 'Continue' | 'Retry'
}

export type PrinterRecoveryActionId = PausedPrinterActionId | 'loadFilament' | 'checkAssistant' | 'jumpToLiveView'

export interface PrinterRecoveryAction {
  id: PrinterRecoveryActionId
  label: 'Resume' | 'Continue' | 'Retry' | 'Load filament' | 'Check assistant' | 'Live view'
}

const FILAMENT_RUNOUT_SUB_STAGE_CODE = '6'
const FILAMENT_CONFIRM_EXTRUDED_STEP_LABEL = 'Confirm extruded'
const FILAMENT_RUNOUT_MESSAGE_FRAGMENTS = [
  'filament ran out',
  'filament has run out'
]

function allowPrinterAction(): PrinterActionAvailability {
  return { allowed: true, reason: null }
}

function blockPrinterAction(reason: LocalizedText): PrinterActionAvailability {
  return { allowed: false, reason }
}

function isStagePauseable(stage: PrinterStage | null | undefined): boolean {
  return stage === 'printing' || stage === 'preparing' || stage === 'heating'
}

function filamentActionBusyReason(
  status: Parameters<typeof isFilamentChangeFinishing>[0]
): LocalizedText | null {
  if (isFilamentChangeFinishing(status)) return text('printer.action-blocked.filament-change-finishing')
  return isFilamentChangeRunning(status) ? text('printer.action-blocked.current-extruder-busy-changing-filament') : null
}

function hasConfiguredFilamentDetails(
  source:
    | Pick<PrinterStatus['ams'][number]['slots'][number], 'trayInfoIdx' | 'filamentType'>
    | Pick<PrinterStatus['externalSpools'][number], 'trayInfoIdx' | 'filamentType'>
): boolean {
  return Boolean(
    (typeof source.trayInfoIdx === 'string' && source.trayInfoIdx.trim() !== '')
    || (typeof source.filamentType === 'string' && source.filamentType.trim() !== '')
  )
}

function hasConfiguredFilamentRecoverySource(status: Pick<PrinterStatus, 'ams' | 'externalSpools'> | null | undefined): boolean {
  const hasConfiguredAmsSlot = status?.ams.some((unit) => unit.slots.some((slot) => !slot.active && hasConfiguredFilamentDetails(slot)))
  if (hasConfiguredAmsSlot) return true
  return status?.externalSpools.some((spool) => !spool.active && hasConfiguredFilamentDetails(spool)) ?? false
}

export function isPausedFilamentRunout(
  status: (Pick<PrinterStatus, 'stage'> & Partial<Pick<PrinterStatus, 'subStage'>>) | null | undefined
): boolean {
  return status?.stage === 'paused' && status.subStage === FILAMENT_RUNOUT_SUB_STAGE_CODE
}

export function isPausedFilamentRunoutWarning(
  status: (Pick<PrinterStatus, 'stage' | 'deviceError'> & Partial<Pick<PrinterStatus, 'subStage' | 'hmsErrors'>>) | null | undefined
): boolean {
  if (isPausedFilamentRunout(status)) return true
  if (status?.stage !== 'paused') return false

  const messages = [
    status.deviceError?.message,
    ...(status.hmsErrors ?? []).map((entry) => entry.message)
  ]

  return messages.some((message) => {
    const normalizedMessage = message?.toLocaleLowerCase()
    return normalizedMessage != null
      && FILAMENT_RUNOUT_MESSAGE_FRAGMENTS.some((fragment) => normalizedMessage.includes(fragment))
  })
}

/**
 * Whether the printer's own filament-change step says it is waiting for the extrusion to be
 * confirmed. This is the older of two signals, kept because printers have been driven by it: step
 * code 15, which the report parser names "Confirm extruded" everywhere except on a direct-feed
 * rack, where BambuStudio 2.9 gives 15 another meaning. See {@link isFilamentExtrusionPromptOpen}
 * for the signal BambuStudio itself acts on.
 */
export function isWaitingForFilamentExtrusionConfirmation(
  status: Pick<PrinterStatus, 'stage' | 'filamentChange'> | null | undefined
): boolean {
  return status?.stage === 'paused'
    && status.filamentChange.currentStepLabel === FILAMENT_CONFIRM_EXTRUDED_STEP_LABEL
}

type FilamentExtrusionPromptStatus =
  Pick<PrinterStatus, 'stage' | 'filamentChange'> & Partial<Pick<PrinterStatus, 'deviceError' | 'hmsErrors'>>

/**
 * Whether the current error's vendor action table names an answer to the extrusion prompt. Only the
 * error the printer is stopped on counts: a health message can linger long after its cause is gone.
 */
function vendorOffersExtrusionAnswer(status: FilamentExtrusionPromptStatus): boolean {
  return status.deviceError?.actions?.some(
    (action) => action === 'confirmAmsFilamentExtruded' || action === 'retryAmsFilamentChange'
  ) === true
}

/**
 * Whether a paused printer is asking "did the filament come out?", so Retry and Continue apply.
 *
 * BambuStudio never reads a step code for this. Its two buttons belong to the error the printer
 * raised (`DeviceErrorDialog`, vendor actions 7 "filament extruded" and 8 "retry"), and those are
 * the only senders of `ams_control` `done`. So an error whose vendor table names either answer
 * opens the prompt here too, whatever step the printer reports. The step label stays as a second
 * way in for a printer with no vendor table cached, where it was the only signal before.
 *
 * Deliberately not opened by step code 8 ("Check filament location") alone, although Studio shows
 * "Confirm extruded" for 8 while loading an external spool: an ordinary load passes through 8, and
 * the parser keeps the last step it saw.
 */
export function isFilamentExtrusionPromptOpen(status: FilamentExtrusionPromptStatus | null | undefined): boolean {
  if (status?.stage !== 'paused') return false
  return isWaitingForFilamentExtrusionConfirmation(status) || vendorOffersExtrusionAnswer(status)
}

/**
 * Whether a print paused because its filament ran out can be given another spool from here.
 *
 * Never on a direct-feed rack (H3C, P3C): its loads are refused while a print is paused (see
 * `rackSpoolChangeRefusal`), so offering this would open a dialog whose every choice is refused. The
 * spool is changed at the printer there, and Resume stays available.
 */
export function getLoadFilamentAvailability(
  status: (Pick<PrinterStatus, 'online' | 'stage' | 'subStage' | 'ams' | 'externalSpools'> & Partial<Pick<PrinterStatus, 'nozzleRack'>>) | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.load-filament-available-printer-connected'))
  if (feedsHotendsDirectly(status)) return blockPrinterAction(text('printer.action-blocked.spool-change-paused'))
  if (!isPausedFilamentRunout(status)) {
    return blockPrinterAction(text('printer.action-blocked.load-filament-available-printer-paused-filament'))
  }
  if (!hasConfiguredFilamentRecoverySource(status)) {
    return blockPrinterAction(text('printer.action-blocked.no-configured-ams-slot-external-spool'))
  }
  return allowPrinterAction()
}

/**
 * Whether a print paused on a filament runout waits for someone to change the spool at the printer:
 * a direct-feed rack, where {@link getLoadFilamentAvailability} refuses every load during a pause.
 * The card has no load action to show there, so it says this instead.
 */
export function needsSpoolChangeAtPrinter(
  status: (Pick<PrinterStatus, 'online' | 'stage' | 'subStage' | 'deviceError' | 'hmsErrors' | 'ams' | 'externalSpools'> & Partial<Pick<PrinterStatus, 'nozzleRack'>>) | null | undefined
): boolean {
  return status?.online === true && feedsHotendsDirectly(status) && isPausedFilamentRunoutWarning(status)
}

/**
 * Both recovery entry points below run on {@link hasPrinterErrorReport} rather
 * than "any error is set", so cancellations and intentional pauses do not offer
 * fault recovery. Both reach us with a `print_error`, just like real faults.
 */
export function getCheckAssistantAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'deviceError' | 'hmsErrors'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.check-assistant-available-printer-connected'))
  if (status.stage !== 'paused' && status.stage !== 'failed') {
    return blockPrinterAction(text('printer.action-blocked.check-assistant-available-printer-needs-attention'))
  }
  if (!hasPrinterErrorReport(status)) {
    return blockPrinterAction(text('printer.action-blocked.check-assistant-available-printer-reports-warning'))
  }
  return allowPrinterAction()
}

export function getJumpToLiveViewAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'deviceError' | 'hmsErrors'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.live-view-available-printer-connected'))
  if (status.stage !== 'paused' && status.stage !== 'failed') {
    return blockPrinterAction(text('printer.action-blocked.live-view-available-printer-needs-attention'))
  }
  if (!hasPrinterErrorReport(status)) {
    return blockPrinterAction(text('printer.action-blocked.live-view-available-printer-reports-warning'))
  }
  return allowPrinterAction()
}

export function getPrinterRecoveryActions(
  status: PrinterRecoveryActionStatus | null | undefined
): PrinterRecoveryAction[] {
  const actions: PrinterRecoveryAction[] = []
  const vendorActions = getVendorRecoveryActions(status)
  const vendorAllows = (action: PrinterRecoveryActionId) => vendorActions == null || vendorActions.has(action)

  // Retry and Continue follow the prompt, which an error's vendor actions can open on their own.
  // The actions below it are hidden only by the printer's own step, as they always were: when the
  // vendor table is what opened the prompt, that same table decides the rest through `vendorAllows`.
  const waitingForFilamentExtrusion = isWaitingForFilamentExtrusionConfirmation(status)
  // A load that got stuck outside such a prompt has its own Retry, beside what it says about the load.
  if (status && isFilamentExtrusionPromptOpen(status) && getRetryAmsFilamentChangeAvailability(status).allowed) {
    if (vendorAllows('retryAmsFilamentChange')) {
      actions.push({ id: 'retryAmsFilamentChange', label: 'Retry' })
    }
    if (vendorAllows('confirmAmsFilamentExtruded')) {
      actions.push({ id: 'confirmAmsFilamentExtruded', label: 'Continue' })
    }
  }

  // Resume is offered for EVERY paused printer, including one waiting on the filament-change
  // confirmation above. It used to sit in that branch's `else`, so the confirmation prompt
  // REPLACED it: a printer stuck reporting a filament-change step offered Retry and Continue and
  // no way to simply carry on. BambuStudio has no such exclusion (`MachineObject::can_resume()`
  // is `print_status == "PAUSE"` and nothing else), so a state we cannot interpret must not cost
  // the user the vendor's own escape hatch.
  if (vendorAllows('resume') && getResumeAvailability(status).allowed) {
    actions.push({ id: 'resume', label: 'Resume' })
  }

  if (!waitingForFilamentExtrusion) {
    if (vendorAllows('loadFilament') && getLoadFilamentAvailability(status).allowed) {
      actions.push({ id: 'loadFilament', label: 'Load filament' })
    }

    // Both this and the prompt's answer are labelled Continue, so the prompt's one stands alone.
    const offersPromptContinue = actions.some((action) => action.id === 'confirmAmsFilamentExtruded')
    if (
      vendorAllows('ignoreHmsError')
      && !offersPromptContinue
      && !isPausedFilamentRunoutWarning(status)
      && getIgnoreHmsErrorAvailability(status).allowed
    ) {
      actions.push({ id: 'ignoreHmsError', label: 'Continue' })
    }
  }

  if (vendorAllows('checkAssistant') && getCheckAssistantAvailability(status).allowed) {
    actions.push({ id: 'checkAssistant', label: 'Check assistant' })
  }

  if (vendorAllows('jumpToLiveView') && getJumpToLiveViewAvailability(status).allowed) {
    actions.push({ id: 'jumpToLiveView', label: 'Live view' })
  }

  return actions
}

/**
 * Null preserves the legacy status-driven fallbacks when an action table entry
 * is missing for any current error. An empty set is authoritative only when
 * every error has a vendor entry and none names a control PrintStream can run.
 */
function getVendorRecoveryActions(
  status: Pick<PrinterStatus, 'deviceError' | 'hmsErrors'> | null | undefined
): Set<PrinterRecoveryActionId> | null {
  if (!status) return null
  const errors = [...status.hmsErrors, ...(status.deviceError ? [status.deviceError] : [])]
  if (errors.length === 0 || errors.some((error) => error.actions === undefined)) return null
  return new Set(errors.flatMap((error) => error.actions ?? []).filter(
    (action): action is PrinterRecoveryActionId => action !== 'stop'
  ))
}

export function getPauseAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.pause-available-printer-connected'))
  if (!isStagePauseable(status.stage)) return blockPrinterAction(text('printer.action-blocked.pause-available-print-active'))
  return allowPrinterAction()
}

/**
 * Whether Resume can be sent, mirroring BambuStudio's `MachineObject::can_resume()`
 * (`DeviceManager.cpp`), which is `print_status == "PAUSE"` and NOTHING else.
 *
 * Deliberately does NOT gate on a filament change being in progress, on `deviceError`, or on HMS
 * alerts. It used to gate on the first of those, via `filamentActionBusyReason`, and that is what
 * left an H2D paused on an AMS error with no Resume at all: the step comes from
 * `device.extruder.info[].stat` (dual-nozzle machines only), the parser latches the last step it
 * saw, and the loop reads the FIRST extruder reporting one, so a stale code on the idle nozzle
 * pins the "busy" state indefinitely. The block then hid the button outright rather than
 * disabling it, so there was no button and no explanation.
 *
 * Studio uses its own busy-loading notion only to block AMS load/unload and the nozzle rack, never
 * Resume, and that split is kept here: `getLoadFilamentAvailability` still refuses while busy.
 * Being stricter than the vendor about a state we infer from a sticky field costs the user the
 * only control that clears it.
 */
export function getResumeAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.resume-available-printer-connected'))
  if (status.stage !== 'paused') return blockPrinterAction(text('printer.action-blocked.resume-available-printer-paused'))
  return allowPrinterAction()
}

export function getIgnoreHmsErrorAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'subStage' | 'deviceError' | 'hmsErrors' | 'filamentChange' | 'jobId'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.continue-available-printer-connected'))
  if (status.stage !== 'paused') return blockPrinterAction(text('printer.action-blocked.continue-available-printer-paused'))
  if (status.deviceError == null) return blockPrinterAction(text('printer.action-blocked.continue-available-printer-paused-warning'))
  if (isIntentionalPrintPause(status.deviceError)) {
    return blockPrinterAction(text('printer.action-blocked.use-resume-continue-intentional-pause'))
  }
  if (isPausedFilamentRunoutWarning(status)) {
    return blockPrinterAction(text('printer.action-blocked.continue-not-available-paused-filament-runout'))
  }
  if (!status.jobId) return blockPrinterAction(text('printer.action-blocked.continue-available-printer-reports-resumable-warning'))
  if (isWaitingForFilamentExtrusionConfirmation(status)) {
    return blockPrinterAction(text('printer.action-blocked.continue-handled-filament-change-confirmation-controls'))
  }
  const busyReason = filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)
  return allowPrinterAction()
}

export function getRetryAmsFilamentChangeAvailability(
  status: (Pick<PrinterStatus, 'online'> & FilamentExtrusionPromptStatus) | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.retry-available-printer-connected'))
  // A load or unload that got stuck can be retried whether or not a print is waiting for it.
  if (status.filamentChange.failed === true && isFilamentChangeRunning(status)) return allowPrinterAction()
  if (status.stage !== 'paused') return blockPrinterAction(text('printer.action-blocked.retry-available-printer-paused'))
  if (!isFilamentExtrusionPromptOpen(status)) {
    return blockPrinterAction(text('printer.action-blocked.retry-available-printer-waiting-extrusion-confirmation'))
  }
  return allowPrinterAction()
}

/**
 * Whether a running spool load or unload may be stopped. Mirrors BambuStudio's `can_stop`
 * (`DevicePageFilamentChangeStatusBuilder::Build`): only while a change is running, and never
 * during a print, where the change belongs to the job and stopping it would strand the print.
 */
export function getStopFilamentChangeAvailability(
  model: string | null | undefined,
  status: StopFilamentChangeStatus | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.stop-filament-change-needs-connection'))
  // BambuStudio offers Stop only where the firmware or the model's config says the printer can.
  if (status.filamentChangeAbortSupported !== true && !printerModelSupportsFilamentChangeAbort(model)) {
    return blockPrinterAction(text('printer.action-blocked.stop-filament-change-unsupported'))
  }
  if (!isFilamentChangeRunning(status) && !isDirectRackBusy(status)) {
    return blockPrinterAction(text('printer.action-blocked.no-filament-change-running'))
  }
  // Only a stage the printer has named as idle: an unreported one, or one we do not recognise
  // (`SLICING`), may be a job, and Studio counts `SLICING` as busy. A calibration runs as a job.
  if (!isKnownIdleStage(status.stage)) {
    return blockPrinterAction(text('printer.action-blocked.stop-filament-change-not-while-printing'))
  }
  return allowPrinterAction()
}

type StopFilamentChangeStatus =
  Pick<PrinterStatus, 'online' | 'stage' | 'filamentChange'>
  & Partial<Pick<PrinterStatus, 'filamentChangeAbortSupported' | 'nozzleRack'>>

/**
 * Whether a direct-feed rack (H3C, P3C) reports work that Stop ends: a hotend job, or hotends still
 * being re-read. BambuStudio offers its Stop on exactly these two (`can_stop` in
 * `BuilderHotendRackProgressStatus.cpp`, sent by `DevNozzleRack::CtrlStopHotendRackJob`). The motion
 * state alone is not enough: it also names a raise, a lower and a home, which nothing stops.
 */
export function isDirectRackBusy(status: Partial<Pick<PrinterStatus, 'nozzleRack'>> | null | undefined): boolean {
  const rack = status?.nozzleRack
  if (rack?.layout !== 'direct') return false
  return (rack.job ?? 0) !== 0 || (rack.readingCount ?? 0) > 0
}

export function getConfirmAmsFilamentExtrudedAvailability(
  status: (Pick<PrinterStatus, 'online'> & FilamentExtrusionPromptStatus) | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.continue-available-printer-connected'))
  if (status.stage !== 'paused') return blockPrinterAction(text('printer.action-blocked.continue-available-printer-paused'))
  if (!isFilamentExtrusionPromptOpen(status)) {
    return blockPrinterAction(text('printer.action-blocked.continue-available-printer-waiting-extrusion-confirmation'))
  }
  return allowPrinterAction()
}

export function getPausedPrinterActions(
  status: PrinterPausedActionStatus | null | undefined
): PausedPrinterAction[] {
  if (!status) return []

  return getPrinterRecoveryActions({
    ...status,
    ams: [],
    externalSpools: []
  }).filter((action): action is PausedPrinterAction => (
    action.id === 'resume'
    || action.id === 'ignoreHmsError'
    || action.id === 'retryAmsFilamentChange'
    || action.id === 'confirmAmsFilamentExtruded'
  ))
}

export function getStopAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.stop-available-printer-connected'))
  if (!isPrinterActiveJobStage(status.stage)) return blockPrinterAction(text('printer.action-blocked.stop-available-print-active'))
  return allowPrinterAction()
}

/** A rack maintenance action: a movement of one of the two rack layouts, or a re-read of the hotends. */
export type NozzleRackControlAction = Extract<PrinterCommand, { type: 'controlNozzleRack' }>['action']

/** The movements that exist on one rack layout only; `home` and `refreshAll` are on both. */
const RACK_ACTIONS_OF_LAYOUT: Readonly<Partial<Record<NozzleRackControlAction, 'ab' | 'direct'>>> = {
  raiseA: 'ab',
  raiseB: 'ab',
  raise: 'direct',
  lower: 'direct'
}

/**
 * Rack motion and hotend re-reads share BambuStudio's safety gate: the printer
 * must be connected, outside a print/filament operation, and reporting an idle
 * rack. Presence of `nozzleRack` is the runtime capability signal.
 *
 * A direct-feed rack (H3C, P3C) is held to the same conditions as picking a hotend up, every one of
 * them reported (`directRackMotionRefusal`). The H2C keeps the looser gate it always had.
 *
 * @param action The movement asked for; leave out to ask about the rack in general.
 */
export function getNozzleRackControlAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'filamentChange' | 'nozzleRack'> | null | undefined,
  action?: NozzleRackControlAction
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.nozzle-rack-control-available-printer-connected'))
  if (!status.nozzleRack) return blockPrinterAction(text('printer.action-blocked.no-controllable-nozzle-rack'))
  // The two layouts give the same wire action different meanings, so a name from the other one is a mistake.
  const requiredLayout = action && RACK_ACTIONS_OF_LAYOUT[action]
  if (requiredLayout && requiredLayout !== status.nozzleRack.layout) {
    return blockPrinterAction(text('printer.action-blocked.rack-movement-other-layout'))
  }
  if (status.nozzleRack.layout === 'direct') {
    const refusal = directRackMotionRefusal(status)
    return refusal ? blockPrinterAction(refusal) : allowPrinterAction()
  }
  if (isPrinterActiveJobStage(status.stage)) return blockPrinterAction(text('printer.action-blocked.finish-stop-print-moving-nozzle-rack'))
  if (filamentActionBusyReason(status)) return blockPrinterAction(text('printer.action-blocked.finish-filament-change-moving-nozzle-rack'))
  if (status.nozzleRack.status !== 'idle') return blockPrinterAction(text('printer.action-blocked.wait-nozzle-rack-finish-current-operation'))
  return allowPrinterAction()
}

/**
 * Whether nothing but a job keeps a print from starting: no filament change, on any printer, and no
 * nozzle rack at work. BambuStudio sends no print in either case
 * (`SelectMachineDialog::update_show_status`, `CheckErrorRackStatus`). The print dialogs, the API and
 * the queue all ask this; a queued item waits for it.
 */
export function getPrintStartAvailability(
  status: Partial<Pick<PrinterStatus, 'nozzleRack' | 'filamentChange'>> | null | undefined
): PrinterActionAvailability {
  const rack = nozzleRackPrintStartAvailability(status)
  if (!rack.allowed || !status?.filamentChange) return rack
  const changing = filamentActionBusyReason({ filamentChange: status.filamentChange })
  return changing ? blockPrinterAction(changing) : rack
}

/**
 * Whether a print may start as far as the nozzle rack is concerned.
 *
 * Only a status that is KNOWN and not idle refuses. A printer with no rack, or a rack that has not
 * said what it is doing, starts as before: unlike {@link getNozzleRackControlAvailability}, which
 * moves the rack itself and so waits for a definite "idle", an unreadable status must never be able
 * to stop a printer from printing.
 *
 * Narrower than BambuStudio on purpose: it refuses on the H2C as well. Nobody has captured what an idle
 * H2C reports, and if it is not the code we expect, this would stop every print on a printer that
 * prints today. Widen it to `ab` racks once a real report shows "idle".
 */
function nozzleRackPrintStartAvailability(
  status: Partial<Pick<PrinterStatus, 'nozzleRack'>> | null | undefined
): PrinterActionAvailability {
  if (status?.nozzleRack?.layout !== 'direct') return allowPrinterAction()
  // BambuStudio also holds a print back while hotends are being re-read ("Refreshing information of
  // hotends"). A count the printer has not reported holds nothing back.
  if ((status.nozzleRack.readingCount ?? 0) > 0) {
    return blockPrinterAction(text('printer.action-blocked.wait-nozzle-rack-finish-current-operation'))
  }
  const rackStatus = status.nozzleRack.status
  if (rackStatus == null || rackStatus === 'idle' || rackStatus === 'unknown') return allowPrinterAction()
  return blockPrinterAction(text('printer.action-blocked.wait-nozzle-rack-finish-current-operation'))
}

/**
 * The external spool bypasses the AMS feed path the switch controls, so the
 * printer offers no load/unload for it while an FTS is fitted. This is a
 * property of the HARDWARE being present, not of it being set up, so it does not
 * clear once the switch is calibrated (BambuStudio blocks it the same way).
 */
const EXTERNAL_SPOOL_TRACK_SWITCH_REASON =
  text('printer.action-blocked.loading-unloading-external-spool-supported-filament')

/**
 * A Filament Track Switch that is fitted but not set up routes nothing, so the
 * printer ignores load/unload requests through it. Mirrors BambuStudio, which
 * refuses both actions with the same guidance (`StatusPanel::sGetSwitchInfo`).
 * Returns `null` when there is nothing to block on.
 */
function filamentTrackSwitchNotReadyReason(status: PrinterFilamentActionStatus): LocalizedText | null {
  if (!isFilamentTrackSwitchInstalled(status)) return null
  if (isFilamentTrackSwitchReady(status)) return null
  return text('printer.action-blocked.filament-track-switch-set-up-finish')
}

export function getAmsLoadFilamentAvailability(
  status: PrinterFilamentActionStatus | null | undefined,
  amsId: number,
  slotId: number
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.load-filament-available-printer-connected'))

  const slot = status.ams.find((unit) => unit.unitId === amsId)?.slots.find((entry) => entry.slot === slotId)
  if (!slot) return blockPrinterAction(text('printer.action-blocked.selected-ams-slot-unavailable'))

  const switchReason = filamentTrackSwitchNotReadyReason(status)
  if (switchReason) return blockPrinterAction(switchReason)

  const onRack = feedsHotendsDirectly(status)
  const rackReason = onRack ? rackSpoolChangeRefusal(status, 'load', { amsId, slotId }) : null
  if (rackReason) return blockPrinterAction(rackReason)
  if (onRack && slot.occupied === false) return blockPrinterAction(text('printer.action-blocked.slot-empty'))

  const busyReason = isPausedFilamentRunout(status) ? null : filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)
  if (!hasConfiguredFilamentDetails(slot)) {
    return blockPrinterAction(text('printer.action-blocked.filament-type-unknown-set-slot-filament'))
  }
  if (slot.active) return blockPrinterAction(text('printer.action-blocked.selected-filament-source-already-loaded'))

  return allowPrinterAction()
}

/** Whether the user may change which spool backs up which. */
export function getAmsBackupEditAvailability(
  status: Pick<PrinterStatus, 'online' | 'amsSettings'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.load-filament-available-printer-connected'))
  if (status.amsSettings.canChooseBackups !== true) return blockPrinterAction(text('printer.action-blocked.backups-not-editable'))
  if (status.amsSettings.autoRefill === false) return blockPrinterAction(text('printer.action-blocked.backup-off'))
  return allowPrinterAction()
}

/** Whether one AMS slot, or an external spool by its virtual tray id, can be loaded or unloaded now. */
export function getSpoolChangeAvailability(
  status: PrinterStatus | null | undefined,
  action: 'load' | 'unload',
  { amsId, slotId }: AmsSlotAddress
): PrinterActionAvailability {
  if (isExternalTrayIndex(amsId)) {
    return (action === 'load' ? getExternalSpoolLoadAvailability : getExternalSpoolUnloadAvailability)(status, amsId)
  }
  return (action === 'load' ? getAmsLoadFilamentAvailability : getAmsUnloadFilamentAvailability)(status, amsId, slotId)
}

/** Whether every one of several spools can be loaded or unloaded now; the first refusal wins. */
export function getAmsSpoolsChangeAvailability(
  status: PrinterStatus | null | undefined,
  action: 'load' | 'unload',
  slots: readonly AmsSlotAddress[]
): PrinterActionAvailability {
  if (slots.length > 1 && !hasDirectFeedRack(status)) {
    return blockPrinterAction(text('printer.action-blocked.several-spools-unsupported'))
  }
  const refused = slots.map((slot) => getSpoolChangeAvailability(status, action, slot)).find((result) => !result.allowed)
  if (refused) return refused

  return slots.length > 1 && status && slotsShareHotend(status, slots)
    ? blockPrinterAction(text('printer.action-blocked.slots-share-hotend'))
    : allowPrinterAction()
}

export function getAmsUnloadFilamentAvailability(
  status: PrinterFilamentActionStatus | null | undefined,
  amsId: number,
  slotId: number
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.unload-filament-available-printer-connected'))

  const slot = status.ams.find((unit) => unit.unitId === amsId)?.slots.find((entry) => entry.slot === slotId)
  if (!slot) return blockPrinterAction(text('printer.action-blocked.selected-ams-slot-unavailable'))

  const switchReason = filamentTrackSwitchNotReadyReason(status)
  if (switchReason) return blockPrinterAction(switchReason)

  const rackReason = feedsHotendsDirectly(status) ? rackSpoolChangeRefusal(status, 'unload', { amsId, slotId }) : null
  if (rackReason) return blockPrinterAction(rackReason)

  const busyReason = filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)

  return allowPrinterAction()
}

/**
 * Whether an AMS slot's RFID tag can be re-read right now.
 *
 * The AMS can only spin a slot past its inline tag reader when the toolhead it
 * feeds has no filament loaded: while any filament is loaded into that toolhead
 * (including mid-print) the feed path is occupied and the printer silently
 * ignores an `ams_get_rfid` request. Mirrors BambuStudio, which blocks the same
 * action and tells the user to unload first. On multi-nozzle machines the block
 * is scoped to the nozzle this slot's AMS unit feeds; when the nozzle mapping is
 * unknown (single-nozzle machines report none) it falls back to treating any
 * loaded source as blocking, matching the printer's machine-wide behavior.
 */
export function getAmsRescanAvailability(
  status: PrinterFilamentActionStatus | null | undefined,
  amsId: number,
  slotId: number
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.rescan-available-printer-connected'))

  const unit = status.ams.find((entry) => entry.unitId === amsId)
  const slot = unit?.slots.find((entry) => entry.slot === slotId)
  if (!unit || !slot) return blockPrinterAction(text('printer.action-blocked.selected-ams-slot-unavailable'))

  const busyReason = filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)

  // Sources feed a shared toolhead when they map to the same nozzle, or when
  // either side's nozzle is unknown (fall back to machine-wide, as a
  // single-nozzle printer reports no mapping).
  const targetNozzle = unit.nozzleId
  const feedsSameToolhead = (sourceNozzle: number | null): boolean =>
    targetNozzle == null || sourceNozzle == null || sourceNozzle === targetNozzle

  const filamentLoadedToToolhead =
    status.ams.some((entry) => feedsSameToolhead(entry.nozzleId) && entry.slots.some((entrySlot) => entrySlot.active))
    || status.externalSpools.some((spool) => feedsSameToolhead(spool.nozzleId) && spool.active)
  if (filamentLoadedToToolhead) {
    return blockPrinterAction(text('printer.action-blocked.filament-loaded-toolhead-blocks-tag-reader'))
  }

  return allowPrinterAction()
}

export function getExternalSpoolLoadAvailability(
  status: PrinterFilamentActionStatus | null | undefined,
  amsId: number
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.load-filament-available-printer-connected'))

  const spool = status.externalSpools.find((entry) => entry.amsId === amsId)
  if (!spool) return blockPrinterAction(text('printer.action-blocked.selected-external-spool-unavailable'))

  if (isFilamentTrackSwitchInstalled(status)) return blockPrinterAction(EXTERNAL_SPOOL_TRACK_SWITCH_REASON)

  const rackReason = feedsHotendsDirectly(status) ? rackSpoolChangeRefusal(status, 'load', { amsId, slotId: 0 }) : null
  if (rackReason) return blockPrinterAction(rackReason)

  const busyReason = isPausedFilamentRunout(status) ? null : filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)
  if (!hasConfiguredFilamentDetails(spool)) {
    return blockPrinterAction(text('printer.action-blocked.filament-type-unknown-set-slot-filament'))
  }
  if (spool.active) return blockPrinterAction(text('printer.action-blocked.selected-filament-source-already-loaded'))

  return allowPrinterAction()
}

export function getExternalSpoolUnloadAvailability(
  status: PrinterFilamentActionStatus | null | undefined,
  amsId: number
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.unload-filament-available-printer-connected'))

  const spool = status.externalSpools.find((entry) => entry.amsId === amsId)
  if (!spool) return blockPrinterAction(text('printer.action-blocked.selected-external-spool-unavailable'))

  if (isFilamentTrackSwitchInstalled(status)) return blockPrinterAction(EXTERNAL_SPOOL_TRACK_SWITCH_REASON)

  const rackReason = feedsHotendsDirectly(status) ? rackSpoolChangeRefusal(status, 'unload', { amsId, slotId: 0 }) : null
  if (rackReason) return blockPrinterAction(rackReason)

  const busyReason = filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)

  return allowPrinterAction()
}

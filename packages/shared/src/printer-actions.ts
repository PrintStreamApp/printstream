/**
 * Printer action-availability business logic: functions that decide whether a
 * user-facing action (resume, pause, stop, load filament, recovery actions, ...)
 * is allowed and, when blocked, return the English reason string the UI shows.
 * Also owns the recovery/paused action-list shapes with their UI label unions.
 *
 * Top layer of the printer contract: depends on the wire contracts and the
 * capability/stage helpers, and is never imported by either of them.
 */
import type { PrinterStage, PrinterStatus } from './printer-contracts.js'
import { isPrinterActiveJobStage } from './printer-capabilities.js'
import { hasPrinterErrorReport, isIntentionalPrintPause } from './printer-error-state.js'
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
> & Partial<Pick<PrinterStatus, 'filamentTrackSwitch'>>

type PrinterPausedActionStatus = Pick<
  PrinterStatus,
  'online' | 'stage' | 'subStage' | 'deviceError' | 'hmsErrors' | 'filamentChange' | 'jobId'
>

type PrinterRecoveryActionStatus = Pick<
  PrinterStatus,
  'online' | 'stage' | 'subStage' | 'deviceError' | 'hmsErrors' | 'filamentChange' | 'jobId' | 'ams' | 'externalSpools'
>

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
  status: Pick<PrinterStatus, 'filamentChange'> | null | undefined
): LocalizedText | null {
  return status?.filamentChange.currentStepLabel != null || status?.filamentChange.currentStepIndex != null
    ? text('printer.action-blocked.current-extruder-busy-changing-filament')
    : null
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

export function isWaitingForFilamentExtrusionConfirmation(
  status: Pick<PrinterStatus, 'stage' | 'filamentChange'> | null | undefined
): boolean {
  return status?.stage === 'paused'
    && status.filamentChange.currentStepLabel === FILAMENT_CONFIRM_EXTRUDED_STEP_LABEL
}

export function getLoadFilamentAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'subStage' | 'ams' | 'externalSpools'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.load-filament-available-printer-connected'))
  if (!isPausedFilamentRunout(status)) {
    return blockPrinterAction(text('printer.action-blocked.load-filament-available-printer-paused-filament'))
  }
  if (!hasConfiguredFilamentRecoverySource(status)) {
    return blockPrinterAction(text('printer.action-blocked.no-configured-ams-slot-external-spool'))
  }
  return allowPrinterAction()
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

  const waitingForFilamentExtrusion = getRetryAmsFilamentChangeAvailability(status).allowed
  if (waitingForFilamentExtrusion) {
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

    if (
      vendorAllows('ignoreHmsError')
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
  status: Pick<PrinterStatus, 'online' | 'stage' | 'filamentChange'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.retry-available-printer-connected'))
  if (status.stage !== 'paused') return blockPrinterAction(text('printer.action-blocked.retry-available-printer-paused'))
  if (!isWaitingForFilamentExtrusionConfirmation(status)) {
    return blockPrinterAction(text('printer.action-blocked.retry-available-printer-waiting-extrusion-confirmation'))
  }
  return allowPrinterAction()
}

export function getConfirmAmsFilamentExtrudedAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'filamentChange'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.continue-available-printer-connected'))
  if (status.stage !== 'paused') return blockPrinterAction(text('printer.action-blocked.continue-available-printer-paused'))
  if (!isWaitingForFilamentExtrusionConfirmation(status)) {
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

/**
 * Rack motion and hotend re-reads share BambuStudio's safety gate: the printer
 * must be connected, outside a print/filament operation, and reporting an idle
 * rack. Presence of `nozzleRack` is the runtime capability signal.
 */
export function getNozzleRackControlAvailability(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'filamentChange' | 'nozzleRack'> | null | undefined
): PrinterActionAvailability {
  if (status?.online !== true) return blockPrinterAction(text('printer.action-blocked.nozzle-rack-control-available-printer-connected'))
  if (!status.nozzleRack) return blockPrinterAction(text('printer.action-blocked.no-controllable-nozzle-rack'))
  if (isPrinterActiveJobStage(status.stage)) return blockPrinterAction(text('printer.action-blocked.finish-stop-print-moving-nozzle-rack'))
  if (filamentActionBusyReason(status)) return blockPrinterAction(text('printer.action-blocked.finish-filament-change-moving-nozzle-rack'))
  if (status.nozzleRack.status !== 'idle') return blockPrinterAction(text('printer.action-blocked.wait-nozzle-rack-finish-current-operation'))
  return allowPrinterAction()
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

  const busyReason = isPausedFilamentRunout(status) ? null : filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)
  if (!hasConfiguredFilamentDetails(slot)) {
    return blockPrinterAction(text('printer.action-blocked.filament-type-unknown-set-slot-filament'))
  }
  if (slot.active) return blockPrinterAction(text('printer.action-blocked.selected-filament-source-already-loaded'))

  return allowPrinterAction()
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

  const busyReason = filamentActionBusyReason(status)
  if (busyReason) return blockPrinterAction(busyReason)

  return allowPrinterAction()
}

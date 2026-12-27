/**
 * What a printer is busy with, read from its status: a job (a self-calibration is one) or a filament
 * change. A leaf module, so every rule that moves or feeds a printer can ask the same questions
 * (`printer-actions.ts`, `nozzle-rack-readiness.ts`, `nozzle-rack-hotend-actions.ts`,
 * `filament-weight.ts`).
 */
import type { PrinterStatus } from './printer-contracts.js'

/**
 * A stage the printer reported and that is not a job: never `unknown`, which may hide one.
 *
 * This is also how a self-calibration is told apart from one that ended. It runs as a job of its own,
 * so the stage says `printing` or `preparing` for as long as it does. The job file name and the stage
 * code say nothing on their own: both can stay behind (`auto_cali_for_user`, with -1 or 255) until
 * another job replaces them. BambuStudio pairs them with `is_in_printing_status` for that reason
 * (`MachineObject::is_calibration_running`); the one place it does not, `IsBusy` on its hotend page,
 * would keep the rack refused after every calibration.
 */
export function isKnownIdleStage(stage: PrinterStatus['stage'] | null | undefined): boolean {
  return stage === 'idle' || stage === 'finished' || stage === 'failed'
}

/** Whether the printer reports a filament load, unload or change in progress. */
export function isFilamentChangeRunning(status: Pick<PrinterStatus, 'filamentChange'> | null | undefined): boolean {
  return status?.filamentChange.currentStepLabel != null || status?.filamentChange.currentStepIndex != null
}

/**
 * Whether a printer is still carrying out a load or unload that it no longer reports a step of.
 *
 * A stopped P1S drops the step at once but goes on heating for about a minute, in the same stage, and
 * answers any load or unload in that time with a failure (seen on firmware 01.10). Only the older
 * protocol is read this way: a newer printer says per extruder what it does.
 */
export function isFilamentChangeFinishing(
  status: (Pick<PrinterStatus, 'filamentChange'> & Partial<Pick<PrinterStatus, 'stage'>>) | null | undefined
): boolean {
  return status?.filamentChange.printerStage === 'finishing' && isKnownIdleStage(status.stage) && !isFilamentChangeRunning(status)
}

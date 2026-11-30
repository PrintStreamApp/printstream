import type { PrinterCommand, PrinterStage, PrinterStatus } from '@printstream/shared'

import { shouldConfirmChamberLightTurnOff } from './chamberLightWarning'
import { tr } from '../localization/i18n'

/**
 * The English wording of the prompts, for tests and reference. The prompts themselves are built
 * from the catalog in the current language (`getPrinterCommandPrompt`).
 */
export const STOP_PRINT_CONFIRMATION_TITLE = 'Cancel print'
export const STOP_PRINT_CONFIRMATION_MESSAGE = 'Are you sure you want to stop this print?'
export const CONTINUE_PRINT_CONFIRMATION_TITLE = 'Continue print'
export const AUTO_HOMING_CONFIRMATION_TITLE = 'Auto homing'
export const AUTO_HOMING_CONFIRMATION_MESSAGE = 'Are you sure you want to trigger auto homing?'
export const FAN_SPEED_DURING_PRINT_WARNING_MESSAGE = 'Changing fan speed during printing may affect print quality, please choose carefully.'
export const CHAMBER_TEMPERATURE_COOLING_MODE_WARNING_MESSAGE = 'Chamber temperature cannot be changed in cooling mode while printing.'
export const CHAMBER_TEMPERATURE_HEATING_SWITCH_WARNING_MESSAGE = 'If the chamber temperature exceeds 40 °C, the system will automatically switch to heating mode. Please confirm whether to switch.'

export interface PrinterCommandPromptOptions {
  fanSpeedWarningSeen?: boolean
}

export type PrinterCommandPrompt =
  | {
      kind: 'confirm'
      title: string | null
      message: string
      confirmLabel: string
      cancelLabel: string
      color?: 'primary' | 'warning' | 'danger'
      rememberAs?: 'fanSpeedDuringPrint'
    }
  | {
      kind: 'notice'
      title: string | null
      message: string
      acknowledgeLabel: string
    }

export function getPrinterCommandPrompt(
  status: Pick<PrinterStatus, 'stage' | 'ductMode' | 'chamberLightOffRequiresConfirm' | 'deviceError'> | null | undefined,
  command: PrinterCommand,
  options: PrinterCommandPromptOptions = {}
): PrinterCommandPrompt | null {
  if (shouldConfirmChamberLightTurnOff(status, command)) {
    return {
      kind: 'confirm',
      title: null,
      message: tr('printer.prompt.chamber-light-off-warning'),
      cancelLabel: tr('printer.prompt.keep-light-on'),
      confirmLabel: tr('printer.prompt.turn-light-off-anyway'),
      color: 'warning'
    }
  }

  if (command.type === 'stop') {
    return {
      kind: 'confirm',
      title: tr('printer.prompt.stop-title'),
      message: tr('printer.prompt.stop-message'),
      cancelLabel: tr('common.no'),
      confirmLabel: tr('common.yes'),
      color: 'danger'
    }
  }

  if (command.type === 'homeAxes') {
    return {
      kind: 'confirm',
      title: tr('printer.prompt.homing-title'),
      message: tr('printer.prompt.homing-message'),
      cancelLabel: tr('common.cancel'),
      confirmLabel: tr('printer.prompt.homing-confirm'),
      color: 'warning'
    }
  }

  if (command.type === 'ignoreHmsError' && status?.deviceError != null) {
    return {
      kind: 'confirm',
      title: tr('printer.prompt.continue-title'),
      message: status.deviceError.message
        ? tr('printer.prompt.continue-with-warning', { message: status.deviceError.message })
        : tr('printer.prompt.continue-after-warning'),
      cancelLabel: tr('common.cancel'),
      confirmLabel: tr('printer.actions.continue'),
      color: 'warning'
    }
  }

  if (
    command.type === 'setFanSpeed'
    && isPrintingTaskStage(status?.stage)
    && !options.fanSpeedWarningSeen
  ) {
    return {
      kind: 'confirm',
      title: null,
      message: tr('printer.prompt.fan-speed-during-print'),
      cancelLabel: tr('common.cancel'),
      confirmLabel: tr('printer.prompt.change-anyway'),
      color: 'warning',
      rememberAs: 'fanSpeedDuringPrint'
    }
  }

  if (command.type === 'setChamberTemperature' && isPrintingTaskStage(status?.stage)) {
    if (status?.ductMode === 'cooling') {
      return {
        kind: 'notice',
        title: null,
        message: tr('printer.prompt.chamber-cooling-mode'),
        acknowledgeLabel: tr('common.ok')
      }
    }

    if (command.target >= 40 && status?.ductMode !== 'heating') {
      return {
        kind: 'confirm',
        title: null,
        message: tr('printer.prompt.chamber-heating-switch'),
        cancelLabel: tr('common.cancel'),
        confirmLabel: tr('common.ok'),
        color: 'warning'
      }
    }
  }

  return null
}

function isPrintingTaskStage(stage: PrinterStage | null | undefined): boolean {
  return stage === 'preparing'
    || stage === 'heating'
    || stage === 'printing'
    || stage === 'paused'
}
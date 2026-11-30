import type { PrinterCommand, PrinterStatus } from '@printstream/shared'

export function shouldConfirmChamberLightTurnOff(
  status: Pick<PrinterStatus, 'chamberLightOffRequiresConfirm'> | null | undefined,
  command: PrinterCommand
): command is Extract<PrinterCommand, { type: 'light'; node: 'chamber'; on: false }> {
  return command.type === 'light'
    && command.node === 'chamber'
    && command.on === false
    && Boolean(status?.chamberLightOffRequiresConfirm)
}
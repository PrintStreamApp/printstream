/**
 * Printers a print cannot be sent to for the moment, as the print dialogs list them. The rule is the
 * shared `getPrintStartAvailability`, which the API refuses with and the queue waits for.
 */
import { getPrintStartAvailability, type LocalizedText, type PrinterStatus } from '@printstream/shared'

export interface PrintStartBlock {
  printerId: string
  printerName: string
  reason: LocalizedText
}

/** The chosen printers that are changing filament or moving their nozzle rack. */
export function findPrintStartBlocks(
  printers: ReadonlyArray<{ id: string; name: string }>,
  statuses: Readonly<Record<string, PrinterStatus | undefined>>
): PrintStartBlock[] {
  return printers.flatMap((printer) => {
    const { reason } = getPrintStartAvailability(statuses[printer.id])
    return reason ? [{ printerId: printer.id, printerName: printer.name, reason }] : []
  })
}

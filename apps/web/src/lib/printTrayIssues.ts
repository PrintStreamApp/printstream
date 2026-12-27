/**
 * The chosen slots a printer cannot print from, as the print dialogs list them. The rule is the shared
 * `findPrintTrayIssues`, which the API refuses with too; `PrintTrayIssuesAlert` shows the result.
 */
import { findPrintTrayIssues, type PrinterStatus, type PrintTrayIssue } from '@printstream/shared'

export interface PrintTrayIssueEntry {
  printerId: string
  /** Omitted when the dialog only ever targets one printer, which then needs no heading. */
  printerName?: string | null
  issues: PrintTrayIssue[]
  /** The printer lists no slots now, so nobody can choose one. */
  isOffline?: boolean
}

/**
 * The issues of one printer's chosen slots. Empty until the plate's filaments are known, so nothing is
 * claimed while the file is still being read, and for a file that lists none.
 */
export function printTrayIssueEntry(input: {
  printer: { id: string; model: string }
  printerName?: string | null
  status: PrinterStatus | undefined
  plateFilaments: ReadonlyArray<{ id: number }> | undefined
  /** The choice as the dialog holds it, with -1 for a filament that has no slot yet. */
  amsMapping: readonly number[] | undefined
}): PrintTrayIssueEntry {
  const issues = input.plateFilaments?.length
    ? findPrintTrayIssues({
        printerModel: input.printer.model,
        status: input.status,
        plateFilaments: input.plateFilaments,
        amsMapping: input.amsMapping,
        needsMapping: true
      })
    : []
  return { printerId: input.printer.id, printerName: input.printerName, issues, isOffline: input.status?.online !== true }
}

/**
 * The issues worth telling the user. "Choose a slot" is left out for an offline printer, whose row says
 * it is offline and offers no slot; the issue still keeps the print from starting.
 */
export function shownTrayIssues(entry: PrintTrayIssueEntry): PrintTrayIssue[] {
  return entry.isOffline ? entry.issues.filter((issue) => issue.kind !== 'unmapped') : entry.issues
}

/** Whether anything here keeps the print from starting. */
export function hasPrintTrayIssues(entries: readonly PrintTrayIssueEntry[]): boolean {
  return entries.some((entry) => entry.issues.length > 0)
}

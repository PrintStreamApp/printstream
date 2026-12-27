/**
 * Arranges a print dialog's nozzle issues for display. What counts as an issue, and why, is shared
 * with the API (`findPrintNozzleDiameterIssues` and `nozzleMismatchCause` in
 * `packages/shared/src/nozzle-rack.ts`).
 */
import { nozzleMismatchCause, type NozzleDiameterCompatibilityIssue, type NozzleMismatchCause, type PrintTrayIssue } from '@printstream/shared'

/** One printer's nozzle issues. */
export type NozzleIssueEntry = readonly [printerId: string, issues: NozzleDiameterCompatibilityIssue[]]

/** What tells two issues of one printer apart. On a direct-feed rack every hotend is on extruder 0. */
export function nozzleIssueKey(issue: NozzleDiameterCompatibilityIssue): string {
  return issue.hotendAddress === undefined ? `extruder-${issue.extruderId}` : `hotend-${issue.hotendAddress}`
}

/** The entries with only the issues that pass, leaving out printers that have none. */
export function nozzleIssueEntriesWhere(
  entries: readonly NozzleIssueEntry[],
  matches: (issue: NozzleDiameterCompatibilityIssue, printerId: string) => boolean
): NozzleIssueEntry[] {
  return entries
    .map(([printerId, issues]) => [printerId, issues.filter((issue) => matches(issue, printerId))] as const)
    .filter(([, issues]) => issues.length > 0)
}

/**
 * Whether an issue is only that the nozzle's size is not known, which warns and lets the print go on.
 *
 * @param trayIssues what stops the same printer's print. A hotend named there is missing or another
 *   tool, so "size unknown, printing is allowed" beside it would contradict the refusal.
 */
export function isUnverifiedNozzle(issue: NozzleDiameterCompatibilityIssue, trayIssues: readonly PrintTrayIssue[]): boolean {
  if (issue.selectedDiameter !== null) return false
  return issue.hotendAddress === undefined || !trayIssues.some((entry) => entry.hotendAddress === issue.hotendAddress)
}

/** The distinct causes among the issues, in a fixed order so the advice does not jump around. */
export function nozzleMismatchCauses(entries: readonly NozzleIssueEntry[]): NozzleMismatchCause[] {
  const found = new Set(entries.flatMap(([, issues]) => issues.map(nozzleMismatchCause)))
  const order: NozzleMismatchCause[] = ['slotHotendSize', 'slotHotendFlow', 'flow', 'rackHotendSize', 'printerNozzleSize']
  return order.filter((cause) => found.has(cause))
}

/**
 * Reads the interval fields of the two maintenance task dialogs, so adding and editing a task
 * accept the same values.
 */
import { maintenanceWholeIntervalSchema, zodIssueText } from '@printstream/shared'
import { trText } from '../../localization/i18n'

/** The positive number a field holds, or null for an empty field, 0, or anything else that sets no interval. */
export function parseIntervalInput(value: string): number | null {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/**
 * Why a days or print-hours field cannot be saved, in the shown language, or null when it can.
 * A field that sets no interval is never an error. Kilograms may be fractional and skip this.
 */
export function wholeIntervalError(value: string): string | null {
  const interval = parseIntervalInput(value)
  if (interval === null) return null

  const issue = maintenanceWholeIntervalSchema.safeParse(interval).error?.issues[0]
  return issue ? trText(zodIssueText(issue)) : null
}

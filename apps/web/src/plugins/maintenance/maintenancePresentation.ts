/**
 * Presentation rules for maintenance status: colours, status wording, and the
 * phrasing of an interval or a due date.
 *
 * One module because the same task appears in three places, the printer card
 * chip, the section list, and the edit dialog, and a status that reads "Due" in
 * one and "Overdue" in another looks like two different states of two different
 * things. Every surface formats through here.
 *
 * Intervals are stored in days but read badly that way past a couple of months:
 * Bambu's guidance is written in months, so 90 days is shown as "3 months", not
 * "90 days". The stored unit does not change, only the wording.
 */
import type { MaintenanceStatus, MaintenanceTaskDto, MaintenanceTriggerDto } from '@printstream/shared'
import { formatDateTime } from '../../lib/time'
import { tr } from '../../localization/i18n'

export type MaintenanceColor = 'danger' | 'warning' | 'success' | 'neutral'

export function maintenanceStatusColor(status: MaintenanceStatus): MaintenanceColor {
  if (status === 'due') return 'danger'
  if (status === 'due-soon') return 'warning'
  if (status === 'ok') return 'success'
  return 'neutral'
}

export function maintenanceStatusLabel(task: Pick<MaintenanceTaskDto, 'status' | 'printerRequested'>): string {
  if (task.status === 'due') return task.printerRequested ? tr('maintenance.status.printer-asked') : tr('maintenance.status.due')
  if (task.status === 'due-soon') return tr('maintenance.status.due-soon')
  if (task.status === 'ok') return tr('maintenance.status.ok')
  if (task.status === 'disabled') return tr('maintenance.status.off')
  return tr('maintenance.status.not-logged')
}

/** Whole months when the interval divides evenly, otherwise days. */
export function formatDayInterval(days: number): string {
  if (days % 30 === 0 && days >= 30) {
    const months = days / 30
    return months === 1 ? tr('maintenance.interval.monthly') : tr('maintenance.interval.every-months', { count: months })
  }
  if (days === 7) return tr('maintenance.interval.weekly')
  if (days % 7 === 0 && days >= 14) return tr('maintenance.interval.every-weeks', { count: days / 7 })
  return days === 1 ? tr('maintenance.interval.daily') : tr('maintenance.interval.every-days', { count: days })
}

/**
 * `formatDayInterval` as it reads after the first interval in a list ("..., or monthly"). Its own
 * keys rather than the label lowercased, because capitalization belongs to each language.
 */
export function formatDayIntervalInline(days: number): string {
  if (days % 30 === 0 && days >= 30) {
    const months = days / 30
    return months === 1 ? tr('maintenance.interval.monthly-inline') : tr('maintenance.interval.every-months-inline', { count: months })
  }
  if (days === 7) return tr('maintenance.interval.weekly-inline')
  if (days % 7 === 0 && days >= 14) return tr('maintenance.interval.every-weeks-inline', { count: days / 7 })
  return days === 1 ? tr('maintenance.interval.daily-inline') : tr('maintenance.interval.every-days-inline', { count: days })
}

/**
 * A print-hour interval as the first item in a list ("Every 50 print hours"). Exactly one hour
 * gets its own key, like Daily and Weekly, because some languages' singular plural form also
 * covers fractions (French and Portuguese use it for 1.5), so "every print hour" cannot be a
 * plural form.
 */
export function formatPrintHourInterval(hours: number): string {
  if (hours === 1) return tr('maintenance.interval.every-print-hour')
  return tr('maintenance.interval.every-print-hours', { count: hours, hours: formatNumber(hours) })
}

/** `formatPrintHourInterval` as it reads after the first interval in a list ("..., or every 50 print hours"). */
export function formatPrintHourIntervalInline(hours: number): string {
  if (hours === 1) return tr('maintenance.interval.every-print-hour-inline')
  return tr('maintenance.interval.every-print-hours-inline', { count: hours, hours: formatNumber(hours) })
}

/**
 * The interval line under a task title, e.g. "Every 3 months, or every 3 kg of
 * filament". Multiple intervals are joined with "or" because whichever elapses
 * first wins: "and" would read as needing both.
 */
export function formatIntervals(task: Pick<MaintenanceTaskDto, 'intervals'>): string {
  // Each interval has a leading form (first in the list) and an inline form (after "or").
  const parts: Array<{ leading: () => string; inline: () => string }> = []
  const { days, printHours, filamentKilograms } = task.intervals
  if (days != null) parts.push({ leading: () => formatDayInterval(days), inline: () => formatDayIntervalInline(days) })
  if (printHours != null) {
    parts.push({
      leading: () => formatPrintHourInterval(printHours),
      inline: () => formatPrintHourIntervalInline(printHours)
    })
  }
  if (filamentKilograms != null) {
    const values = { count: filamentKilograms, kilograms: formatNumber(filamentKilograms) }
    parts.push({
      leading: () => tr('maintenance.interval.every-kilograms', values),
      inline: () => tr('maintenance.interval.every-kilograms-inline', values)
    })
  }
  if (parts.length === 0) return tr('maintenance.interval.none')
  return parts.slice(1).reduce(
    (joined, part) => tr('maintenance.interval.either', { first: joined, second: part.inline() }),
    parts[0]!.leading()
  )
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * When the task next comes due, in plain words. Falls back to the leading usage
 * trigger when there is no calendar interval, so an hours- or kilograms-driven
 * task still says something concrete rather than going blank.
 *
 * A done task with nothing to count towards shows when it was last done instead.
 *
 * @returns Null for a task without an interval that was never marked done: there is nothing to track yet,
 *   and the interval line says why.
 */
export function formatDueSummary(task: MaintenanceTaskDto, now: Date = new Date()): string | null {
  if (task.status === 'disabled') return tr('maintenance.due.switched-off')
  if (task.printerRequested) {
    // Marking the job done here does not clear the printer's own reminder, so show that it was logged.
    return task.lastCompletedAt
      ? tr('maintenance.due.printer-asking-logged', { date: formatDateTime(task.lastCompletedAt) })
      : tr('maintenance.due.printer-asking')
  }
  const hasInterval = Object.values(task.intervals).some((interval) => interval != null)
  if (task.status === 'not-logged') return hasInterval ? tr('maintenance.due.not-logged') : null

  if (task.dueAt) {
    const days = Math.round((new Date(task.dueAt).getTime() - now.getTime()) / MS_PER_DAY)
    if (days < 0) return tr('maintenance.due.overdue-by', { duration: formatDayCount(-days) })
    if (days === 0) return tr('maintenance.due.today')
    return tr('maintenance.due.in', { duration: formatDayCount(days) })
  }

  const leading = leadingUsageTrigger(task)
  if (leading) {
    const remaining = Math.max(0, leading.interval - (leading.elapsed ?? 0))
    if (leading.kind === 'printHours') return tr('maintenance.due.in-print-hours', { count: remaining, hours: formatNumber(remaining) })
    return tr('maintenance.due.in-kilograms', { count: remaining, kilograms: formatNumber(remaining) })
  }
  return task.lastCompletedAt ? tr('maintenance.due.last-done', { date: formatDateTime(task.lastCompletedAt) }) : null
}

function leadingUsageTrigger(task: MaintenanceTaskDto): MaintenanceTriggerDto | null {
  const measured = task.triggers.filter((trigger) => !trigger.unavailable && trigger.progress != null)
  if (measured.length === 0) return null
  return measured.reduce((best, trigger) => ((trigger.progress ?? 0) > (best.progress ?? 0) ? trigger : best))
}

function formatDayCount(days: number): string {
  if (days < 14) return tr('maintenance.duration.days', { count: days })
  const weeks = Math.round(days / 7)
  if (weeks < 9) return tr('maintenance.duration.weeks', { count: weeks })
  const months = Math.round(days / 30)
  return tr('maintenance.duration.months', { count: months })
}

/**
 * Why a usage trigger is inert, in words the user can act on. An untracked
 * metric is NOT the same as a fresh one, and saying nothing here is what would
 * make a permanently-green consumable task look correct.
 */
export function unavailableTriggerNote(trigger: MaintenanceTriggerDto): string | null {
  if (!trigger.unavailable) return null
  if (trigger.kind === 'filamentKilograms') return tr('maintenance.trigger.no-filament-use')
  if (trigger.kind === 'printHours') return tr('maintenance.trigger.no-print-hours')
  return null
}

export function lubricantLabel(lubricant: MaintenanceTaskDto['lubricant']): string | null {
  if (lubricant === 'oil') return tr('maintenance.lubricant.oil')
  if (lubricant === 'grease') return tr('maintenance.lubricant.grease')
  return null
}

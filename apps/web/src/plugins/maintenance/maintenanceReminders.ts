/**
 * Notices when a printer starts or stops asking for a maintenance job.
 *
 * A printer's status arrives about once a second and nearly never changes the answer, so the caches
 * are refetched only when its set of service reminders differs from the last one seen.
 */
import { maintenanceReminderCodes, type PrinterStatus } from '@printstream/shared'

/**
 * @returns A function that takes each status and says whether its reminders changed since that
 * printer's previous one. A printer not seen before counts as having had none.
 */
export function createReminderChangeDetector(): (status: Pick<PrinterStatus, 'printerId' | 'hmsErrors'>) => boolean {
  const remindersByPrinter = new Map<string, string>()

  return (status) => {
    const reminders = maintenanceReminderCodes(status.hmsErrors.map((entry) => entry.code)).join()
    if ((remindersByPrinter.get(status.printerId) ?? '') === reminders) return false
    remindersByPrinter.set(status.printerId, reminders)
    return true
  }
}

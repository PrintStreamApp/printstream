import { formatBytes, type PrintJob } from '@printstream/shared'
import { tr } from '../localization/i18n'

/** Format the history subtitle for a completed print job. */
export function formatJobDispatchDetails(job: PrintJob): string {
  if (job.jobKind === 'calibration') return tr('jobs.history.details.calibration')
  if (job.jobKind === 'external') return tr('jobs.history.details.external')

  const parts = [tr('library.plate.number', { number: job.plate ?? 1 })]
  if (job.fileSizeBytes != null) parts.push(formatBytes(job.fileSizeBytes))
  // Explains the absent Reprint. The row keeps its name, size and thumbnail once its retained
  // copy is reclaimed, so without this the action just disappears and the card looks broken.
  if (!job.fileId) parts.push(tr('jobs.history.details.file-reclaimed'))
  return parts.join(' - ')
}

/** A connection outage must not hide durable jobs or fault history that can still be read. */
export function shouldShowJobsConnectionPlaceholder(input: {
  hasNoConnectedBridges: boolean
  historyLoaded: boolean
  jobsLoaded: boolean
  historyCount: number
  inProgressCount: number
}): boolean {
  return input.hasNoConnectedBridges
    && input.historyLoaded
    && input.jobsLoaded
    && input.historyCount === 0
    && input.inProgressCount === 0
}

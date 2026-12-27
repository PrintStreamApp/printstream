/**
 * Queue completion tracking. Reconciles queued items against real printer lifecycle
 * events so copies count down, completed backlog work leaves the queue, reusable
 * pinned items reset, and failures surface for manual re-queue.
 *
 * Runs in the background (printer-event handlers have no workspace request context), so
 * it uses `rootPrisma` with an explicit `workspaceId` taken from the event's printer.
 * Items are matched by the dispatch id stored at dispatch (which is also the `PrintJob`
 * id the dispatcher's start records). The printer + job-name fallback applies only to a
 * job the dispatcher did not create, such as a print started on the printer itself: a job
 * dispatched for anything else (a library print, an order's direct start, another queue
 * item) has its own owner and must never count against this queue.
 */
import type { Printer } from '@printstream/shared'
import { printerManager } from '../../lib/printer-manager.js'
import { rootPrisma } from '../../lib/prisma.js'
import { broadcastQueueChanged } from '../../lib/ws-resource-events.js'
import type { PluginLogger } from '../../plugin/types.js'
import { resolveDispatchAttempt } from '../../lib/dispatch-attempt.js'
import type { AnyPrismaClient } from '../../lib/prisma.js'

interface QueueCompletionDeps {
  isEnabledForWorkspace: (workspaceId: string | null) => boolean
  logger: PluginLogger
}

type DispatchEvent = { jobId: string; printerId: string }
type JobStartedEvent = { jobId: string; printer: Printer; jobName: string }
type JobFinishedEvent = { jobId: string; printer: Printer; jobName: string; result: 'success' | 'failed' | 'cancelled' }

export interface QueueCompletionHandlers {
  onStarted: (event: JobStartedEvent) => void | Promise<void>
  onFinished: (event: JobFinishedEvent) => void | Promise<void>
  /** The printer was busy and nothing was sent: the item goes back to waiting. */
  onRefusedBusy: (event: DispatchEvent) => void | Promise<void>
  /** The dispatcher's Retry sends such an item after all, so it must not be handed out again. */
  onRetried: (event: DispatchEvent) => void | Promise<void>
}

export function createQueueCompletionHandlers(deps: QueueCompletionDeps): QueueCompletionHandlers {
  async function findItemForJob(
    workspaceId: string,
    jobId: string,
    printerId: string,
    jobName: string,
    statuses: string[]
  ): Promise<{ id: string; quantity: number; completedCount: number; pinned: boolean } | null> {
    const byJob = await rootPrisma.queueItem.findFirst({
      where: {
        workspaceId,
        // An exact id match may also revive an item a failed upload marked failed: the
        // dispatcher's Retry re-runs that same dispatch id. Likewise one that went back to
        // waiting because the printer was busy; an item ready for its next copy has no id.
        status: { in: [...statuses, 'failed', 'queued'] },
        OR: [{ lastPrintJobId: jobId }, { lastDispatchJobId: jobId }]
      },
      select: { id: true, quantity: true, completedCount: true, pinned: true }
    })
    if (byJob) return byJob

    const dispatched = await rootPrisma.dispatchJob.findFirst({ where: { id: jobId }, select: { id: true } })
    if (dispatched) return null
    return rootPrisma.queueItem.findFirst({
      where: { workspaceId, lastPrinterId: printerId, lastJobName: jobName, status: { in: statuses } },
      orderBy: { lastDispatchedAt: 'desc' },
      select: { id: true, quantity: true, completedCount: true, pinned: true }
    })
  }

  async function handleStarted(event: JobStartedEvent): Promise<void> {
    const workspaceId = printerManager.getWorkspaceId(event.printer.id)
    if (!workspaceId || !deps.isEnabledForWorkspace(workspaceId)) return
    const item = await findItemForJob(workspaceId, event.jobId, event.printer.id, event.jobName, ['dispatching'])
    if (!item) return
    await rootPrisma.queueItem.update({
      where: { id: item.id },
      data: { status: 'printing', lastPrintJobId: event.jobId }
    })
    broadcastQueueChanged(workspaceId)
  }

  async function handleFinished(event: JobFinishedEvent): Promise<void> {
    const workspaceId = printerManager.getWorkspaceId(event.printer.id)
    if (!workspaceId || !deps.isEnabledForWorkspace(workspaceId)) return
    const item = await findItemForJob(workspaceId, event.jobId, event.printer.id, event.jobName, ['dispatching', 'printing'])
    if (!item) return

    if (event.result === 'success') {
      const completedCount = item.completedCount + 1
      const done = completedCount >= item.quantity
      if (done && !item.pinned) {
        // Completed backlog work leaves the queue. A user who wants a reusable
        // print template explicitly pins it instead.
        await rootPrisma.queueItem.delete({ where: { id: item.id } })
      } else {
        await rootPrisma.queueItem.update({
          where: { id: item.id },
          data: {
            completedCount: done ? 0 : completedCount,
            status: 'queued',
            lastResult: 'success',
            lastFinishedAt: new Date(),
            // Every reusable or remaining-copy cycle gets fresh dispatch linkage.
            lastPrintJobId: null,
            lastDispatchJobId: null
          }
        })
      }
    } else {
      await rootPrisma.queueItem.update({
        where: { id: item.id },
        data: { status: 'failed', lastResult: event.result, lastFinishedAt: new Date() }
      })
    }
    broadcastQueueChanged(workspaceId)
  }

  /** Move the item of one dispatch to `status`, when it is in one of `from`. */
  async function moveDispatchedItem(event: DispatchEvent, from: string[], status: 'queued' | 'dispatching'): Promise<void> {
    const workspaceId = printerManager.getWorkspaceId(event.printerId)
    if (!workspaceId || !deps.isEnabledForWorkspace(workspaceId)) return
    const moved = await rootPrisma.queueItem.updateMany({
      where: { workspaceId, lastDispatchJobId: event.jobId, status: { in: from } },
      data: { status, lastResult: null, lastFinishedAt: null }
    })
    if (moved.count > 0) broadcastQueueChanged(workspaceId)
  }

  // Listeners ignore the return value, but returning the promise (with its own catch)
  // keeps the handlers awaitable in tests while staying fire-and-forget on the bus.
  return {
    onStarted: (event) => handleStarted(event).catch((error) => deps.logger.error('Failed to apply queue print-start', { error })),
    onFinished: (event) => handleFinished(event).catch((error) => deps.logger.error('Failed to apply queue print-finish', { error })),
    // A listing in between may already have marked it failed (`failEndedQueueDispatches`).
    onRefusedBusy: (event) => moveDispatchedItem(event, ['dispatching', 'failed'], 'queued').catch((error) => deps.logger.error('Failed to take back a queued print', { error })),
    onRetried: (event) => moveDispatchedItem(event, ['queued'], 'dispatching').catch((error) => deps.logger.error('Failed to apply a queue print retry', { error }))
  }
}

/**
 * Mark queue items failed whose print ended without any finish event to say so.
 *
 * Nothing emits an event when an upload fails, the printer drops before the start, a
 * restart interrupts a dispatch, or the recorder closes a job as `unknown` (a start the
 * printer never confirmed, or a print whose end it could not observe). Such an item would
 * otherwise sit in `dispatching` or `printing` indefinitely, and the job-name fallback could
 * later hand it someone else's print. Run before listing. A dispatcher Retry of the same
 * dispatch id, or a late pickup the recorder adopts, still finds the item, since id matches
 * include `failed` items.
 */
export async function failEndedQueueDispatches(prismaClient: AnyPrismaClient): Promise<number> {
  const open = await prismaClient.queueItem.findMany({
    where: {
      status: { in: ['dispatching', 'printing'] },
      OR: [{ lastDispatchJobId: { not: null } }, { lastPrintJobId: { not: null } }]
    },
    select: { id: true, status: true, lastDispatchJobId: true, lastPrintJobId: true, lastDispatchedAt: true, updatedAt: true }
  })

  let failed = 0
  for (const item of open) {
    const jobId = item.lastDispatchJobId ?? item.lastPrintJobId
    if (!jobId) continue
    const attempt = await resolveDispatchAttempt(prismaClient, jobId, item.lastDispatchedAt ?? item.updatedAt)
    const closedUnknown = attempt.state === 'recorded'
      && attempt.job.finishedAt != null
      && attempt.job.result === 'unknown'
    // A printing item's job exists, so only a job closed without an outcome ends it here;
    // its real finishes arrive as events.
    const ended = item.status === 'printing'
      ? closedUnknown
      : closedUnknown || attempt.state === 'failed' || attempt.state === 'ended'
    if (!ended || attempt.state === 'in-flight') continue

    const result = await prismaClient.queueItem.updateMany({
      where: { id: item.id, status: item.status, lastDispatchJobId: item.lastDispatchJobId, lastPrintJobId: item.lastPrintJobId },
      data: {
        status: 'failed',
        lastResult: attempt.state === 'ended' && attempt.result === 'cancelled' ? 'cancelled' : 'failed',
        lastFinishedAt: attempt.state === 'recorded' ? attempt.job.finishedAt : attempt.finishedAt
      }
    })
    failed += result.count
  }
  return failed
}

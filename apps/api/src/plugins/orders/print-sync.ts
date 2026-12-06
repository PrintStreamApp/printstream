/**
 * Order print result sync: mirror the printer job an order print started onto it.
 *
 * Each attempt is bound to the dispatch id the dispatcher returned (`lastDispatchJobId`,
 * set by the direct start route and by queue dispatch), and sync follows only that
 * dispatch. That is what keeps a later print of the same file and plate, made for another
 * order or from the library, from being attributed to this order print or from resetting
 * a part that already printed. Attempts started before dispatch ids were stored fall back
 * to {@link findUnclaimedMatchingPrintJob}.
 *
 * Sync is lazy: the orders list, and each per-print action, run it before reading.
 */
import { resolveDispatchAttempt } from '../../lib/dispatch-attempt.js'
import { LATE_START_ADOPTION_WINDOW_MS } from '../../lib/print-job-recorder.js'
import { notFound } from '../../lib/http-error.js'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { text } from '@printstream/shared'

type OrderPrintRow = NonNullable<Awaited<ReturnType<AnyPrismaClient['orderPrint']['findUnique']>>>
type PrintJobRow = NonNullable<Awaited<ReturnType<AnyPrismaClient['printJob']['findFirst']>>>

/**
 * Reconcile one order print against its printer job and return the updated row.
 *
 * - `started` with a dispatch id: follow that dispatch. A recorded job mirrors its result;
 *   a dispatch that ended without a job returns the print to pending.
 * - `started` without one (legacy): match by content, see {@link findUnclaimedMatchingPrintJob}.
 * - `pending` still holding a dispatch id: the last attempt failed in a way the dispatcher
 *   can retry in place; if it was retried, take the print back to started.
 * Every other state is returned unchanged.
 */
export async function syncOrderPrintState(prismaClient: AnyPrismaClient, orderPrintId: string): Promise<OrderPrintRow> {
  const existing = await prismaClient.orderPrint.findUnique({ where: { id: orderPrintId } })
  if (!existing) throw notFound(text('error.orders.order-print-not-found'))

  if (existing.status === 'pending' && existing.lastDispatchJobId) {
    return readoptRetriedDispatch(prismaClient, existing, existing.lastDispatchJobId)
  }
  if (existing.status !== 'started' || !existing.startedAt || !existing.startedPrinterId) return existing

  if (existing.lastDispatchJobId) {
    const attempt = await resolveDispatchAttempt(prismaClient, existing.lastDispatchJobId, existing.startedAt)
    switch (attempt.state) {
      case 'in-flight':
        return existing
      case 'failed':
        // Keep the dispatch id: a Retry in the dispatcher re-runs this same attempt.
        return endAttempt(prismaClient, existing, { result: 'failed', finishedAt: attempt.finishedAt, keepDispatch: true })
      case 'ended':
        // The job's history entry was deleted after it had already reported success:
        // the part was printed, so keep it awaiting confirmation rather than undo that.
        if (attempt.result === null && existing.lastPrintResult === 'success' && existing.lastPrintFinishedAt) {
          return existing
        }
        return endAttempt(prismaClient, existing, { result: attempt.result, finishedAt: attempt.finishedAt, keepDispatch: false })
      case 'recorded':
        // A job that finished before this attempt began belongs to an earlier attempt whose
        // id was never cleared (a start made by an older build after a rollback). Treat
        // this attempt as unbound rather than report the old result as this one's.
        if (!attempt.job.finishedAt || attempt.job.finishedAt.getTime() >= existing.startedAt.getTime()) {
          return applyJobResult(prismaClient, existing, attempt.job)
        }
    }
  }

  const legacyJob = await findUnclaimedMatchingPrintJob(prismaClient, {
    id: existing.id,
    startedPrinterId: existing.startedPrinterId,
    libraryFileName: existing.libraryFileName,
    plate: existing.plate,
    startedAt: existing.startedAt
  })
  if (!legacyJob) return existing
  return applyJobResult(prismaClient, existing, legacyJob)
}

/**
 * Mirror a printer job onto a started order print: unfinished reads as printing, success
 * as awaiting confirmation, anything else returns the print to pending with that result.
 * A no-op write is skipped.
 */
async function applyJobResult(prismaClient: AnyPrismaClient, existing: OrderPrintRow, job: PrintJobRow): Promise<OrderPrintRow> {
  if (!job.finishedAt) {
    if (existing.lastPrintJobId === job.id && existing.lastPrintResult == null && existing.lastPrintFinishedAt == null) {
      return existing
    }
    return prismaClient.orderPrint.update({
      where: { id: existing.id },
      data: { lastPrintJobId: job.id, lastPrintResult: null, lastPrintFinishedAt: null }
    })
  }

  if (job.result === 'success') {
    if (
      existing.lastPrintJobId === job.id
      && existing.lastPrintResult === 'success'
      && existing.lastPrintFinishedAt?.getTime() === job.finishedAt.getTime()
    ) {
      return existing
    }
    return prismaClient.orderPrint.update({
      where: { id: existing.id },
      data: { lastPrintJobId: job.id, lastPrintResult: 'success', lastPrintFinishedAt: job.finishedAt }
    })
  }

  // The attempt ended without a usable part. A start that never ran keeps the dispatch id:
  // the dispatcher's Retry reopens this same job row, and so does the recorder when the
  // printer picks up an unconfirmed start late. Either way `readoptRetriedDispatch` takes
  // the print back to started.
  return prismaClient.orderPrint.update({
    where: { id: existing.id },
    data: {
      status: 'pending',
      startedPrinterId: null,
      startedAt: null,
      lastDispatchJobId: jobMayReopen(job) ? existing.lastDispatchJobId : null,
      lastPrintJobId: job.id,
      lastPrintResult: job.result,
      lastPrintFinishedAt: job.finishedAt
    }
  })
}

/**
 * Whether a finished job may still be reopened under the same id: a failed start (the
 * dispatcher can retry it) or a start the printer never confirmed (closed `unknown` with no
 * task id; the printer may still pick it up). A job the printer ran to an end is final.
 */
function jobMayReopen(job: PrintJobRow): boolean {
  if (job.result === 'failed') return true
  return job.result === 'unknown' && job.taskId == null
}

/** Return a started order print to pending after its dispatch ended without a printer job. */
async function endAttempt(
  prismaClient: AnyPrismaClient,
  existing: OrderPrintRow,
  outcome: { result: 'failed' | 'cancelled' | null; finishedAt: Date; keepDispatch: boolean }
): Promise<OrderPrintRow> {
  return prismaClient.orderPrint.update({
    where: { id: existing.id },
    data: {
      status: 'pending',
      startedPrinterId: null,
      startedAt: null,
      lastDispatchJobId: outcome.keepDispatch ? existing.lastDispatchJobId : null,
      lastPrintJobId: null,
      lastPrintResult: outcome.result,
      lastPrintFinishedAt: outcome.result ? outcome.finishedAt : null
    }
  })
}

/**
 * A pending order print whose last attempt never ran (a failed or unconfirmed start) still
 * holds that dispatch id. If the dispatcher retried it, or the printer picked it up late
 * (its job row reopened, or its journal is back in flight), the part is being printed
 * again: take it back to started so the result is attributed and Start stays blocked. If
 * the dispatch has ended for good, drop the id.
 */
async function readoptRetriedDispatch(
  prismaClient: AnyPrismaClient,
  existing: OrderPrintRow,
  dispatchJobId: string
): Promise<OrderPrintRow> {
  const attempt = await resolveDispatchAttempt(prismaClient, dispatchJobId, existing.updatedAt)

  if (attempt.state === 'recorded' && !attempt.job.finishedAt) {
    return prismaClient.orderPrint.update({
      where: { id: existing.id },
      data: {
        status: 'started',
        startedPrinterId: attempt.job.printerId,
        startedAt: attempt.job.startedAt,
        lastPrintJobId: attempt.job.id,
        lastPrintResult: null,
        lastPrintFinishedAt: null
      }
    })
  }
  if (attempt.state === 'in-flight' && attempt.printerId) {
    return prismaClient.orderPrint.update({
      where: { id: existing.id },
      data: {
        status: 'started',
        startedPrinterId: attempt.printerId,
        startedAt: new Date(),
        lastPrintJobId: null,
        lastPrintResult: null,
        lastPrintFinishedAt: null
      }
    })
  }
  // A job the printer actually ran (it has a task id) failed on the printer, which the
  // dispatcher cannot retry; like a dispatch that ended for good, stop watching it. So is an
  // unconfirmed start once the printer can no longer be credited with a late pickup of it.
  const finalJob = attempt.state === 'recorded' && (
    attempt.job.taskId != null
    || (attempt.job.result === 'unknown' && Date.now() - attempt.job.startedAt.getTime() > LATE_START_ADOPTION_WINDOW_MS)
  )
  if (attempt.state === 'ended' || finalJob) {
    return prismaClient.orderPrint.update({ where: { id: existing.id }, data: { lastDispatchJobId: null } })
  }
  return existing
}

/**
 * Legacy match for an order print started before dispatch ids were stored: the earliest
 * `PrintJob` on the same printer, file name and plate that started at or after the order
 * print, skipping jobs other order prints hold.
 *
 * Earliest, because the attempt's own job is the first one after its start; any later
 * match is a different print. The held set ignores other legacy `started` prints: their
 * stored job may itself be one the old newest-match sync took from someone else, and
 * honouring it would stop a wrongly linked part from finding its own job again.
 */
export async function findUnclaimedMatchingPrintJob(
  prismaClient: AnyPrismaClient,
  print: { id: string; startedPrinterId: string; libraryFileName: string; plate: number; startedAt: Date }
): Promise<PrintJobRow | null> {
  const siblings = await prismaClient.orderPrint.findMany({
    where: {
      id: { not: print.id },
      libraryFileName: print.libraryFileName,
      plate: print.plate,
      NOT: { status: 'started', lastDispatchJobId: null }
    },
    select: { lastPrintJobId: true, lastDispatchJobId: true }
  })
  const heldJobIds = siblings
    .flatMap((sibling) => [sibling.lastPrintJobId, sibling.lastDispatchJobId])
    .filter((jobId): jobId is string => Boolean(jobId))

  return prismaClient.printJob.findFirst({
    where: {
      printerId: print.startedPrinterId,
      fileName: print.libraryFileName,
      plate: print.plate,
      startedAt: { gte: print.startedAt },
      id: { notIn: heldJobIds }
    },
    orderBy: { startedAt: 'asc' }
  })
}

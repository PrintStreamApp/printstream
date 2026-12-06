/**
 * Resolve what became of one print dispatch, by the id the dispatcher returned.
 *
 * Records that start prints (order prints, queue items, calibration runs) bind to the
 * dispatch id rather than matching printer jobs by file name. The dispatch id is also
 * the id of the `PrintJob` row the recorder reserves just before the start command, and
 * of the `DispatchJob` journal row written at enqueue. Between them they answer every
 * question a binder has: still on its way, printed (see the job), or ended without a
 * print. Domain-neutral: callers decide what each outcome means for their own record.
 */
import type { AnyPrismaClient } from './prisma.js'

/**
 * How long a dispatch id may have no journal row before it counts as gone. The journal
 * insert is fire-and-forget at enqueue, so a reader can briefly see the binder's row
 * before the journal's; past this window a missing row means it was pruned or cleaned up.
 */
export const DISPATCH_JOURNAL_WRITE_GRACE_MS = 5 * 60_000

type PrintJobRow = NonNullable<Awaited<ReturnType<AnyPrismaClient['printJob']['findFirst']>>>

export type DispatchAttempt =
  /** The printer job exists; its own result fields say how the print went. */
  | { state: 'recorded'; job: PrintJobRow }
  /**
   * Still queued or uploading, or too recent to judge. `printerId` is the journal's
   * target printer, null when no journal row exists yet.
   */
  | { state: 'in-flight'; printerId: string | null }
  /**
   * The upload or start failed. The dispatcher can still retry it in place under the same
   * id while it holds the job in memory, so a binder should stay re-adoptable.
   */
  | { state: 'failed'; finishedAt: Date }
  /**
   * Ended for good without a printer job: cancelled before start, interrupted by a server
   * restart, or its history was deleted. `result` is null when nothing says how it ended.
   */
  | { state: 'ended'; result: 'failed' | 'cancelled' | null; finishedAt: Date }

/**
 * Look up the outcome of dispatch `dispatchJobId`.
 *
 * @param boundAt When the caller bound its record to this dispatch; used only to tell a
 *   journal row that is not written yet from one that no longer exists.
 * @param now Injected for tests.
 */
export async function resolveDispatchAttempt(
  prismaClient: AnyPrismaClient,
  dispatchJobId: string,
  boundAt: Date,
  now: Date = new Date()
): Promise<DispatchAttempt> {
  const job = await prismaClient.printJob.findFirst({ where: { id: dispatchJobId } })
  if (job) return { state: 'recorded', job }

  const journal = await prismaClient.dispatchJob.findFirst({
    where: { id: dispatchJobId },
    select: { status: true, printerId: true, finishedAt: true, updatedAt: true }
  })

  if (!journal) {
    if (now.getTime() - boundAt.getTime() < DISPATCH_JOURNAL_WRITE_GRACE_MS) return { state: 'in-flight', printerId: null }
    return { state: 'ended', result: null, finishedAt: now }
  }

  const finishedAt = journal.finishedAt ?? journal.updatedAt
  switch (journal.status) {
    case 'queued':
    case 'uploading':
      return { state: 'in-flight', printerId: journal.printerId }
    case 'failed':
      return { state: 'failed', finishedAt }
    case 'cancelled':
      return { state: 'ended', result: 'cancelled', finishedAt }
    case 'interrupted':
      return { state: 'ended', result: 'failed', finishedAt }
    default:
      // `sent` always reserves a PrintJob row first, so a sent dispatch with no row means
      // its history entry was deleted: the print's outcome is no longer known.
      return { state: 'ended', result: null, finishedAt }
  }
}

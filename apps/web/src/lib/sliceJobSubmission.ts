/**
 * What `SliceFileModal` passes with a submission, and what a host does with a job the full 3D
 * editor gave up on.
 *
 * The editor keeps its slice progress dialog up until its `onSlice` settles, and the library host
 * waits for its job request when the editor submits (`keepDialogOpen`), so the result dialog opens
 * before that progress closes. The editor can still be cancelled while the request runs. The
 * browser cannot recall a request the server is already handling, so a job that comes back after
 * the editor gave up is cancelled here, quietly, and the host opens nothing for it.
 *
 * Only the library flow hosts the full editor today (`SliceFileModal`'s `editorOnly`); the print,
 * queue, re-slice and orders flows use the slim dialog, which never sets `keepDialogOpen`.
 */
import type { QueryClient } from '@tanstack/react-query'
import type { LibraryFile, SlicingJob } from '@printstream/shared'
import { apiFetch } from './apiClient'
import { suppressJobToast } from './dialogToastSuppression'
import { refreshSlicingJobs } from './slicingJobsCache'

/** The third argument of `SliceFileModal`'s `onSubmit`. */
export interface SliceSubmitOptions {
  /** The full editor submitted: wait for the job so its progress hands straight to the next dialog. */
  keepDialogOpen?: boolean
  /** The file the editor actually slices (an editor-born project adopts its first saved file). */
  sourceFile?: LibraryFile
  /** Aborted when the editor's slice attempt is cancelled or superseded. */
  signal?: AbortSignal
}

/**
 * Call first in a host's `onSuccess`. When the editor gave up on this slice while its job request
 * was running (`signal` aborted), cancel the job the server created anyway, keep its toast hidden,
 * and return true so the host opens nothing for it. Otherwise return false.
 *
 * The toast stays suppressed for the rest of the session: the user already dismissed this slice,
 * and a "Cancelled" toast for it would read as a failure of something they did not ask for. A
 * cancel that fails leaves an unreferenced output, which the server's cleanup sweep removes.
 */
export function abandonCancelledSliceJob(
  queryClient: QueryClient,
  job: Pick<SlicingJob, 'id'>,
  signal: AbortSignal | undefined
): boolean {
  if (!signal?.aborted) return false

  suppressJobToast('slicing', job.id)
  void cancelAbandonedJob(queryClient, job.id)
  return true
}

/** Best-effort cancel of an abandoned job, then let the job list catch up. */
async function cancelAbandonedJob(queryClient: QueryClient, jobId: string): Promise<void> {
  try {
    await apiFetch(`/api/slicing/jobs/${jobId}/cancel`, { method: 'POST' })
  } catch (error) {
    // Not shown to the user (see abandonCancelledSliceJob), but kept observable in the log.
    console.warn(`[slicing] could not cancel abandoned slicing job ${jobId}`, error)
  } finally {
    refreshSlicingJobs(queryClient)
  }
}

/**
 * Print-history actions used by PrintersView.
 *
 * The page owns the confirmation and print-flow dialogs. This hook owns the
 * reprint/delete requests, pending replay identity, and affected query refreshes.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { extractErrorMessage, type PrintDispatchJob } from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { toast } from '../lib/toast'
import { tr } from '../localization/i18n'

/** Keep job actions and their cache effects together for the active workspace. */
export function usePrinterJobMutations() {
  const queryClient = useQueryClient()
  const [replayingJobId, setReplayingJobId] = useState<string | null>(null)

  const restartJob = useMutation({
    mutationFn: async (input: { jobId: string; body?: Record<string, unknown> }) => {
      setReplayingJobId(input.jobId)
      return await apiFetch<void | { job: PrintDispatchJob }>(`/api/jobs/${input.jobId}/reprint`, {
        method: 'POST',
        ...(input.body ? { body: input.body } : {})
      })
    },
    onSettled: () => {
      setReplayingJobId(null)
    },
    onSuccess: () => {
      // Printer statuses arrive live. Refreshing their cache here can empty it: the refetch runs
      // whichever subscriber's query was set last, and a plugin on the page (plate clearing) has no
      // request behind its own. Every printer would then read offline until its next report.
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['jobs'] }),
        queryClient.invalidateQueries({ queryKey: ['print-dispatch'] })
      ])
    }
  })

  const deleteHistoryJob = useMutation({
    mutationFn: (jobId: string) => apiFetch<void>(`/api/jobs/${jobId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(tr('jobs.history.toast-deleted'))
      void queryClient.invalidateQueries({ queryKey: ['jobs'] })
    },
    onError: (error) => {
      toast.error(extractErrorMessage(error))
    }
  })

  return { restartJob, deleteHistoryJob, replayingJobId }
}

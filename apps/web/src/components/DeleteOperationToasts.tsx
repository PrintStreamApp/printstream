/**
 * Global toasts for long-running deletes (library sweeps, printer removals),
 * grouped so a batch of them costs one toast with a line each.
 *
 * Renders into the app's single `StatusToastStack` as a child of it, it must
 * not portal a stack of its own, or two stacks land in the same corner.
 */
import { useEffect, useMemo, useState } from 'react'
import type { DeleteOperationJob } from '@printstream/shared'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '../lib/apiClient'
import { readCurrentWorkspaceScopeKey, workspaceQueryKeys } from '../lib/workspaceScope'
import { jobBelongsInToastStack, useWatchedRunningJobIds } from '../lib/toastJobVisibility'
import { StatusToastGroup, type StatusToastGroupItem } from './StatusToastGroup'
import { tr, useTr } from '../localization/i18n'
import type { StatusToastGroupWording } from '../lib/statusToastGroup'

const MAX_ITEMS = 8
const FINISHED_AUTO_DISMISS_MS = 5_000
const DELETE_WORDING: StatusToastGroupWording = {
  running: (count) => tr('toasts.delete.running', { count }),
  runningOf: (active, total) => tr('toasts.delete.running-of', { active, count: total }),
  allFailed: (count) => tr('toasts.delete.all-failed', { count }),
  someFailed: (failed, total) => tr('toasts.delete.some-failed', { failed, count: total }),
  done: (count) => tr('toasts.delete.done', { count })
}

export function DeleteOperationToasts() {
  const { tr } = useTr()
  const workspaceScopeKey = readCurrentWorkspaceScopeKey()
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const jobsQuery = useQuery({
    queryKey: workspaceQueryKeys.deleteOperations(workspaceScopeKey),
    queryFn: () => apiFetch<{ jobs: DeleteOperationJob[] }>('/api/delete-operations'),
    refetchInterval: (query) => query.state.data?.jobs.some((job) => isActive(job)) ? 2_000 : 10_000
  })

  const jobs = useMemo(() => jobsQuery.data?.jobs ?? [], [jobsQuery.data])
  // The third stack on the same rule (`lib/toastJobVisibility.ts`): all three render into one
  // `StatusToastStack`, so a failed sweep vanishing after 90s beside a failed slice that stays
  // reads as one of them being broken.
  const watchedRunning = useWatchedRunningJobIds(jobs, isActive)
  const visibleJobs = useMemo(() => {
    const now = Date.now()
    return jobs
      .filter((job) => jobBelongsInToastStack(job, {
        isActive: isActive(job),
        isFailed: isFailed(job),
        watchedRunning: watchedRunning.has(job.id)
      }, now))
      .filter((job) => !dismissed.has(job.id) || isActive(job))
      .slice(0, MAX_ITEMS)
  }, [dismissed, jobs, watchedRunning])

  useEffect(() => {
    setDismissed((current) => {
      const known = new Set(jobs.map((job) => job.id))
      let changed = false
      const next = new Set<string>()
      for (const id of current) {
        if (known.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : current
    })
  }, [jobs])

  useEffect(() => {
    const timers = jobs
      .filter((job) => !isActive(job) && !dismissed.has(job.id))
      .map((job) => window.setTimeout(() => {
        setDismissed((current) => new Set(current).add(job.id))
      }, FINISHED_AUTO_DISMISS_MS))
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [dismissed, jobs])

  const items = visibleJobs.map((job): StatusToastGroupItem => ({
    id: job.id,
    title: job.summaryLabel,
    statusLabel: statusLabel(job.status),
    color: statusColor(job.status),
    active: isActive(job),
    // A running delete at 0% has an extent it has not moved through yet; showing
    // that as a determinate bar draws an empty track that reads as stalled.
    progress: isActive(job) && (job.progressPercent ?? 0) <= 0 ? null : job.progressPercent,
    summary: `${job.targetName} - ${job.progressMessage}`,
    error: job.error,
    onDismiss: () => setDismissed((current) => new Set(current).add(job.id)),
    dismissLabel: tr('toasts.delete.dismiss', { name: job.targetName })
  }))

  if (items.length === 0) return null

  return (
    <StatusToastGroup
      items={items}
      wording={DELETE_WORDING}
      onDismissAll={() => setDismissed((current) => {
        const next = new Set(current)
        for (const job of visibleJobs) next.add(job.id)
        return next
      })}
      dismissAllLabel={tr('toasts.delete.dismiss-all')}
    />
  )
}

function isFailed(job: DeleteOperationJob): boolean {
  return job.status === 'failed'
}

function isActive(job: DeleteOperationJob): boolean {
  return job.status === 'queued' || job.status === 'running'
}

function statusLabel(status: DeleteOperationJob['status']): string {
  switch (status) {
    case 'queued':
      return tr('toasts.delete.status.queued')
    case 'running':
      return tr('toasts.delete.status.running')
    case 'completed':
      return tr('toasts.delete.status.completed')
    case 'failed':
      return tr('toasts.delete.status.failed')
  }
}

function statusColor(status: DeleteOperationJob['status']): 'neutral' | 'primary' | 'success' | 'danger' {
  switch (status) {
    case 'queued':
      return 'neutral'
    case 'running':
      return 'primary'
    case 'completed':
      return 'success'
    case 'failed':
      return 'danger'
  }
}

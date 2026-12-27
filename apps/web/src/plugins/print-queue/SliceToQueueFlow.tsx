/**
 * Slice-then-queue flow for an unsliced project 3MF. Slicing needs a target model
 * (gcode is machine-specific), but the queued item must NOT be pinned to a specific
 * printer: the matcher picks the printer at dispatch. So once slicing finishes this
 * hands the sliced output to the queue's own add dialog (which defaults to "any
 * eligible printer", auto-constrained to the sliced model), instead of the print
 * setup's forced printer selection.
 */
import { useCallback, useEffect, useState, type ComponentProps } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { LibraryFile, Printer, QueueOrderLink, SlicingCapabilities, SlicingJobResponse } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { prefetchSlicingPresets } from '../../lib/slicingPresetsQuery'
import { refreshSlicingJobs, seedSlicingJob } from '../../lib/slicingJobsCache'
import { SliceFileModal } from '../../components/library/SliceFileModal'
import { buildCreateSlicingJobBody } from '../../lib/libraryViewHelpers'
import { SliceThenPrintModal } from '../../components/library/SliceThenPrintModal'
import { useTr } from '../../localization/i18n'
import { QueueItemDialog } from './QueueItemDialog'

type SliceFlowSubmitInput = Parameters<ComponentProps<typeof SliceFileModal>['onSubmit']>[0]
type SliceFlowSubmitAction = Parameters<ComponentProps<typeof SliceFileModal>['onSubmit']>[1]

export function SliceToQueueFlow({
  file,
  onClose,
  orderLink,
  defaultPlate
}: {
  file: LibraryFile
  onClose: () => void
  /** Link the queued output to an order print (orders "Add to queue" flow). */
  orderLink?: QueueOrderLink
  /** Preselect this plate in the slice + queue dialogs. */
  defaultPlate?: number
}) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [jobId, setJobId] = useState<string | null>(null)

  // If the user leaves before the sliced output is added to the queue it's still a hidden
  // slice artifact: discard it so it isn't orphaned. Once the add "keeps" (un-hides) it,
  // discard is a server-side no-op, so this is safe to call on every close.
  const handleClose = useCallback(() => {
    if (jobId) {
      void apiFetch(`/api/slicing/jobs/${jobId}/discard`, { method: 'POST' }).catch(() => undefined)
    }
    onClose()
  }, [jobId, onClose])

  // Back steps out of the queue setup and returns to the still-mounted slice settings,
  // discarding the throwaway sliced output so re-slicing starts clean.
  const handleBackToConfig = useCallback(() => {
    if (jobId) {
      void apiFetch(`/api/slicing/jobs/${jobId}/discard`, { method: 'POST' }).catch(() => undefined)
    }
    setJobId(null)
  }, [jobId])

  const printersQuery = useQuery<{ printers: Printer[] }>({
    queryKey: ['printers'],
    queryFn: ({ signal }) => apiFetch<{ printers: Printer[] }>('/api/printers', { signal })
  })
  const slicingCapabilitiesQuery = useQuery<SlicingCapabilities>({
    queryKey: ['slicing-capabilities'],
    queryFn: ({ signal }) => apiFetch<SlicingCapabilities>('/api/slicing/capabilities', { signal })
  })
  // Warm the slicer profile catalogue before the queue's slice dialog needs it.
  const slicingCapabilitiesData = slicingCapabilitiesQuery.data
  useEffect(() => {
    prefetchSlicingPresets(queryClient, slicingCapabilitiesData)
  }, [queryClient, slicingCapabilitiesData])

  const startSlicingJob = useMutation({
    mutationFn: async (input: { action: SliceFlowSubmitAction } & SliceFlowSubmitInput) => {
      const body = buildCreateSlicingJobBody(input, {
        sourceFileId: file.id,
        outputFolderId: null,
        hiddenOutput: true
      })
      return apiFetch<SlicingJobResponse>('/api/slicing/jobs', { method: 'POST', body })
    },
    onSuccess: (response) => {
      // Seeded, not awaited: the queue step below reads the job out of the list cache, and
      // waiting on a list refetch to hand it over is what wedges the button (see
      // slicingJobsCache).
      seedSlicingJob(queryClient, response.job)
      refreshSlicingJobs(queryClient)
      setJobId(response.job.id)
    }
  })

  if (!printersQuery.data) return null

  // The slice settings stay mounted beneath the queue setup so "Back" returns to them
  // with the form intact (rather than closing and reopening a fresh dialog).
  return (
    <>
      <SliceFileModal
        // Re-mount per file: the dialog's per-file state (materials, one-shot default
        // seeding) must not survive a target swap. See LibraryView's mount.
        key={file.id}
        file={file}
        printers={printersQuery.data.printers}
        capabilities={slicingCapabilitiesQuery.data ?? null}
        capabilitiesLoading={slicingCapabilitiesQuery.isLoading && !slicingCapabilitiesQuery.data}
        capabilitiesError={slicingCapabilitiesQuery.error instanceof Error ? slicingCapabilitiesQuery.error.message : null}
        submitting={startSlicingJob.isPending}
        submitAction={startSlicingJob.variables?.action ?? null}
        submitError={startSlicingJob.error instanceof Error ? startSlicingJob.error.message : null}
        flow="print"
        defaultPlateNumber={defaultPlate ?? 1}
        flowCopy={{
          title: tr('queue.slice.title'),
          description: tr('queue.slice.description'),
          continueLabel: tr('queue.slice.continue')
        }}
        onClose={handleClose}
        onSubmit={(input, action) => startSlicingJob.mutate({ action, ...input })}
      />
      {jobId && (
        <SliceThenPrintModal
          sourceFile={file}
          jobId={jobId}
          printers={printersQuery.data.printers}
          trackingCopy={{
            title: tr('queue.add-to-queue'),
            pendingText: tr('queue.slice.pending'),
            readyText: tr('queue.slice.ready')
          }}
          renderReady={(outputFile, sliceWarnings) => (
            <QueueItemDialog
              open
              notice={sliceWarnings}
              onClose={handleClose}
              // Back returns to the still-open slice settings to re-slice.
              onBack={handleBackToConfig}
              fixedFile={{ id: outputFile.id, name: outputFile.name }}
              orderLink={orderLink}
              defaultPlate={defaultPlate}
            />
          )}
          onClose={handleClose}
        />
      )}
    </>
  )
}

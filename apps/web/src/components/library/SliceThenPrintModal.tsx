/**
 * Slice-then-print and slice-result dialogs extracted from `pages/LibraryView.tsx`.
 *
 * `SliceThenPrintModal` tracks a slicing job spawned by the "print" action and,
 * once the job is ready, swaps itself for the shared `PrintModal` against the
 * sliced output. `SliceResultModal` tracks a "slice without saving" job, shows
 * the usage estimates when ready, and lets the user preview, keep (un-hide), or
 * print the gcode. Both are exported for reuse by the printers and orders flows.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  DialogActions,
  ModalClose,
  Sheet,
  Stack,
  Typography
} from '@mui/joy'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { LibraryFile, LibraryFolder, Printer, SlicingJobResponse, StartOrderPrintInput } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { refreshSlicingJobs, seedSlicingJob } from '../../lib/slicingJobsCache'
import { invalidateLibraryListQueries } from '../../lib/libraryQueryInvalidation'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { SlicingEngineLog } from '../SlicingEngineLog'
import { PluginSlot } from '../../plugin/PluginSlot'
import { formatLibraryFileName, splitLibraryFileNameForRename } from '../../lib/libraryDisplay'
import { LibraryDestinationDialog } from '../LibraryDestinationDialog'
import {
  formatSlicingJobError,
  formatSlicingProgress,
  getLatestSlicingProgressFrame,
  getSlicingProgressPercent,
  getSlicingJobStatusLabel,
  slicingPlateFailures,
  slicingStatusColor
} from '../../lib/slicingJobPresentation'
import { buildDefaultAmsMappingFromSlicingTarget, resolveSlicingLeaveAction } from '../../lib/slicingPrintHandoff'
import { SliceEstimates } from './SliceEstimates'
import { SlicePlateFailures } from './SlicePlateFailures'
import { SliceResultPanel } from './SliceResultPanel'
import { SliceResultWarnings } from './SliceResultWarnings'
import { toast } from '../../lib/toast'
import { suppressJobToast } from '../../lib/dialogToastSuppression'
import { useRetrySlicingJob } from '../../hooks/useRetrySlicingJob'
import { useSlicingJob } from '../../hooks/useSlicingJob'
import { PrintModal } from './PrintModal'
import { ProgressBar } from '../ProgressBar'
import { useTr } from '../../localization/i18n'

/** A slicing job is still running (and therefore cancellable) until a terminal state. */
function isSlicingInProgress(status: string): boolean {
  return status !== 'ready' && status !== 'failed' && status !== 'cancelled'
}

/**
 * Run an orphan-cleanup (cancel an in-flight slice / discard an unkept output) on a REAL unmount
 * only, NOT React 18 StrictMode's dev mount→unmount→remount. StrictMode runs setup→cleanup→setup
 * synchronously to stress-test effects; a naive unmount cleanup here would fire that throwaway
 * cleanup and cancel a slice the instant the tracker opens. So the side effect is deferred a
 * macrotask and cleared if the component re-mounts in the same tick (StrictMode), while a genuine
 * unmount has no follow-up setup to clear it. `cleanup` is read from a ref so it sees the latest
 * job/commit state.
 */
function useOrphanSliceCleanup(cleanup: () => void): void {
  const cleanupRef = useRef(cleanup)
  cleanupRef.current = cleanup
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    return () => {
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        cleanupRef.current()
      }, 0)
    }
  }, [])
}

export function SliceThenPrintModal({
  sourceFile,
  jobId,
  printers,
  preferredPrinterId,
  lockPrinterSelection = false,
  submitPrint,
  printTitle,
  printSubmitLabel,
  renderReady,
  trackingCopy,
  onBack,
  onClose
}: {
  sourceFile: LibraryFile
  jobId: string
  printers: Printer[]
  preferredPrinterId?: string
  lockPrinterSelection?: boolean
  /** Override the final PrintModal heading/submit label (e.g. for "add to queue"). */
  printTitle?: string
  printSubmitLabel?: string
  /**
   * When set, render this instead of the print setup once slicing is ready: e.g. the
   * queue flow hands the sliced output to its own add dialog (no forced printer choice)
   * rather than going to printer selection. `sliceWarnings` is what the slice warned about,
   * nothing when it did not; the step has to show it, since the results dialog is skipped.
   */
  renderReady?: (outputFile: LibraryFile, sliceWarnings: ReactNode) => ReactNode
  /**
   * Copy for the transient progress dialog shown while slicing runs (before the
   * handoff to the terminal step). Defaults describe the print handoff; flows that
   * end somewhere other than printing (e.g. "add to queue") override it so the
   * heading and helper text stay accurate.
   */
  trackingCopy?: { title?: string; pendingText?: string; readyText?: string }
  /**
   * Override the final print submission (default posts to the slicing job's
   * own print endpoint). `outputFile` is the sliced library file being
   * dispatched: e.g. the orders flow records it against the order item.
   */
  submitPrint?: (input: {
    printerId: string
    body: Omit<StartOrderPrintInput, 'printerId'>
    outputFile: LibraryFile
  }) => Promise<void>
  /**
   * When provided, the print setup shows a "Back" action that returns to the
   * still-mounted slice settings underneath (discarding the throwaway output so
   * re-slicing starts clean). Without it, only Cancel/Print are offered.
   */
  onBack?: () => void
  onClose: () => void
}) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  // The job's own record, not the list: the list carries only active/recent jobs now, and a
  // dialog left open after its slice settles must keep seeing the job (seeded by seedSlicingJob).
  const slicingJobQuery = useSlicingJob(jobId)
  const retrySlicing = useRetrySlicingJob()
  // While this dialog tracks the job, suppress its redundant global toast.
  useEffect(() => suppressJobToast('slicing', jobId), [jobId])
  const job = slicingJobQuery.data?.job ?? null
  const defaultAmsMapping = useMemo(
    () => (job?.target.mode === 'realPrinter' ? buildDefaultAmsMappingFromSlicingTarget(job.target) : null),
    [job?.target]
  )
  const outputFileQuery = useQuery({
    queryKey: ['library-file', job?.outputFileId ?? 'missing'],
    queryFn: ({ signal }) => apiFetch<{ file: LibraryFile }>(`/api/library/${job?.outputFileId}`, { signal }),
    enabled: Boolean(job?.status === 'ready' && job.outputFileId)
  })

  // Cancelling/leaving must not orphan an in-flight job, and once the user has dismissed
  // we must never hand off to the next step: the cancel can race a near-complete slice, and
  // proceeding would present a possibly-incomplete output as a finished one.
  const jobRef = useRef(job)
  jobRef.current = job
  const dismissHandledRef = useRef(false)
  // Set once the sliced output has actually been dispatched to a printer, so leaving
  // the dialog afterwards keeps the printed file instead of discarding it (PrintModal
  // calls onClose on a successful print).
  const printedRef = useRef(false)
  // Cancel a still-running slice, or discard a finished-but-unused hidden output, so
  // leaving never orphans the job. A printed output is kept.
  const runOrphanCleanup = useCallback(() => {
    dismissHandledRef.current = true
    const current = jobRef.current
    const action = resolveSlicingLeaveAction({
      status: current?.status,
      outputFileId: current?.outputFileId,
      printed: printedRef.current
    })
    if (action === 'cancel') {
      void apiFetch(`/api/slicing/jobs/${jobId}/cancel`, { method: 'POST' })
        .then(() => queryClient.invalidateQueries({ queryKey: ['slicing-jobs'] }))
        .catch(() => undefined)
    } else if (action === 'discard') {
      // Sliced but left before printing: discard the hidden throwaway output.
      void apiFetch(`/api/slicing/jobs/${jobId}/discard`, { method: 'POST' }).catch(() => undefined)
    }
  }, [jobId, queryClient])
  // Dismiss (Cancel / backdrop / Escape) abandons the whole flow.
  const handleDismiss = useCallback(() => {
    runOrphanCleanup()
    onClose()
  }, [runOrphanCleanup, onClose])
  // Back steps out of the print setup and returns to the slice settings still mounted
  // underneath; the throwaway output is discarded so re-slicing starts clean.
  const handleBack = useCallback(() => {
    runOrphanCleanup()
    onBack?.()
  }, [runOrphanCleanup, onBack])
  // Unmounted without an explicit dismiss (e.g. navigated away): cancel a running
  // slice, or discard an unprinted finished output, rather than orphaning it.
  useOrphanSliceCleanup(() => {
    if (dismissHandledRef.current) return
    const current = jobRef.current
    const action = resolveSlicingLeaveAction({
      status: current?.status,
      outputFileId: current?.outputFileId,
      printed: printedRef.current
    })
    if (action === 'cancel') {
      void apiFetch(`/api/slicing/jobs/${jobId}/cancel`, { method: 'POST' }).catch(() => undefined)
    } else if (action === 'discard') {
      void apiFetch(`/api/slicing/jobs/${jobId}/discard`, { method: 'POST' }).catch(() => undefined)
    }
  })

  if (job?.status === 'ready' && outputFileQuery.data?.file && !dismissHandledRef.current) {
    const outputFile = outputFileQuery.data.file
    const sliceWarnings = <SliceResultWarnings metadata={job.metadata} />
    if (renderReady) return <>{renderReady(outputFile, sliceWarnings)}</>
    return (
      <PrintModal
        file={outputFile}
        notice={sliceWarnings}
        printers={printers}
        title={printTitle}
        submitLabel={printSubmitLabel}
        defaultPrinterId={job.target.mode === 'realPrinter' ? job.target.printerId : preferredPrinterId}
        lockPrinterSelection={lockPrinterSelection}
        // The first plate in the result: plate 1 may be one that could not be sliced.
        defaultPlate={job.plate > 0 ? job.plate : job.metadata?.plates?.[0]?.index ?? 1}
        defaultAmsMapping={defaultAmsMapping}
        submitPrint={async ({ printerId, body }) => {
          if (submitPrint) {
            await submitPrint({ printerId, body, outputFile })
          } else {
            await apiFetch(`/api/slicing/jobs/${job.id}/print`, {
              method: 'POST',
              body: {
                printerId,
                ...body
              }
            })
          }
          // The output is now consumed by a real print; leaving must not discard it.
          printedRef.current = true
        }}
        onBack={onBack ? handleBack : undefined}
        // A model mismatch is fixed by slicing again for the selected printer: the same step back.
        onReslice={onBack ? handleBack : undefined}
        onClose={handleDismiss}
      />
    )
  }

  const progressFrame = job ? getLatestSlicingProgressFrame(job) : null
  const progressPercent = job ? getSlicingProgressPercent(job, progressFrame) : null
  const displayName = formatLibraryFileName(job?.outputFileName ?? sourceFile.name)
  const loadingOutputFile = job?.status === 'ready' && outputFileQuery.isLoading
  const jobError = outputFileQuery.error instanceof Error
    ? outputFileQuery.error.message
    : (job ? formatSlicingJobError(job) : null)
  // Its list of plates says all of it, and with every reason.
  const everyPlateFailed = !outputFileQuery.error && job?.errorText?.key === 'slicer.error.every-plate-failed' && slicingPlateFailures(job).length > 0

  return (
    <Modal open onClose={handleDismiss}>
      <ScrollableModalDialog sx={{ maxWidth: 520, width: '100%' }}>
        <ModalClose />
        <Typography level="h4">{trackingCopy?.title ?? tr('library.slice.print-now')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1 }}>
          <Stack spacing={1.25}>
            {job?.status !== 'cancelled' && <Typography level="body-sm" textColor="text.tertiary">
              {job && (job.status === 'ready'
                ? (trackingCopy?.readyText ?? tr('library.slice.finished-loading-print'))
                : (trackingCopy?.pendingText ?? tr('library.slice.pending-print')))}
            </Typography>}

            {slicingJobQuery.isLoading && !job && (
              <Stack direction="row" spacing={1} alignItems="center">
                <CircularProgress size="sm" />
                <Typography level="body-sm" textColor="text.secondary">{tr('library.slice.loading-job')}</Typography>
              </Stack>
            )}

            {!slicingJobQuery.isLoading && !job && (
              <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                {tr('library.slice.job-gone')}
              </Alert>
            )}

            {job && (
              <Sheet variant="outlined" sx={{ p: 1.25, borderRadius: 'sm' }}>
                <Stack spacing={1}>
                  <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
                    <Typography level="title-md" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                      {displayName}
                    </Typography>
                    <Chip size="sm" variant="soft" color={slicingStatusColor(job)}>
                      {getSlicingJobStatusLabel(job)}
                    </Chip>
                  </Stack>
                  {job.status !== 'cancelled' && <ProgressBar
                    value={progressPercent}
                    color={slicingStatusColor(job)}
                  />}
                  {job.status !== 'cancelled' && <Typography level="body-sm" textColor="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {loadingOutputFile ? tr('library.slice.loading-sliced-file') : formatSlicingProgress(job, progressFrame)}
                  </Typography>}
                  {job.status === 'cancelled' && (
                    <Alert color="warning" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                      {tr('library.slice.cancelled')}
                    </Alert>
                  )}
                  {(job.status === 'failed' || isSlicingInProgress(job.status)) && (
                    <SlicePlateFailures failures={slicingPlateFailures(job)} outcome={job.status === 'failed' ? 'failed' : 'running'} />
                  )}
                  {jobError && job.status !== 'cancelled' && !everyPlateFailed && (
                    <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                      {jobError}
                    </Alert>
                  )}
                  {/* The summarised error is one sentence; when it is not enough, the engine's own
                      output is the next place to look and used to be unreachable from the app. */}
                  {job.status === 'failed' && <SlicingEngineLog jobId={job.id} />}
                </Stack>
              </Sheet>
            )}
          </Stack>
        </ScrollableDialogBody>
        <DialogActions>
          {job && isSlicingInProgress(job.status) ? (
            // No plain "Close" while slicing runs: dismissing would orphan the job and
            // could hand off a half-finished slice, so the only exit cancels the slice.
            <Button type="button" variant="plain" color="danger" onClick={handleDismiss}>
              {tr('library.slice.cancel-slicing')}
            </Button>
          ) : (
            <>
              <Button type="button" variant="plain" color="neutral" onClick={handleDismiss}>{tr('common.close')}</Button>
              {/* An open slice dialog suppresses this job's toast (`dialogToastSuppression`), so
                  while the user is here this is the ONLY place the retry exists. */}
              {job?.status === 'failed' && (
                <Button
                  type="button"
                  variant="solid"
                  color="primary"
                  startDecorator={<RefreshRoundedIcon />}
                  loading={retrySlicing.isPending}
                  onClick={() => retrySlicing.mutate(job.id)}
                >
                  {tr('common.retry')}
                </Button>
              )}
            </>
          )}
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

/**
 * Results dialog for a "slice without saving" run: tracks the slicing job, shows the
 * estimates (print time, filament, cost) when ready, and lets the user preview the sliced
 * toolpaths (via the model-studio plugin's `library.overlays` slot, which works on the
 * still-hidden output file), keep the gcode (un-hide it into the library) and/or print it.
 * Stays open after saving.
 *
 * Because it also stays open after PRINTING, the print setup it hands off to confirms the
 * send in place (`showSentConfirmation`) instead of leaving the dispatch toast to say so
 * beside a dialog the user is still looking at.
 */
export function SliceResultModal({
  sourceFile,
  jobId,
  printers,
  canPrint,
  folders,
  bridgeId,
  bridgeName,
  showRoot,
  retainReadyResultOnClose = false,
  onClose
}: {
  sourceFile: LibraryFile
  jobId: string
  printers: Printer[]
  canPrint: boolean
  folders: LibraryFolder[]
  bridgeId: string | null
  bridgeName: string | null
  showRoot: boolean
  /** Hide a completed, uncommitted result without discarding it so its owner can reopen it. */
  retainReadyResultOnClose?: boolean
  onClose: (result: { retained: boolean }) => void
}) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  // The job's own record, not the list: see the sibling dialog above.
  const slicingJobQuery = useSlicingJob(jobId)
  const retrySlicing = useRetrySlicingJob()
  useEffect(() => suppressJobToast('slicing', jobId), [jobId])
  const [printPlateIndex, setPrintPlateIndex] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const [printed, setPrinted] = useState(false)
  const [previewPlateIndex, setPreviewPlateIndex] = useState<number | null>(null)
  const job = slicingJobQuery.data?.job ?? null
  // Keep the latest job/commit state in refs so the close handler and the unmount cleanup
  // act on current values without re-subscribing.
  const jobRef = useRef(job)
  jobRef.current = job
  const savedRef = useRef(saved)
  savedRef.current = saved
  const printedRef = useRef(printed)
  printedRef.current = printed
  const dismissHandledRef = useRef(false)
  // Closing normally abandons the slice. An editor-owned result can instead be hidden and retained
  // until that editor changes its request or closes, which makes a same-session re-slice instant.
  const handleClose = useCallback(() => {
    dismissHandledRef.current = true
    const current = jobRef.current
    const retained = Boolean(
      retainReadyResultOnClose
      && !savedRef.current
      && !printedRef.current
      && current?.status === 'ready'
      && current.outputFileId
    )
    if (current && isSlicingInProgress(current.status)) {
      void apiFetch(`/api/slicing/jobs/${jobId}/cancel`, { method: 'POST' })
        .then(() => queryClient.invalidateQueries({ queryKey: ['slicing-jobs'] }))
        .catch(() => undefined)
    } else if (!retained && !savedRef.current && !printedRef.current && current?.status === 'ready' && current.outputFileId) {
      void apiFetch(`/api/slicing/jobs/${jobId}/discard`, { method: 'POST' }).catch(() => undefined)
    }
    onClose({ retained })
  }, [jobId, queryClient, retainReadyResultOnClose, onClose])
  // Torn down without an explicit close (e.g. navigated away): apply the same cleanup so a
  // running job is cancelled and an unkept output discarded rather than orphaned.
  useOrphanSliceCleanup(() => {
    if (dismissHandledRef.current) return
    const current = jobRef.current
    if (current && isSlicingInProgress(current.status)) {
      void apiFetch(`/api/slicing/jobs/${jobId}/cancel`, { method: 'POST' }).catch(() => undefined)
    } else if (!savedRef.current && !printedRef.current && current?.status === 'ready' && current.outputFileId) {
      void apiFetch(`/api/slicing/jobs/${jobId}/discard`, { method: 'POST' }).catch(() => undefined)
    }
  })
  const defaultAmsMapping = useMemo(
    () => (job?.target.mode === 'realPrinter' ? buildDefaultAmsMappingFromSlicingTarget(job.target) : null),
    [job?.target]
  )
  const cancelSlicing = useMutation({
    mutationFn: () => apiFetch<SlicingJobResponse>(`/api/slicing/jobs/${jobId}/cancel`, { method: 'POST' }),
    // Seeded, not awaited: see slicingJobsCache.
    onSuccess: (response) => { seedSlicingJob(queryClient, response.job); refreshSlicingJobs(queryClient) }
  })
  const [saveDestinationOpen, setSaveDestinationOpen] = useState(false)
  const saveToLibrary = useMutation({
    mutationFn: async (vars: { outputFolderId: string | null; outputFileName?: string }) =>
      apiFetch<{ file: { id: string; name: string } }>(`/api/slicing/jobs/${jobId}/save`, { method: 'POST', body: vars }),
    onSuccess: async (response) => {
      setSaved(true)
      setSaveDestinationOpen(false)
      toast.success(tr('library.slice.saved-to-library', { name: formatLibraryFileName(response.file.name) }))
      // The sliced output is a brand-new library file; the open editor's own source scene is
      // unchanged, so invalidate only the LIST (not editor scene caches, which would force a
      // mid-edit viewport rebuild). The editor's own save uses the full variant.
      await invalidateLibraryListQueries(queryClient)
    },
    onError: (error: unknown) => {
      toast.error(error instanceof Error ? error.message : tr('library.slice.save-failed'))
    }
  })
  const outputFileQuery = useQuery({
    queryKey: ['library-file', job?.outputFileId ?? 'missing'],
    queryFn: ({ signal }) => apiFetch<{ file: LibraryFile }>(`/api/library/${job?.outputFileId}`, { signal }),
    enabled: Boolean(printPlateIndex != null && job?.status === 'ready' && job.outputFileId)
  })

  if (printPlateIndex != null && canPrint && job?.status === 'ready' && outputFileQuery.data?.file) {
    return (
      <PrintModal
        file={outputFileQuery.data.file}
        printers={printers}
        defaultPrinterId={job.target.mode === 'realPrinter' ? job.target.printerId : undefined}
        defaultPlate={printPlateIndex}
        defaultAmsMapping={defaultAmsMapping}
        // Printing here returns to THIS dialog rather than to the page, so the send confirms
        // itself: the dispatch toast alone reads as nothing having happened when the results
        // dialog (and, for an editor slice, the 3D editor behind it) reappears unchanged.
        showSentConfirmation
        submitPrint={async ({ printerId, body }) => {
          await apiFetch(`/api/slicing/jobs/${job.id}/print`, { method: 'POST', body: { printerId, ...body } })
          setPrinted(true)
        }}
        onClose={() => setPrintPlateIndex(null)}
      />
    )
  }

  const ready = job?.status === 'ready'
  const progressFrame = job ? getLatestSlicingProgressFrame(job) : null
  const progressPercent = job ? getSlicingProgressPercent(job, progressFrame) : null
  const displayName = formatLibraryFileName(job?.outputFileName ?? sourceFile.name)
  const jobError = job ? formatSlicingJobError(job) : null
  // Its list of plates says all of it, and with every reason.
  const everyPlateFailed = job?.errorText?.key === 'slicer.error.every-plate-failed' && slicingPlateFailures(job).length > 0
  const outputNameParts = splitLibraryFileNameForRename(job?.outputFileName ?? sourceFile.name)
  return (
    <>
    <Modal open onClose={handleClose}>
      <ScrollableModalDialog sx={{ maxWidth: 480, width: '100%' }}>
        {/* The only pointer exit while a slice runs: the footer's "Cancel slicing" cancels in place
            and leaves the dialog up on the cancelled result, so without this the sole way out was a
            click outside, which no longer closes a dialog (see `BackAwareModal`). Routed through
            `handleClose` like Escape and Back, so leaving still cancels rather than orphaning. */}
        <ModalClose />
        <Typography level="h4">{tr('library.slice.results-title')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1 }}>
          <Stack spacing={1.25}>
            {slicingJobQuery.isLoading && !job && (
              <Stack direction="row" spacing={1} alignItems="center">
                <CircularProgress size="sm" />
                <Typography level="body-sm" textColor="text.secondary">{tr('library.slice.loading-job')}</Typography>
              </Stack>
            )}
            {!slicingJobQuery.isLoading && !job && (
              <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                {tr('library.slice.job-gone')}
              </Alert>
            )}
            {job && (
              <SliceResultPanel
                displayName={displayName}
                statusLabel={getSlicingJobStatusLabel(job)}
                statusColor={slicingStatusColor(job)}
              >
                {!ready && job.status !== 'failed' && job.status !== 'cancelled' && (
                  <>
                    <ProgressBar value={progressPercent} color={slicingStatusColor(job)} />
                    <Typography level="body-sm" textColor="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                      {formatSlicingProgress(job, progressFrame)}
                    </Typography>
                    <SlicePlateFailures failures={slicingPlateFailures(job)} outcome="running" />
                  </>
                )}
                {ready && (
                  <SliceEstimates
                    metadata={job.metadata}
                    filamentMappings={job.target.filamentMappings}
                    onPreviewPlate={job.outputFileId ? setPreviewPlateIndex : undefined}
                    onPrintPlate={canPrint && job.outputFileId ? setPrintPlateIndex : undefined}
                  />
                )}
                {job.status === 'cancelled' && (
                  <Alert color="warning" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                    {tr('library.slice.cancelled')}
                  </Alert>
                )}
                {job.status === 'failed' && <SlicePlateFailures failures={slicingPlateFailures(job)} outcome="failed" />}
                {jobError && job.status !== 'cancelled' && !everyPlateFailed && (
                  <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                    {jobError}
                  </Alert>
                )}
                {job.status === 'failed' && <SlicingEngineLog jobId={job.id} />}
              </SliceResultPanel>
            )}
          </Stack>
        </ScrollableDialogBody>
        <DialogActions sx={{ gap: { xs: 0.5, sm: 1 } }}>
          {job && isSlicingInProgress(job.status) ? (
            // No plain "Close" while slicing runs, leaving would orphan the output, so the
            // explicit exit cancels. Unlike the X, Escape and Back (all `handleClose`), this one
            // cancels IN PLACE and leaves the dialog up on the cancelled result.
            <Button type="button" variant="plain" color="danger" loading={cancelSlicing.isPending} onClick={() => cancelSlicing.mutate()}>
              {tr('library.slice.cancel-slicing')}
            </Button>
          ) : (
            <Button type="button" size="sm" variant="plain" color="neutral" onClick={handleClose}>{tr('common.close')}</Button>
          )}
          {ready && job.outputFileId && (
            <Button
              type="button"
              size="sm"
              variant="outlined"
              color="neutral"
              startDecorator={<VisibilityRoundedIcon />}
              onClick={() => setPreviewPlateIndex(job.metadata?.plates?.[0]?.index ?? (job.plate > 0 ? job.plate : 1))}
            >
              {tr('library.slice.preview')}
            </Button>
          )}
          {ready && (
            <Button
              type="button"
              size="sm"
              variant="outlined"
              color="neutral"
              aria-label={saved ? tr('library.slice.saved') : tr('library.slice.save-to-library')}
              loading={saveToLibrary.isPending}
              disabled={saved}
              onClick={() => setSaveDestinationOpen(true)}
            >
              {saved ? tr('library.slice.saved') : (
                <>
                  <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>{tr('common.save')}</Box>
                  <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{tr('library.slice.save-to-library')}</Box>
                </>
              )}
            </Button>
          )}
          {/* An open slice dialog suppresses this job's toast (`dialogToastSuppression`), so while
              the user is here this is the ONLY place the retry exists. */}
          {job?.status === 'failed' && (
            <Button
              type="button"
              startDecorator={<RefreshRoundedIcon />}
              loading={retrySlicing.isPending}
              onClick={() => retrySlicing.mutate(job.id)}
            >
              {tr('common.retry')}
            </Button>
          )}
          {ready && canPrint && (
            <Button
              type="button"
              size="sm"
              startDecorator={<PrintRoundedIcon />}
              onClick={() => setPrintPlateIndex(job.metadata?.plates?.[0]?.index ?? (job.plate > 0 ? job.plate : 1))}
            >
              {tr('library.slice.print')}
            </Button>
          )}
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
    {saveDestinationOpen && (
      <LibraryDestinationDialog
        title={tr('library.slice.save-sliced-file')}
        description={tr('library.slice.save-sliced-file-description')}
        showFiles
        fileNameField={{ label: tr('library.slice.file-name'), initialValue: outputNameParts.baseName, extension: outputNameParts.extension || '.gcode.3mf' }}
        initialFolderId={sourceFile.folderId ?? null}
        folders={folders}
        bridgeId={bridgeId}
        bridgeName={bridgeName}
        showRoot={showRoot}
        dialogWidth={720}
        submitting={saveToLibrary.isPending}
        error={saveToLibrary.error instanceof Error ? saveToLibrary.error.message : null}
        confirmActionLabel={({ outputFolderId, rootDestinationLabel }) => outputFolderId ? tr('library.slice.save-here') : tr('library.slice.save-to-root', { destination: rootDestinationLabel })}
        onClose={() => setSaveDestinationOpen(false)}
        onSubmit={({ outputFileName, outputFolderId }) => saveToLibrary.mutate({
          outputFolderId,
          outputFileName: outputFileName ? `${outputFileName}${outputNameParts.extension}` : undefined
        })}
      />
    )}
    {/* Sliced-toolpath preview of the (possibly still hidden) output file; the model-studio
        plugin renders it on top of this dialog, mirroring the slice dialog's own slot. */}
    <PluginSlot
      name="library.overlays"
      context={{
        previewFileId: previewPlateIndex != null && ready ? job?.outputFileId ?? null : null,
        previewPlateIndex: previewPlateIndex ?? undefined,
        onPreviewPrint: canPrint ? (plateIndex: number) => {
          setPreviewPlateIndex(null)
          setPrintPlateIndex(plateIndex)
        } : undefined,
        onPreviewClose: () => setPreviewPlateIndex(null)
      }}
    />
    </>
  )
}

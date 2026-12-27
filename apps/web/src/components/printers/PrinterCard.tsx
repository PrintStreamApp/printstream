import { EntityTagChips } from '../tags/EntityTagChips'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Card, CardContent, Chip, Divider, Stack, Typography } from '@mui/joy'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Printer3dRoundedIcon } from '../../components/Printer3dRoundedIcon'
import { formatPrinterNozzleSizesLabel, getAmsLoadFilamentAvailability, getAmsRescanAvailability, getAmsUnloadFilamentAvailability, getPrinterCalibrationCapabilities, getPrinterDisplayCapabilities, getPrinterControlCapabilities, isPrinterActiveJobStage, isPrinterIdleCompatibleStage, needsSpoolChangeAtPrinter, wasPrintCancelled, type AmsSlot, type AmsUnit, type PrintJob, type PrinterActivePrintObjects, type PrinterCardContentSettings, type Printer, type PrinterCommand, type PrinterStatus } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { buildApiUrl } from '../../lib/apiUrl'
import { usePluginCatalogQuery } from '../../lib/pluginCatalogQuery'
import { isActiveDispatchJob } from '../../lib/dispatchToastVisibility'
import { shouldShowSkipObjectsAction } from '../../lib/printerCardFooterActions'
import { type LinkedDispatchJob } from '../../lib/trackedPrintJobs'
import { toast } from '../../lib/toast'
import { formatPrinterJobDisplayName } from '../../lib/printerJobName'
import { buildPrintPauseMarkerView } from '../../lib/printPauseMarkers'
import { PrinterJobMediaStrip } from '../../components/PrinterJobMediaStrip'
import { usePromptDialog } from '../../components/PromptDialogProvider'
import { PrinterJobProgressBlock } from '../../components/PrinterJobProgressBlock'
import { PrinterCardStatusChips } from './PrinterCardStatusChips'
import { useFooterActionOverflow } from './useFooterActionOverflow'
import { PrinterCardFooterActions } from './PrinterCardFooterActions'
import { PrinterCardActionsMenu } from './PrinterCardActionsMenu'
import {
  dispatchProgressColor,
  dispatchProgressFill,
  dispatchProgressTrack,
  progressBarColor,
  progressBarFill,
  progressBarTrack,
  secondaryStageTextColor
} from '../../components/printerJobProgressTone'
import { OverflowTooltipText } from '../../components/OverflowTooltipText'
import { useLocalStorageState } from '../../hooks/useLocalStorageState'
import { printerExternalSpoolsExpandedKeys } from '../../lib/storageKeys'
import type { SlotEditTarget } from '../../lib/slotEditTarget'
import { amsSlotQuickActionCommand, amsSlotQuickActionSuccessMessage, type AmsSlotQuickAction } from '../../lib/amsSlotCommands'
import {
  formatSecondaryStageLabel,
  getPrinterAttentionSummary
} from '../../lib/printerProgressSummary'
import { useBufferedCoverImage } from '../../hooks/useBufferedCoverImage'
import { PrinterStorageDialogs } from './PrinterStorageDialogs'
import { PluginSlot } from '../../plugin/PluginSlot'
import { webPluginRegistry } from '../../plugin/registry'
import { isPluginActiveByName } from '../../lib/pluginSettings'
import { usePlateClearingState } from '../../lib/plateClearing'
import { computeFilamentRecoverySources } from '../../lib/printerFilamentRecovery'
import { printerHistoryResultColor, dispatchStatusColor, dispatchStatusLabel, formatDispatchProgress, formatPrinterAttentionSummaryText, formatRemaining, formatFinishedAgo, formatLayerSummary, formatEstimatedCompletionTime, formatWifiSignal, isActiveLightMode, lightModeForControl, isPrinterControlCommand, printerControlSuccessMessage, shouldPreferTrackedActiveJobName, printerCardAmsGridColumns, parseStoredBoolean, printerNozzles } from '../../lib/printersViewHelpers'
import { DISPATCHED_START_WARNING_TIMEOUT_MS, printerSettingsLabel } from '../../lib/printerViewConstants'
import {
  type PrinterControlsDialogTab
} from '../../lib/printerViewTypes'
import { SkipObjectsModal } from './PrinterCardDialogs'
import { PrinterControlDialogs } from './PrinterControlDialogs'
import { PrinterAttentionDialogs } from './PrinterAttentionDialogs'
import { FilamentChangeNotice } from './FilamentChangeNotice'
import { PrinterCardAmsGrid } from './PrinterCardAmsGrid'
import { PrinterCardMetrics } from './PrinterCardMetrics'
import { PrinterCardAttentionSummary, SpoolChangeAtPrinterNote } from './PrinterCardAttentionSummary'
import { usePrinterCardFooterActions } from './usePrinterCardFooterActions'
import { usePrinterRecoveryActions } from './usePrinterRecoveryActions'
import { useLayerSummaryFit } from './useLayerSummaryFit'
import { PrinterCardName } from './PrinterCardName'
import { PrinterCardHardwareChips } from './PrinterCardHardwareChips'
import { PrinterAmsDialogs } from './PrinterAmsDialogs'
import { availabilityReason } from './printerActionHelpers'
import { useTr } from '../../localization/i18n'

/**
 * PrinterCard: the per-printer status/control hub rendered on the
 * printers dashboard. Shows live status, temps, job progress, AMS/spool
 * state, and launches the printer's settings, controls, calibration,
 * recovery, and AMS dialogs.
 *
 * Wrapped in `memo` (exported below): the printers dashboard re-renders on
 * every WS status tick from any printer, but a card should only re-render when
 * its own props change. The parent passes a per-printer `status` reference
 * (stable for printers that did not tick) and stable callbacks, so memoization
 * keeps the whole grid from re-rendering on every tick. The action callbacks
 * therefore take the `printer` as an argument rather than closing over it,
 * letting the parent supply one stable `useCallback` per action.
 */

function PrinterCardComponent({
  printer,
  status,
  dispatchLink,
  activeJob,
  latestJob,
  contentSettings,
  compact,
  cardsPerRow,
  demoMode,
  canControlPrinter,
  canManagePrinter,
  canViewPrinterStorage,
  canDownloadPrinterStorage,
  canDispatchPrints,
  canViewCamera,
  onEdit,
  onPrint,
  onPrintLocal,
  onOpenDetails
}: {
  printer: Printer
  status: PrinterStatus | undefined
  dispatchLink: LinkedDispatchJob | undefined
  activeJob: PrintJob | undefined
  latestJob: PrintJob | undefined
  contentSettings: PrinterCardContentSettings
  /** Hide target temps to save space on compact cards. */
  compact?: boolean
  /** How many printer cards are shown per row. */
  cardsPerRow: number
  demoMode: boolean
  canControlPrinter: boolean
  canManagePrinter: boolean
  canViewPrinterStorage: boolean
  canDownloadPrinterStorage: boolean
  canDispatchPrints: boolean
  canViewCamera: boolean
  onEdit: (printer: Printer) => void
  onPrint: (printer: Printer) => void
  /** Open the “Print from local file” flow (uploads as hidden, then dispatches). */
  onPrintLocal: (printer: Printer) => void
  onOpenDetails?: (printer: Printer) => void
}) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [storageDialogOpen, setStorageDialogOpen] = useState(false)
  // Two specialized variants of the storage browser. Models opens at the
  // root and filters to printable slices; Timelapses opens at /timelapse
  // and limits to .mp4 files (read-only, no print action).
  const [modelsDialogOpen, setModelsDialogOpen] = useState(false)
  const [timelapsesDialogOpen, setTimelapsesDialogOpen] = useState(false)
  const [amsSettingsDialogOpen, setAmsSettingsDialogOpen] = useState(false)
  const [printerSettingsDialogOpen, setPrinterSettingsDialogOpen] = useState(false)
  const [amsDryingUnitId, setAmsDryingUnitId] = useState<number | null>(null)
  const [assistantDialogOpen, setAssistantDialogOpen] = useState(false)
  const [filamentRecoveryDialogOpen, setFilamentRecoveryDialogOpen] = useState(false)
  const [cameraDialogOpenRequestedAt, setCameraDialogOpenRequestedAt] = useState<number | null>(null)
  const activeTrackedJobName = activeJob?.jobName ?? null
  // A calibration routine has no model or printable objects, so suppress the
  // model preview (cover) and the skip-object action while one is the active job.
  const isCalibrationJob = activeJob?.jobKind === 'calibration'
  const historyJobName = latestJob?.jobName ?? null
  const latestJobProgressPercent = latestJob?.progressPercent ?? status?.progressPercent ?? (latestJob?.result === 'success' ? 100 : null)
  // Elapsed-since-finish label for the history footer, using the same compact duration
  // format as the live "X left" remaining time. Computed every render so it refreshes as
  // the card re-renders on incoming status events.
  const latestJobFinishedAgo = latestJob?.result === 'success' ? formatFinishedAgo(latestJob.finishedAt) : null
  const displayJobName = status?.jobName ?? historyJobName
  const displayGcodeFile = status?.gcodeFile ?? null
  const activeDisplayJobName = formatPrinterJobDisplayName({
    jobName: status?.jobName ?? null,
    gcodeFile: status?.gcodeFile ?? null
  })
  const activeTrackedDisplayJobName = formatPrinterJobDisplayName({
    jobName: activeTrackedJobName,
    plate: activeJob?.plate ?? null
  })
  const preferredActiveDisplayJobName = shouldPreferTrackedActiveJobName(status?.jobName ?? null, activeTrackedJobName)
    ? activeTrackedDisplayJobName || activeDisplayJobName
    : activeDisplayJobName
  const historyDisplayJobName = formatPrinterJobDisplayName({
    jobName: historyJobName,
    plate: latestJob?.plate ?? null
  })
  const displayJobLabel = preferredActiveDisplayJobName || historyDisplayJobName || displayJobName || ''
  const activeCoverPlateQuery = activeJob?.plate ? `&plate=${encodeURIComponent(String(activeJob.plate))}` : ''
  const activeCoverTaskQuery = status?.taskId ? `&task=${encodeURIComponent(status.taskId)}` : ''
  const activeCoverRequestUrl = status?.jobName && isPrinterActiveJobStage(status?.stage)
    ? buildApiUrl(`/api/printers/${printer.id}/cover?job=${encodeURIComponent(status.jobName)}&gcode=${encodeURIComponent(displayGcodeFile ?? '')}${activeCoverPlateQuery}${activeCoverTaskQuery}`)
    : null
  const historyCoverRequestUrl = latestJob && (latestJob.thumbnailPath || latestJob.fileId)
    ? buildApiUrl(`/api/jobs/${latestJob.id}/thumbnail`)
    : null
  const coverRequestUrl = isCalibrationJob ? null : (activeCoverRequestUrl ?? historyCoverRequestUrl)
  const { coverUrl, coverLoaded, coverFailed } = useBufferedCoverImage({
    coverRequestUrl,
    enabled: Boolean(contentSettings.modelThumbnail && coverRequestUrl),
    mode: 'blob'
  })
  const [coverLoadStatus, setCoverLoadStatus] = useState<'idle' | 'resolving' | 'downloading' | 'extracting'>('idle')
  const [coverProgress, setCoverProgress] = useState<number | null>(null)
  const [slotEditTarget, setSlotEditTarget] = useState<SlotEditTarget | null>(null)
  const [externalSpoolsExpanded, setExternalSpoolsExpanded] = useLocalStorageState<boolean>(
    printerExternalSpoolsExpandedKeys.at(printer.id),
    false,
    parseStoredBoolean,
    String
  )
  const [calibrationDialogOpen, setCalibrationDialogOpen] = useState(false)
  const [controlsDialogOpen, setControlsDialogOpen] = useState(false)
  const [nozzleRackDialogOpen, setNozzleRackDialogOpen] = useState(false)
  const [controlsDialogInitialTab, setControlsDialogInitialTab] = useState<PrinterControlsDialogTab>('printer')
  const [skipObjectDialogOpen, setSkipObjectDialogOpen] = useState(false)
  const queryClient = useQueryClient()
  const dispatchJob = dispatchLink?.dispatchJob
  const dispatchPrintJob = dispatchLink?.printJob
  const [pendingStartWarning, setPendingStartWarning] = useState(false)
  const sendCommand = useMutation({
    mutationFn: (command: PrinterCommand) =>
      apiFetch(`/api/printers/${printer.id}/command`, { method: 'POST', body: command }),
    onSuccess: (_data, command) => {
      const slotActionMessage = amsSlotQuickActionSuccessMessage(command)
      if (command.type === 'calibrate') {
        setCalibrationDialogOpen(false)
        toast.success(tr('printer.toast.calibration-started'))
      } else if (slotActionMessage) {
        toast.success(slotActionMessage)
      } else if (command.type === 'setPrintOption') {
        toast.success(tr('printer.toast.named-setting-updated', { setting: printerSettingsLabel(command.option) }))
      } else if (
        command.type === 'setPurifyAirAtPrintEnd'
        || command.type === 'setOpenDoorDetection'
        || command.type === 'setSmartNozzleBlobDetection'
        || command.type === 'setCameraResolution'
      ) {
        toast.success(tr('printer.toast.setting-updated'))
      } else if (command.type === 'controlNozzleRack') {
        toast.success(command.action === 'refreshAll' ? tr('printer.control.hotend-reread-requested') : tr('printer.control.nozzle-rack-move-requested'))
      } else if (command.type === 'rereadNozzleRackHotend') {
        toast.success(tr('printer.control.hotend-reread-requested'))
      } else if (command.type === 'moveNozzleRackHotend') {
        toast.success(tr('printer.control.hotend-move-requested'))
      } else if (command.type === 'retryAmsFilamentChange') {
        toast.success(tr('filament.change.retry-requested'))
      } else if (command.type === 'stopAmsFilamentChange') {
        toast.success(tr('filament.change.stop-requested'))
      } else if (command.type === 'setAmsUserSettings') {
        toast.success(tr('printer.toast.ams-settings-updated'))
      } else if (command.type === 'setAmsFilamentBackup') {
        toast.success(command.enabled ? tr('printer.toast.ams-backup-enabled') : tr('printer.toast.ams-backup-disabled'))
      } else if (command.type === 'changeAmsSpools') {
        toast.success(command.action === 'load' ? tr('printer.toast.spools-load-requested') : tr('printer.toast.spools-unload-requested'))
      } else if (command.type === 'switchAmsFirmware') {
        toast.success(tr('printer.toast.ams-type-switch-requested'))
      } else if (command.type === 'resetAmsOrder') {
        toast.success(tr('printer.toast.ams-order-reset-requested'))
      } else if (command.type === 'startAmsDrying') {
        setAmsDryingUnitId(null)
        toast.success(tr('printer.toast.ams-drying-started'))
      } else if (command.type === 'stopAmsDrying') {
        setAmsDryingUnitId(null)
        toast.success(tr('printer.toast.ams-drying-stop-requested'))
      } else if (command.type === 'skipObjects') {
        setSkipObjectDialogOpen(false)
        toast.success(tr('printer.toast.object-skips-requested', { count: command.objectIds.length }))
      } else if (isPrinterControlCommand(command)) {
        toast.success(printerControlSuccessMessage(command))
      }
    },
    onError: (error, command) => {
      if (
        command.type === 'calibrate' ||
        command.type === 'rescanAmsSlot' ||
        command.type === 'resetAmsSlot' ||
        command.type === 'loadAmsFilament' ||
        command.type === 'unloadAmsFilament' ||
        command.type === 'setPrintOption' ||
        command.type === 'setPurifyAirAtPrintEnd' ||
        command.type === 'setOpenDoorDetection' ||
        command.type === 'setSmartNozzleBlobDetection' ||
        command.type === 'setCameraResolution' ||
        command.type === 'controlNozzleRack' ||
        command.type === 'moveNozzleRackHotend' ||
        command.type === 'rereadNozzleRackHotend' ||
        command.type === 'stopAmsFilamentChange' ||
        command.type === 'retryAmsFilamentChange' ||
        command.type === 'setAmsUserSettings' ||
        command.type === 'setAmsFilamentBackup' ||
        command.type === 'addAmsBackup' ||
        command.type === 'removeAmsBackup' ||
        command.type === 'moveAmsBackup' ||
        command.type === 'resetAmsBackups' ||
        command.type === 'changeAmsSpools' ||
        command.type === 'switchAmsFirmware' ||
        command.type === 'resetAmsOrder' ||
        command.type === 'startAmsDrying' ||
        command.type === 'stopAmsDrying' ||
        command.type === 'skipObjects' ||
        isPrinterControlCommand(command)
      ) {
        toast.error((error as Error).message)
      }
    }
  })

  const displayCapabilities = getPrinterDisplayCapabilities(printer.model)
  const cameraSupported = displayCapabilities.camera
  const coverVisible = contentSettings.modelThumbnail
  const stage = status?.stage
  const isOnline = status?.online ?? false
  const isIdleLikeStage = isPrinterIdleCompatibleStage(stage)
  const isActivePrintStage = isPrinterActiveJobStage(stage)
  const showJobSummary = isOnline && isActivePrintStage && (status?.jobName || status?.progressPercent != null)
  const showDispatchSummary = dispatchJob != null && isActiveDispatchJob(dispatchJob)
  const showPendingDispatchSummary = !showJobSummary
    && !showDispatchSummary
    && isOnline
    && isIdleLikeStage
    && activeJob != null
  const printerAttentionSummary = getPrinterAttentionSummary(status, {
    includeHmsErrors: contentSettings.hmsErrors
  })
  // A cancelled print also ends on the FAILED stage, so this block covers both
  // and takes its wording and tone from which one it is.
  const terminalJobWasCancelled = wasPrintCancelled(status)
  const terminalJobSummaryVisible = isOnline
    && !showJobSummary
    && !showDispatchSummary
    && !showPendingDispatchSummary
    && stage === 'failed'
    && Boolean(status?.jobName || status?.taskId || status?.progressPercent != null)
  const showHistoryJobSummary = isOnline
    && !showJobSummary
    && !showDispatchSummary
    && !showPendingDispatchSummary
    && !terminalJobSummaryVisible
    && Boolean(latestJob)
  const deferCameraSnapshotsForCover = Boolean(
    coverVisible
    && coverRequestUrl
    && !coverLoaded
    && !coverFailed
    && status?.jobName
    && status.stage
    && status.stage !== 'paused'
    && isPrinterActiveJobStage(status.stage)
  )
  const freezeCameraThumbnail = demoMode && (stage === 'idle' || stage === 'finished')
  // Reset the cover-image fallback whenever the active job changes so a
  // newly started print gets a fresh fetch attempt.
  useEffect(() => {
    setCoverLoadStatus(coverVisible && coverRequestUrl && showJobSummary ? 'resolving' : 'idle')
    setCoverProgress(null)
  }, [coverRequestUrl, coverVisible, showJobSummary])
  const calibrationCapabilities = getPrinterCalibrationCapabilities(printer.model)
  const controlCapabilities = getPrinterControlCapabilities(printer.model)
  const chamberTemperature = status?.chamberTemp ?? null
  const chamberTarget = status?.chamberTarget ?? null
  const showChamberTemperature = chamberTemperature != null
    && displayCapabilities.chamberTemperature
  const nozzleSizeLabel = formatPrinterNozzleSizesLabel(status, printer.currentNozzleDiameters)
  const secondaryStageLabel = formatSecondaryStageLabel(status)
  // Depends on the individual FIELDS, not on `status`, which is a fresh object several times a
  // second: keying on it would rebuild the `markers` array every frame and re-render the marker
  // subtree (and its tooltips) with it. React Query's structural sharing keeps `pauseSchedule`
  // reference-stable while it is unchanged, and the other three only move once a layer or once a
  // minute, which is exactly when the labels really do change.
  const pausePreview = useMemo(
    () => buildPrintPauseMarkerView(status, activeJob),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above: fields, not the object.
    [status?.pauseSchedule, status?.currentLayer, status?.remainingMinutes, status?.totalLayers, status?.stage, activeJob?.pauseSchedule]
  )
  const printerAttentionSummaryText = printerAttentionSummary
    ? formatPrinterAttentionSummaryText(printerAttentionSummary)
    : null
  const cameraVisible = canViewCamera
    && isOnline
    && cameraSupported
    && (contentSettings.cameraThumbnail || contentSettings.fullWidthSnapshot)
  const showWideCamera = Boolean(
    canViewCamera
    && isOnline
    && cameraSupported
    && contentSettings.fullWidthSnapshot
  )
  const openFilamentRecovery = useCallback(() => setFilamentRecoveryDialogOpen(true), [])
  const openAssistant = useCallback(() => setAssistantDialogOpen(true), [])
  const {
    pauseAvailability,
    resumeAvailability,
    loadFilamentAvailability,
    ignoreHmsErrorAvailability,
    checkAssistantAvailability,
    jumpToLiveViewAvailability,
    retryAmsFilamentChangeAvailability,
    confirmAmsFilamentExtrudedAvailability,
    stopAvailability,
    showPauseAction,
    showResumeAction,
    showLoadFilamentAction,
    showIgnoreHmsContinueAction,
    showCheckAssistantAction,
    canOpenAssistantLiveView,
    showRetryAmsFilamentChangeAction,
    showConfirmAmsFilamentExtrudedAction,
    showStopAction,
    requestStopPrint,
    requestResumePrint,
    requestIgnoreHmsError,
    requestLoadFilament,
    requestCheckAssistant,
    requestRetryAmsFilamentChange,
    requestConfirmAmsFilamentExtruded
  } = usePrinterRecoveryActions({
    status,
    printerName: printer.name,
    canManagePrinter,
    canViewCamera,
    cameraSupported,
    sendCommand,
    confirm,
    onOpenFilamentRecovery: openFilamentRecovery,
    onOpenAssistant: openAssistant
  })
  const pausedOnDeviceError = stage === 'paused' && status?.deviceError != null
  const printerCanSkipObjects = isOnline && (stage === 'printing' || stage === 'paused') && !pausedOnDeviceError && !isCalibrationJob
  const activePrintObjectsQuery = useQuery({
    queryKey: ['printer-active-print-objects', printer.id, status?.jobName, status?.gcodeFile, status?.taskId],
    queryFn: ({ signal }) => apiFetch<PrinterActivePrintObjects>(`/api/printers/${printer.id}/active-print-objects`, { signal }),
    // Fetched as soon as the printer COULD skip, not just once the dialog opens, because the
    // button's own visibility now depends on how many objects the plate has. The server pre-warms
    // this list 10s after a job starts and serves it from an in-memory cache keyed by the same
    // job identity as this query, so the extra call is one cached round trip per job.
    enabled: printerCanSkipObjects,
    staleTime: 30_000,
    // Poll the server's background load ONLY while the dialog is open. The card needs the count
    // once, to decide whether to offer the action; re-asking every 2s for every printing printer
    // on the page would turn a lazy read into steady FTPS traffic across the fleet.
    refetchInterval: (query) => (skipObjectDialogOpen && query.state.data?.loading ? 2_000 : false)
  })
  const activePrintObjects = activePrintObjectsQuery.data?.objects ?? []
  const activePrintObjectsLoading = activePrintObjectsQuery.data?.loading ?? activePrintObjectsQuery.isLoading
  const activePrintObjectsUnavailableReason = activePrintObjectsQuery.data?.unavailableReason ?? null
  const activePrintObjectsUnavailableMessage = activePrintObjectsQuery.data?.unavailableMessage ?? null
  // Null while the count is not yet a fact (still loading, errored, or unreportable); see
  // shouldShowSkipObjectsAction for why that is not the same as zero.
  const skippableObjectCount = activePrintObjectsQuery.data && !activePrintObjectsLoading
    ? activePrintObjects.length
    : null
  const canSkipObjects = shouldShowSkipObjectsAction({ printerCanSkipObjects, objectCount: skippableObjectCount })
  const { cleared: plateCleared } = usePlateClearingState(printer.id)
  // Keep the Print affordance visible for online idle-like printers,
  // even when plate clearing is blocking the next job, so the footer
  // does not disappear entirely on affected printers.
  const canShowPrintAction = canDispatchPrints && isOnline && isIdleLikeStage
  const dispatchInProgress = dispatchJob != null && isActiveDispatchJob(dispatchJob)
  const printDisabledReason = plateCleared
    ? (dispatchInProgress ? tr('printer.card.dispatch-in-progress-reason') : null)
    : tr('printer.card.plate-not-cleared-reason')
  const canPrint = canShowPrintAction && plateCleared && !dispatchInProgress
  // Show Calibrate whenever the printer model supports it; keep it visible but disabled while the
  // printer is offline or busy (mid-print) rather than hiding the item, so its availability reads
  // as a temporary state. `canCalibrate` is the enable gate: online, idle, and plate confirmed clear.
  const canShowCalibrate = Object.values(calibrationCapabilities).some(Boolean)
  const canCalibrate = canShowCalibrate && isOnline && isIdleLikeStage && plateCleared
  const canOpenControls = canControlPrinter && isOnline
  const canPrintFromPrinter = canPrint
  const openControlsDialog = useCallback((tab: PrinterControlsDialogTab = 'printer') => {
    setControlsDialogInitialTab(tab)
    setControlsDialogOpen(true)
  }, [])

  useEffect(() => {
    if (!showPendingDispatchSummary || !activeJob) {
      setPendingStartWarning(false)
      return undefined
    }

    const warningAt = Date.parse(activeJob.startedAt) + DISPATCHED_START_WARNING_TIMEOUT_MS
    const remainingMs = warningAt - Date.now()
    if (remainingMs <= 0) {
      setPendingStartWarning(true)
      return undefined
    }

    setPendingStartWarning(false)
    const timer = window.setTimeout(() => {
      setPendingStartWarning(true)
    }, remainingMs)

    return () => window.clearTimeout(timer)
  }, [activeJob, showPendingDispatchSummary])

  useEffect(() => {
    if (!coverVisible || !coverRequestUrl || !showJobSummary || coverLoaded || coverFailed) {
      if (!showJobSummary || coverLoaded || coverFailed) {
        setCoverLoadStatus('idle')
        setCoverProgress(null)
      }
      return undefined
    }

    let cancelled = false
    let pollTimer: number | null = null
    const controller = new AbortController()

    const stopPolling = () => {
      if (pollTimer != null) {
        window.clearTimeout(pollTimer)
        pollTimer = null
      }
    }

    const pollProgress = async () => {
      try {
        const response = await apiFetch<{ status: 'idle' | 'resolving' | 'downloading' | 'extracting'; progressPercent: number | null }>(
          `/api/printers/${printer.id}/cover/status`,
          { signal: controller.signal }
        )
        if (cancelled) return
        setCoverLoadStatus(response.status)
        if (response.status === 'downloading' && typeof response.progressPercent === 'number') {
          setCoverProgress(Math.max(0, Math.min(100, response.progressPercent)))
        } else {
          setCoverProgress(null)
        }
      } catch {
        // Ignore polling failures; the cover fetch itself is authoritative.
      }
      if (!cancelled) {
        pollTimer = window.setTimeout(pollProgress, 250)
      }
    }

    void pollProgress()

    return () => {
      cancelled = true
      controller.abort()
      stopPolling()
    }
  }, [coverFailed, coverLoaded, coverRequestUrl, coverVisible, printer.id, showJobSummary])

  // Keyed on the PRINTER's state, not on the object count: the count arrives asynchronously, so
  // closing on `canSkipObjects` would tear the dialog down under a user who opened it while the
  // list was still loading and it then resolved to a single-object plate. The count decides
  // whether the action is OFFERED; only the printer leaving a skippable state closes what is open.
  useEffect(() => {
    if (!printerCanSkipObjects && skipObjectDialogOpen) {
      setSkipObjectDialogOpen(false)
    }
  }, [printerCanSkipObjects, skipObjectDialogOpen])

  const showDeterminateCoverProgress = !coverFailed && !coverLoaded && coverLoadStatus === 'downloading' && coverProgress != null
  const showIndeterminateCoverProgress = !coverFailed && !coverLoaded && !showDeterminateCoverProgress

  const amsUnits = useMemo(() => status?.ams ?? [], [status?.ams])
  const externalSpools = useMemo(() => status?.externalSpools ?? [], [status?.externalSpools])
  const currentDryingUnit = amsDryingUnitId != null
    ? amsUnits.find((unit) => unit.unitId === amsDryingUnitId) ?? null
    : null
  const filamentRecoverySources = useMemo(
    () => computeFilamentRecoverySources(status, amsUnits, externalSpools),
    [amsUnits, externalSpools, status]
  )
  const amsGridColumns = printerCardAmsGridColumns(cardsPerRow)
  const hasAmsUnits = amsUnits.length > 0
  const hasExternalSpools = externalSpools.length > 0
  const canOpenAmsSettings = canManagePrinter && hasAmsUnits && isOnline
  const canToggleExternalSpools = contentSettings.amsCards && hasAmsUnits && hasExternalSpools
  const showExternalSpools = !hasAmsUnits || externalSpoolsExpanded
  const editAmsSlot = canManagePrinter
    ? (unit: AmsUnit, slot: AmsSlot) => setSlotEditTarget({ kind: 'ams', unit, slot })
    : undefined
  // Slot context-menu actions send the same commands as the print dialog's slot menu
  // (`amsSlotQuickActionCommand`), with the slot edit modal's default heater target.
  const slotQuickAction = (action: AmsSlotQuickAction) => (
    canManagePrinter
      ? (unit: AmsUnit, slot: AmsSlot) => sendCommand.mutate(amsSlotQuickActionCommand(action, unit, slot, status))
      : undefined
  )
  const rescanAmsSlot = slotQuickAction('rescan')
  const resetAmsSlot = slotQuickAction('reset')
  const loadAmsSlotFilament = slotQuickAction('load')
  const unloadAmsSlotFilament = slotQuickAction('unload')
  const nozzleReadouts = printerNozzles(status)
  const showCoverTile = Boolean((showJobSummary || terminalJobSummaryVisible || showHistoryJobSummary) && coverRequestUrl && coverVisible)
  const showCameraTile = Boolean(cameraVisible && contentSettings.cameraThumbnail)
  const cameraSurfaceVisible = canViewCamera
    && isOnline
    && cameraSupported
    && (contentSettings.cameraThumbnail || contentSettings.fullWidthSnapshot || canOpenAssistantLiveView)
  const cameraLightControls = status ? [
    {
      key: 'chamber',
      label: tr('printer.media.light-chamber'),
      turnOnLabel: tr('printer.media.turn-chamber-light-on'),
      turnOffLabel: tr('printer.media.turn-chamber-light-off'),
      on: isActiveLightMode(lightModeForControl(status, 'chamber')),
      onToggle: () => {
        const lightOn = isActiveLightMode(lightModeForControl(status, 'chamber'))
        sendCommand.mutate({ type: 'light', node: 'chamber', on: !lightOn })
      }
    }
  ] : []
  const showPrintStatusBlock = Boolean(contentSettings.printStatus && (showJobSummary || showDispatchSummary || showPendingDispatchSummary || terminalJobSummaryVisible || showHistoryJobSummary || cameraVisible))
  const showMediaStrip = showCoverTile || showWideCamera || showCameraTile || showPrintStatusBlock || cameraDialogOpenRequestedAt != null
  const printerIpAddress = status?.ipAddress ?? printer.host
  const wifiSignalLabel = formatWifiSignal(status?.wifiSignalDbm)
  const clearActivePrinterError = canControlPrinter
    ? () => sendCommand.mutate({ type: 'clearHmsErrors' })
    : undefined
  const {
    layerSummaryRowRef,
    layerSummaryTextRef,
    setRemainingSummaryWidth,
    setEtaSummaryWidth,
    showCenteredLayerSummary
  } = useLayerSummaryFit(cardsPerRow, status)
  const showHistoryResultChip = latestJob != null
    && latestJob.result !== 'success'
    && latestJob.result !== 'unknown'
  const showDoorStateChip = Boolean(
    displayCapabilities.doorState
    && contentSettings.doorState
    && status?.doorOpen != null
  )
  const showDuctStateChip = Boolean(
    displayCapabilities.airductMode
    && contentSettings.ductState
    && status?.ductMode
  )
  const pluginStateQuery = usePluginCatalogQuery({ suppressGlobalErrorToast: true })
  const apiPluginsByName = useMemo(
    () => new Map((pluginStateQuery.data?.plugins ?? []).map((plugin) => [plugin.name, plugin] as const)),
    [pluginStateQuery.data?.plugins]
  )
  const footerPluginSlots = useMemo(
    () => webPluginRegistry
      .slots('printer.card.actions')
      .filter((slot) => slot.runtimeSurfaces.includes('workspace'))
      .filter((slot) => isPluginActiveByName(slot.pluginName, apiPluginsByName, pluginStateQuery.data?.plugins != null)),
    [apiPluginsByName, pluginStateQuery.data?.plugins]
  )
  const runCommand = useCallback((command: PrinterCommand) => sendCommand.mutate(command), [sendCommand])
  const openSkipObjectsDialog = useCallback(() => setSkipObjectDialogOpen(true), [])
  const footerActions = usePrinterCardFooterActions({
    footerPluginSlots,
    printerId: printer.id,
    printerName: printer.name,
    canControlPrinter,
    canSkipObjects,
    submitting: sendCommand.isPending,
    onCommand: runCommand,
    onSkipObjects: openSkipObjectsDialog,
    showPauseAction,
    showResumeAction,
    showLoadFilamentAction,
    showRetryAmsFilamentChangeAction,
    showIgnoreHmsContinueAction,
    showCheckAssistantAction,
    showConfirmAmsFilamentExtrudedAction,
    showStopAction,
    pauseAvailability,
    resumeAvailability,
    loadFilamentAvailability,
    retryAmsFilamentChangeAvailability,
    ignoreHmsErrorAvailability,
    checkAssistantAvailability,
    confirmAmsFilamentExtrudedAvailability,
    stopAvailability,
    onResume: requestResumePrint,
    onLoadFilament: requestLoadFilament,
    onRetryAmsFilamentChange: requestRetryAmsFilamentChange,
    onIgnoreHmsError: requestIgnoreHmsError,
    onCheckAssistant: requestCheckAssistant,
    onConfirmAmsFilamentExtruded: requestConfirmAmsFilamentExtruded,
    onStop: requestStopPrint
  })

  const {
    footerActionRowRef,
    footerActionMeasureRootRef,
    footerOverflowMenuMeasureRef,
    footerActionMeasureRefs,
    visibleFooterActions,
    overflowFooterActions,
    measurableFooterActions
  } = useFooterActionOverflow(footerActions, contentSettings.footerControls)
  const hasFooterControls = canShowPrintAction || measurableFooterActions.length > 0

  return (
    <Card
      ref={cardRef}
      variant="outlined"
      sx={{
        height: '100%',
        minWidth: 0,
        containerType: 'inline-size',
        containerName: 'printer-card',
        borderRadius: { xs: 'sm', sm: 'md' },
        '--Card-padding': { xs: '0.625rem', sm: '0.85rem' },
        pb: contentSettings.footerControls && hasFooterControls ? 0 : undefined
      }}
    >
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: { xs: 0.75, sm: 1 } }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
          <PrinterCardName printer={printer} cardRef={cardRef} onOpenDetails={onOpenDetails} />
          {/*
            One-line clamp: when the row runs short, chips wrap onto a second line that the
            maxHeight hides, so whole chips drop out (last in DOM first) rather than squeezing
            the printer name below its reserved floor (see PrinterCardName). Keep the chips
            ordered most- to least-important: the static hardware chips go last so nozzle
            size, then model, are the first to give way.
          */}
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              alignContent: 'flex-start',
              justifyContent: 'flex-end',
              flexWrap: 'wrap',
              gap: 1,
              minWidth: 0,
              // Exactly one sm-chip line, every chip in this row is size="sm" (revisit if a
              // taller header chip appears). The 8px row gap puts a wrapped second line fully
              // below the clamp, so hidden chips never peek through, and matching the chip
              // height keeps the visible line vertically centered while chips are dropped.
              maxHeight: '1.25rem',
              overflow: 'hidden'
            }}
          >
            <PrinterCardStatusChips
              status={status}
              isIdleLikeStage={isIdleLikeStage}
              showPendingDispatchSummary={showPendingDispatchSummary}
              hasActiveJob={Boolean(activeJob)}
              pendingStartWarning={pendingStartWarning}
              isOnline={isOnline}
              showHmsErrors={contentSettings.hmsErrors}
              printerModel={printer.model}
              printerSerial={printer.serial}
            />
            <PluginSlot name="printer.card.headerChips" context={{ printerId: printer.id, printerName: printer.name }} />
            <PrinterCardHardwareChips
              printerModel={printer.model}
              printerIpAddress={printerIpAddress}
              wifiSignalLabel={wifiSignalLabel}
              nozzleSizeLabel={nozzleSizeLabel}
            />
          </Box>
          <PrinterCardActionsMenu
            printer={printer}
            isOnline={isOnline}
            canManagePrinter={canManagePrinter}
            canControlPrinter={canControlPrinter}
            canOpenAmsSettings={canOpenAmsSettings}
            canShowCalibrate={canShowCalibrate}
            canCalibrate={canCalibrate}
            canViewPrinterStorage={canViewPrinterStorage}
            canToggleExternalSpools={canToggleExternalSpools}
            showExternalSpools={showExternalSpools}
            onEdit={onEdit}
            onRefresh={() => sendCommand.mutate({ type: 'refresh' })}
            onOpenPrinterSettings={() => setPrinterSettingsDialogOpen(true)}
            onOpenControls={() => openControlsDialog()}
            onOpenAmsSettings={() => setAmsSettingsDialogOpen(true)}
            onOpenCalibration={() => setCalibrationDialogOpen(true)}
            onBrowseFiles={() => setStorageDialogOpen(true)}
            onBrowseModels={() => setModelsDialogOpen(true)}
            onBrowseTimelapses={() => setTimelapsesDialogOpen(true)}
            onToggleExternalSpools={() => setExternalSpoolsExpanded(!externalSpoolsExpanded)}
          />
          <PluginSlot name="printer.card.dialogs" context={{ printerId: printer.id, printerName: printer.name }} />
        </Stack>

        <Divider sx={{ mb: 0.75 }} inset="context" />
        <EntityTagChips kind="printer" id={printer.id} />

        {!isOnline && (
          <Box
            sx={{
              flexGrow: 1,
              minHeight: { xs: 92, sm: 108 },
              borderRadius: 'sm',
              border: '1px dashed var(--joy-palette-neutral-outlinedBorder)',
              backgroundColor: 'var(--joy-palette-background-level1)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              px: { xs: 1.25, sm: 1.5 },
              py: { xs: 1.25, sm: 1.5 }
            }}
          >
            <Stack direction="row" spacing={1.25} alignItems="center" sx={{ minWidth: 0 }}>
              <Printer3dRoundedIcon color="disabled" fontSize="small" />
              <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                <Typography level="title-sm">{tr('printer.card.offline-title')}</Typography>
                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('printer.card.offline-description')}
                </Typography>
              </Stack>
            </Stack>
          </Box>
        )}

        {isOnline && showMediaStrip && (
          <PrinterJobMediaStrip
            cover={showCoverTile ? {
              title: displayJobLabel,
              src: coverUrl,
              loaded: coverLoaded,
              failed: coverFailed,
              progress: showDeterminateCoverProgress ? coverProgress : null,
              loading: showIndeterminateCoverProgress || showDeterminateCoverProgress
            } : null}
            camera={cameraSurfaceVisible ? {
              printerId: printer.id,
              printerName: printer.name,
              showTile: showCameraTile,
              showWide: showWideCamera,
              openRequestedAt: cameraDialogOpenRequestedAt,
              onDialogClose: () => setCameraDialogOpenRequestedAt(null),
              paused: deferCameraSnapshotsForCover,
              freezeThumbnail: freezeCameraThumbnail,
              lightControls: cameraLightControls
            } : null}
            mobileTileSize={68}
            layout={contentSettings.fullWidthSnapshot ? 'snapshot-above' : 'inline'}
            showCenter={showPrintStatusBlock}
            centerJustify={showJobSummary || showDispatchSummary || showPendingDispatchSummary || terminalJobSummaryVisible || showHistoryJobSummary ? 'space-between' : 'center'}
          >
            {showPrintStatusBlock ? <>
              {showDispatchSummary && dispatchJob && (
                <>
                  <PrinterJobProgressBlock
                    header={<Typography level="body-sm" noWrap sx={{ minWidth: 0 }}>{dispatchPrintJob?.jobName ?? dispatchJob.jobName}</Typography>}
                    headerAside={(
                      <Chip
                        size="sm"
                        variant="soft"
                        color={dispatchStatusColor(dispatchJob.status)}
                        sx={{ flexShrink: 0 }}
                      >
                        {dispatchStatusLabel(dispatchJob.status)}
                      </Chip>
                    )}
                    // Indeterminate once the upload is done: `starting` waits on the printer,
                    // and a full bar there would read as finished.
                    value={dispatchJob.status === 'uploading' ? dispatchJob.uploadPercent ?? null : null}
                    color={dispatchProgressColor(dispatchJob.status)}
                    fillColor={dispatchProgressFill(dispatchJob.status)}
                    trackColor={dispatchProgressTrack(dispatchJob.status)}
                    footer={<Typography level="body-xs" textColor="text.tertiary" noWrap>{formatDispatchProgress(dispatchJob)}</Typography>}
                  />
                </>
              )}
              {showPendingDispatchSummary && activeJob && (
                <>
                  <PrinterJobProgressBlock
                    header={<Typography level="body-sm" noWrap sx={{ minWidth: 0 }}>{activeTrackedDisplayJobName || activeJob.jobName}</Typography>}
                    value={null}
                    color={pendingStartWarning ? 'warning' : 'success'}
                    footer={(
                      <Typography level="body-xs" textColor="text.tertiary" sx={{ textWrap: 'pretty' }}>
                        {pendingStartWarning
                          ? tr('printer.card.dispatched-no-activity')
                          : tr('printer.card.dispatched-waiting')}
                      </Typography>
                    )}
                  />
                </>
              )}
              {showJobSummary && status?.progressPercent != null && (
                <PrinterJobProgressBlock
                  header={status?.jobName ? (
                    <OverflowTooltipText
                      level="body-xs"
                      noWrap
                      sx={{ minWidth: 0, flex: 1, flexShrink: 1 }}
                      text={activeDisplayJobName || status.jobName}
                      observeRef={cardRef}
                    />
                  ) : (
                    <Box sx={{ minWidth: 0, flex: 1 }} />
                  )}
                  headerAside={status?.progressPercent != null ? (
                    <Typography level="body-xs">{Math.round(status.progressPercent)}%</Typography>
                  ) : undefined}
                  value={status.progressPercent}
                  markers={pausePreview.markers}
                  color={progressBarColor(status)}
                  fillColor={progressBarFill(status)}
                  trackColor={progressBarTrack(status)}
                  afterProgress={secondaryStageLabel || pausePreview.readout ? (
                    <>
                      {secondaryStageLabel ? (
                        <OverflowTooltipText
                          level="body-xs"
                          textColor={secondaryStageTextColor(status)}
                          noWrap
                          sx={{ minWidth: 0 }}
                          text={secondaryStageLabel}
                          observeRef={cardRef}
                        />
                      ) : null}
                      {pausePreview.readout ? (
                        <OverflowTooltipText
                          level="body-xs"
                          textColor="text.tertiary"
                          noWrap
                          sx={{ minWidth: 0 }}
                          text={pausePreview.readout}
                          observeRef={cardRef}
                        />
                      ) : null}
                    </>
                  ) : undefined}
                  footer={!secondaryStageLabel ? (
                    <Stack
                      ref={layerSummaryRowRef}
                      direction="row"
                      justifyContent="space-between"
                      alignItems="center"
                      spacing={1}
                      sx={showCenteredLayerSummary
                        ? {
                            minWidth: 0,
                            display: 'grid',
                            // Size the side cells to their content so the finish-time ETA keeps
                            // its full width (incl. the AM/PM suffix) instead of sharing an equal
                            // 1fr split with the shorter "X left" label and getting clipped.
                            // hideLayerSummaryForWidth already guarantees the measured widths fit.
                            gridTemplateColumns: 'minmax(max-content, 1fr) auto minmax(max-content, 1fr)',
                            alignItems: 'center'
                          }
                        : { minWidth: 0 }}
                    >
                      {status.remainingMinutes != null ? (
                        <OverflowTooltipText
                          level="body-xs"
                          textColor="text.tertiary"
                          noWrap
                          sx={showCenteredLayerSummary
                            ? { minWidth: 0, textAlign: 'left' }
                            : { minWidth: 0, flex: 1, flexShrink: 0 }}
                          text={tr('printer.card.time-left', { time: formatRemaining(status.remainingMinutes) })}
                          observeRef={cardRef}
                          onMetricsChange={({ naturalWidth }) => setRemainingSummaryWidth(Math.round(naturalWidth))}
                        />
                      ) : (
                        <Box sx={showCenteredLayerSummary ? { minWidth: 0 } : { minWidth: 0, flex: 1 }} />
                      )}
                      {showCenteredLayerSummary && (
                        <Typography
                          ref={layerSummaryTextRef}
                          level="body-xs"
                          textColor="text.tertiary"
                          noWrap
                          sx={{ flexShrink: 0, px: 0.5, textAlign: 'center' }}
                        >
                          {formatLayerSummary(status)}
                        </Typography>
                      )}
                      {status.remainingMinutes != null && !secondaryStageLabel && (
                        <OverflowTooltipText
                          level="body-xs"
                          textColor="text.tertiary"
                          noWrap
                          sx={showCenteredLayerSummary
                            ? { minWidth: 0, textAlign: 'right' }
                            : { minWidth: 0, flex: 1, flexShrink: 0, textAlign: 'right' }}
                          text={formatEstimatedCompletionTime(status.remainingMinutes)}
                          observeRef={cardRef}
                          onMetricsChange={({ naturalWidth }) => setEtaSummaryWidth(Math.round(naturalWidth))}
                        />
                      )}
                    </Stack>
                  ) : undefined}
                />
              )}
              {terminalJobSummaryVisible && (
                <PrinterJobProgressBlock
                  header={(
                    <OverflowTooltipText
                      level="body-xs"
                      noWrap
                      sx={{ minWidth: 0, flex: 1, flexShrink: 1 }}
                      text={activeDisplayJobName || historyDisplayJobName || status?.jobName || latestJob?.jobName || tr('printer.card.last-job')}
                      observeRef={cardRef}
                    />
                  )}
                  value={100}
                  color={terminalJobWasCancelled ? 'warning' : 'danger'}
                  afterProgress={(
                    <OverflowTooltipText
                      level="body-xs"
                      noWrap
                      sx={{
                        minWidth: 0,
                        flex: 1,
                        color: terminalJobWasCancelled || printerAttentionSummary?.kind === 'hmsError'
                          ? 'var(--joy-palette-warning-300)'
                          : 'var(--joy-palette-danger-300)'
                      }}
                      text={terminalJobWasCancelled
                        ? tr('printer.card.print-cancelled')
                        : printerAttentionSummaryText ?? tr('printer.card.print-failed')}
                      observeRef={cardRef}
                    />
                  )}
                />
              )}
              {showHistoryJobSummary && latestJob && (
                <PrinterJobProgressBlock
                  header={(
                    <OverflowTooltipText
                      level="body-xs"
                      noWrap
                      sx={{ minWidth: 0, flex: 1, flexShrink: 1 }}
                      text={historyDisplayJobName || latestJob.jobName}
                      observeRef={cardRef}
                    />
                  )}
                  showProgress={latestJobProgressPercent != null}
                  value={latestJobProgressPercent ?? null}
                  color={printerHistoryResultColor(latestJob.result)}
                  footer={(
                    <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
                      <Typography level="body-xs" textColor="text.tertiary" noWrap>
                        {latestJob.result === 'success'
                          ? latestJobFinishedAgo
                            ? tr('printer.card.print-finished-ago', { ago: latestJobFinishedAgo })
                            : tr('printer.card.print-finished')
                          : latestJobProgressPercent != null
                            ? `${Math.round(latestJobProgressPercent)}%`
                            : tr('printer.card.last-job')}
                      </Typography>
                      {showHistoryResultChip && (
                        <Chip
                          size="sm"
                          variant="soft"
                          color={printerHistoryResultColor(latestJob.result)}
                          sx={{ flexShrink: 0 }}
                        >
                          {latestJob.result}
                        </Chip>
                      )}
                    </Stack>
                  )}
                />
              )}
              {!showJobSummary && !showDispatchSummary && !showPendingDispatchSummary && !showHistoryJobSummary && !terminalJobSummaryVisible && cameraVisible && (
                <Typography level="body-xs" textColor="text.tertiary">{tr('printer.card.no-active-job')}</Typography>
              )}
            </> : null}
          </PrinterJobMediaStrip>
        )}

        {isOnline && printerAttentionSummary && printerAttentionSummaryText && !terminalJobSummaryVisible && (
          <PrinterCardAttentionSummary
            text={printerAttentionSummaryText}
            summary={printerAttentionSummary}
            observeRef={cardRef}
            clearing={sendCommand.isPending}
            onClear={clearActivePrinterError}
          />
        )}
        {needsSpoolChangeAtPrinter(status) && <SpoolChangeAtPrinterNote />}

        {isOnline && status && (
          contentSettings.nozzleTemperatures
          || contentSettings.bedTemperature
          || contentSettings.chamberTemperature
          || contentSettings.printSpeed
          || showDoorStateChip
          || showDuctStateChip
        ) && (
          <PrinterCardMetrics
            status={status}
            contentSettings={contentSettings}
            compact={compact}
            nozzleReadouts={nozzleReadouts}
            canOpenControls={canOpenControls}
            onOpenTemperatureControls={() => openControlsDialog('temperature')}
            onOpenSpeedControls={() => openControlsDialog('speed')}
            onOpenNozzleRack={() => setNozzleRackDialogOpen(true)}
            onOpenTrackSwitchControls={() => openControlsDialog('trackSwitch')}
            showChamberTemperature={showChamberTemperature}
            chamberTemperature={chamberTemperature}
            chamberTarget={chamberTarget}
            showDoorStateChip={showDoorStateChip}
            showDuctStateChip={showDuctStateChip}
          />
        )}

        {isOnline && (
          <FilamentChangeNotice
            status={status}
            submitting={sendCommand.isPending}
            onRetry={canControlPrinter ? () => sendCommand.mutate({ type: 'retryAmsFilamentChange' }) : undefined}
          />
        )}
        {contentSettings.amsCards && isOnline && (amsUnits.length > 0 || externalSpools.length > 0) && (
          <PrinterCardAmsGrid
            amsUnits={amsUnits}
            amsGridColumns={amsGridColumns}
            externalSpools={externalSpools}
            showExternalSpools={showExternalSpools}
            cardsPerRow={cardsPerRow}
            submitting={sendCommand.isPending}
            printerId={printer.id}
            printerModel={printer.model}
            onRefresh={canControlPrinter ? () => sendCommand.mutate({ type: 'refresh' }) : undefined}
            onOpenDrying={canManagePrinter ? (unitId) => setAmsDryingUnitId(unitId) : undefined}
            onEditSlot={editAmsSlot}
            onLoadSlot={loadAmsSlotFilament}
            loadSlotDisabledReason={loadAmsSlotFilament ? (unit, slot) => availabilityReason(getAmsLoadFilamentAvailability(status, unit.unitId, slot.slot)) : undefined}
            onUnloadSlot={unloadAmsSlotFilament}
            unloadSlotDisabledReason={unloadAmsSlotFilament ? (unit, slot) => availabilityReason(getAmsUnloadFilamentAvailability(status, unit.unitId, slot.slot)) : undefined}
            onRescanSlot={rescanAmsSlot}
            rescanSlotDisabledReason={rescanAmsSlot ? (unit, slot) => availabilityReason(getAmsRescanAvailability(status, unit.unitId, slot.slot)) : undefined}
            onResetSlot={resetAmsSlot}
            onEditExternalSpool={canManagePrinter ? (spool) => setSlotEditTarget({ kind: 'external', spool }) : undefined}
          />
        )}

        {/* HMS errors are surfaced via the chip in the card header. */}
      </CardContent>
      {contentSettings.footerControls && hasFooterControls && (
        <PrinterCardFooterActions
          printer={printer}
          footerActions={footerActions}
          visibleFooterActions={visibleFooterActions}
          overflowFooterActions={overflowFooterActions}
          footerActionRowRef={footerActionRowRef}
          footerActionMeasureRootRef={footerActionMeasureRootRef}
          footerOverflowMenuMeasureRef={footerOverflowMenuMeasureRef}
          footerActionMeasureRefs={footerActionMeasureRefs}
          canShowPrintAction={canShowPrintAction}
          canPrintFromPrinter={canPrintFromPrinter}
          printDisabledReason={printDisabledReason}
          onPrint={onPrint}
          onPrintLocal={onPrintLocal}
        />
      )}
      <PrinterStorageDialogs
        printer={printer}
        canDispatchPrints={canDispatchPrints}
        canManagePrinter={canManagePrinter}
        canDownloadPrinterStorage={canDownloadPrinterStorage}
        demoMode={demoMode}
        storageOpen={storageDialogOpen}
        modelsOpen={modelsDialogOpen}
        timelapsesOpen={timelapsesDialogOpen}
        onCloseStorage={() => setStorageDialogOpen(false)}
        onCloseModels={() => setModelsDialogOpen(false)}
        onCloseTimelapses={() => setTimelapsesDialogOpen(false)}
      />
      <PrinterAmsDialogs
        printer={printer}
        status={status}
        canManagePrinter={canManagePrinter}
        submitting={sendCommand.isPending}
        onCommand={(command) => sendCommand.mutate(command)}
        amsSettingsOpen={amsSettingsDialogOpen}
        onCloseAmsSettings={() => setAmsSettingsDialogOpen(false)}
        dryingUnit={currentDryingUnit}
        onCloseDrying={() => setAmsDryingUnitId(null)}
        slotEditTarget={slotEditTarget}
        onCloseSlotEditor={() => setSlotEditTarget(null)}
      />
      <PrinterAttentionDialogs
        printer={printer}
        status={status}
        submitting={sendCommand.isPending}
        onCommand={(command) => sendCommand.mutate(command)}
        filamentRecoveryOpen={filamentRecoveryDialogOpen}
        filamentRecoverySources={filamentRecoverySources}
        onCloseFilamentRecovery={() => setFilamentRecoveryDialogOpen(false)}
        onOpenFilamentRecovery={() => setFilamentRecoveryDialogOpen(true)}
        assistantOpen={assistantDialogOpen}
        assistantCanOpenLiveView={canOpenAssistantLiveView && jumpToLiveViewAvailability.allowed}
        assistantCanLoadFilament={showLoadFilamentAction && filamentRecoverySources.length > 0}
        assistantCanResume={canControlPrinter && showResumeAction && resumeAvailability.allowed && !sendCommand.isPending}
        onCloseAssistant={() => setAssistantDialogOpen(false)}
        onRequestLiveView={() => setCameraDialogOpenRequestedAt(Date.now())}
        onResume={requestResumePrint}
      />
      <PrinterControlDialogs
        printer={printer}
        status={status}
        canControlPrinter={canControlPrinter}
        canManagePrinter={canManagePrinter}
        submitting={sendCommand.isPending}
        onCommand={(command) => sendCommand.mutate(command)}
        calibrationOpen={calibrationDialogOpen}
        calibrationCapabilities={calibrationCapabilities}
        onCloseCalibration={() => setCalibrationDialogOpen(false)}
        controlsOpen={controlsDialogOpen}
        controlCapabilities={controlCapabilities}
        controlsInitialTab={controlsDialogInitialTab}
        onCloseControls={() => setControlsDialogOpen(false)}
        nozzleRackOpen={nozzleRackDialogOpen}
        onCloseNozzleRack={() => setNozzleRackDialogOpen(false)}
        printerSettingsOpen={printerSettingsDialogOpen}
        onClosePrinterSettings={() => setPrinterSettingsDialogOpen(false)}
      />
      {canControlPrinter && skipObjectDialogOpen && canSkipObjects && (
        <SkipObjectsModal
          printerName={printer.name}
          objects={activePrintObjects}
          loading={activePrintObjectsLoading}
          unavailable={activePrintObjectsQuery.isError || (!activePrintObjectsLoading && activePrintObjects.length === 0)}
          unavailableReason={activePrintObjectsUnavailableReason}
          unavailableMessage={activePrintObjectsUnavailableMessage}
          submitting={sendCommand.isPending}
          onClose={() => {
            void queryClient.cancelQueries({ queryKey: ['printer-active-print-objects', printer.id] })
            setSkipObjectDialogOpen(false)
          }}
          onSkip={(objectIds) => sendCommand.mutate({ type: 'skipObjects', objectIds })}
        />
      )}
    </Card>
  )
}

export const PrinterCard = memo(PrinterCardComponent)

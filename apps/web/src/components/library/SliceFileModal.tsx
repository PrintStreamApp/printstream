/**
 * Slice/prepare dialog extracted from `pages/LibraryView.tsx`.
 *
 * Owns `SliceFileModal`: the slim slicing/print-prep dialog (and, for the
 * library flow on 3MF projects, the direct hand-off to the model studio's full
 * 3D editor via the `slicing.editor` plugin slot). It composes the slice form,
 * engine target, plate scope, per-object overrides, output naming, save
 * destination, the loaded-printer and filament-library material picker, and feeds it to the shared
 * `SliceSettingsPanel` through a `SliceSettingsController`. The submit payload
 * shape is the shared `SliceFileSubmitInput`.
 *
 * What it does NOT own, and must not take back: the printer/machine/nozzle/plate
 * target (`useMachineTarget`, a derivation over the user's picks), the material
 * slots (`useMaterialSlots`), and the process preset (`useProcessProfileSelection`).
 * Those are the cores the public editor host shares, and a write to any of their
 * values from here would re-create the multi-writer problem they exist to remove:
 * every one of those facts had several writers and no owner, which is what made
 * "who set this value?" unanswerable.
 */
import { useMeasuredMixes } from '../../lib/measuredMixes'
import { randomUUID, type MeasuredMixTable } from '@printstream/shared'
import { toolheadsForSave } from '../../lib/nozzleFlowOptions'
import { resolveMixedNozzleTarget } from '../../lib/mixedNozzleSizes'
import { useProcessMaterialTransactions } from './useProcessMaterialTransactions'
import { memoizeProcessPresetResolver, projectProcessResolver } from '../../lib/projectProcessResolver'
import type { ProcessConfigResolver } from '../ProcessSettingsDialog'
import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LazyDialogBoundary } from '../LazyDialogBoundary'
import { slicingTargetWithSavedMaterials } from '../../lib/slicingTargetMaterials'
import {
  Button,
  DialogActions,
  ModalClose,
  Stack,
  Typography
} from '@mui/joy'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import ContentCutRoundedIcon from '@mui/icons-material/ContentCutRounded'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import { useQuery } from '@tanstack/react-query'
import type {
  LibraryFile,
  LibraryFolder,
  FilamentSpoolList,
  Printer,
  SceneEdit,
  SceneEditPlateFilamentChanges,
  SceneEditPlatePauses,
  SlicingCapabilities,
  SlicingManualProfileTarget,
  SlicingTarget
} from '@printstream/shared'
import { bakedObjectProcessOverrides, changedObjectProcessOverrides } from './objectProcessOverrideSubmission'
import { PER_OBJECT_PROCESS_KEYS,
  canonicalBambuModelKey,
  printerModelHasDirectRack,
  printerNozzleInventory,
  reportedNozzleFlow,
  isFilamentTrackSwitchReady,
  isProjectNewerThanSlicer,
  isProjectSlicingPresetId,
  slicingTargetSchema,
  slicingPresetProvenance
} from '@printstream/shared'
import { useNavigate, useParams } from 'react-router-dom'
import { apiFetch } from '../../lib/apiClient'
import { useLibraryPlatesQuery, useOpenedLibraryFileQuery, useOpenFileReplacements } from '../../lib/libraryFileReads'
import { deriveProjectCarryOverrides } from '../../lib/processCarryOverrides'
import { withLoadedProcessFilamentReferences, permuteFilamentIndexOverrides, permutePerObjectFilamentIndexOverrides, remapFilamentIndexOverrides, remapPerObjectFilamentIndexOverrides } from '../../lib/filamentIndexOverrides'
import { resolveSliceDisabledReason } from '../../lib/slicingPresetSelection'
import { fileFilamentOpacities, fileFilamentTypes, findSliceBlockingMix, mixesUsedByFile, NO_MIX_IN_USE, type MixedComponentOptionInputs } from './mixedMaterialOptions'
import {
  buildLoadedPrinterMaterialOptions,
  buildInventoryMaterialOptions,
  buildProjectSlicingPresets,
  buildRedundantProjectPresetCandidates,
  buildProcessFilamentChoices,
  buildSliceDialogProjectFilaments,
  buildSliceDialogToolheads,
  buildSliceMaterialOptions,
  isFilamentProfileCompatible,
  isProjectSlicingPreset,
  isVisibleFilamentProfile,
  isVisibleProcessProfile,
  mergeProjectSlicingPresets,
  normalizeSliceFilamentColor,
  type LoadedMaterialSource
} from '../../lib/slicingPresetMatching'
import { useSlotFilamentIdentityLookup } from '../../lib/slotFilamentIdentity'
import { slicingPresetsQueryOptions } from '../../lib/slicingPresetsQuery'
import { useMobileViewport } from '../useMobileViewport'
import { LibraryDestinationDialog } from '../LibraryDestinationDialog'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { FileReplacedAlert } from './FileReplacedAlert'
import { RepairProjectSettingsAlert } from './RepairProjectSettingsAlert'
import { ProjectVersionWarningAlert } from './ProjectVersionWarningAlert'
import { PluginSlot } from '../../plugin/PluginSlot'
import { formatLibraryFileName } from '../../lib/libraryDisplay'
import { useDeepStableValue } from '../../hooks/useDeepStableValue'
import { usePrinterStatuses } from '../../hooks/usePrinterStatuses'
import {
  buildLibraryResourceBasePath,
  buildPrinterTrayMap,
  buildSlicedOutputFileName,
  EMPTY_SLICER_TARGETS,
  EMPTY_SLICING_PRESETS,
  type SliceFileSubmitAction,
  type SliceFileSubmitInput
} from '../../lib/libraryViewHelpers'
import { resolveSlicerTargetId } from '../../lib/machineTargetResolution'
import type { SliceSubmitOptions } from '../../lib/sliceJobSubmission'
import { useUnchangedProjectFilamentPresetIds } from './useBakedPresetChanges'
import { useProjectMachineOverrides } from './useProjectMachineOverrides'
import { useMachineSettingOverrides } from './useMachineSettingOverrides'
import { useMachineTarget } from './useMachineTarget'
import { useMaterialSlots } from './useMaterialSlots'
import { useHeldSnapshot } from './useHeldSnapshot'
import { useSlicingPresetsSnapshot } from './useSlicingPresetsSnapshot'
import { useProcessProfileSelection } from './useProcessProfileSelection'
import { SliceSettingsPanel, type SliceSettingsController, type SliceConfigSnapshot } from './SliceSettingsPanel'
import { sceneEditForPreparedSlice } from './preparedSlicePayload'
import { SlicingPresetsDialog } from './SlicingPresetsDialog'
import { useWorkspacePresetResolvers } from './useWorkspacePresetResolvers'
import { useMaterialNozzles } from './useMaterialNozzles'
import type { FilamentOption } from './PlateGcodeSections'
import { useTr } from '../../localization/i18n'
import {
  applyPluginFilamentSettings,
  updatePluginFilamentSettings,
  type PluginFilamentSettings
} from './pluginFilamentSettings'

const ProcessSettingsDialog = lazy(() => import('../ProcessSettingsDialog'))
const FilamentSettingsDialog = lazy(() => import('./FilamentSettingsDialog'))

/** Stable empty-overrides reference so the per-object dialog's resolve effect doesn't re-fire. */
const EMPTY_OBJECT_OVERRIDES: Record<string, string | string[]> = {}

/** What {@link SliceFileModal} and the form it restarts both take. */
interface SliceFileModalProps {
  file: LibraryFile
  /** Slice an archived version of `file` instead of its current content. */
  versionId?: string | null
  /** The editor target is a brand-new project (hidden scaffold) → save prompts for name/location. */
  isNewProject?: boolean
  /** Library model to import once the new project's editor is ready. */
  initialImportFileId?: string
  folders?: LibraryFolder[]
  currentFolderId?: string | null
  bridgeId?: string | null
  bridgeName?: string | null
  showRoot?: boolean
  printers: Printer[]
  capabilities: SlicingCapabilities | null
  capabilitiesLoading: boolean
  capabilitiesError: string | null
  submitting: boolean
  submitAction: SliceFileSubmitAction | null
  submitError: string | null
  flow?: 'library' | 'print'
  preferredPrinterId?: string
  /** Preselect this plate (e.g. an order item's plate) instead of plate 1. */
  defaultPlateNumber?: number
  /**
   * Seed the engine-target INTENT (e.g. re-slicing a project with the engine its earlier
   * slice used). Only an initial value: it goes through the same resolution ladder as a
   * user pick, so an engine that is no longer installed falls back rather than sticking.
   */
  initialSlicerTargetId?: string
  /** Override the print-flow title/description/continue-button copy (e.g. for "add to queue"). */
  flowCopy?: { title?: string; description?: string | null; continueLabel?: string }
  /**
   * When provided, the dialog shows a "Back" action that returns to the step it was
   * opened from (e.g. the library file picker in the printers flow), which stays
   * mounted underneath. Without it, only Cancel/Close is offered.
   */
  onBack?: () => void
  onClose: () => void
  /** After a "Save as" in the editor: re-open the editor on the newly-created file (`file.id` changes). */
  onSavedAs?: (file: { id: string; name: string }) => void
  /** The full editor changed an input that invalidates an owner-retained slice result. */
  onSliceInputChanged?: () => void
  onSubmit: (
    input: SliceFileSubmitInput,
    action: SliceFileSubmitAction,
    options?: SliceSubmitOptions
  ) => void | Promise<void>
}

/**
 * The slice/prepare dialog, started over when its file is replaced underneath it.
 *
 * Everything chosen in the form is seeded once from the file it opened, so a new version cannot be
 * swapped in below those choices: the process field went blank, and the rest silently described the
 * version that was gone. A replacement therefore remounts the form, which says why.
 */
export function SliceFileModal(props: SliceFileModalProps) {
  const { file, versionId = null, flow = 'library' } = props
  // The full editor holds the project it opened, and an archived version never changes.
  const canBeReplaced = versionId === null && !opensFullEditor(flow, file)
  const replacements = useOpenFileReplacements({ fileId: file.id }, { enabled: canBeReplaced })
  return <SliceFileForm key={replacements} {...props} restarted={replacements > 0} />
}

/** Whether slicing this file opens the full 3D editor instead of the slim dialog. */
function opensFullEditor(flow: 'library' | 'print', file: LibraryFile): boolean {
  return flow === 'library' && file.kind === '3mf'
}

/**
 * One run of the dialog, on one version of the file.
 *
 * @param props.restarted this run replaced one whose file changed while it was open
 */
function SliceFileForm({
  file: openedFile,
  restarted,
  versionId = null,
  isNewProject = false,
  initialImportFileId,
  folders = [],
  currentFolderId = null,
  bridgeId = null,
  bridgeName = null,
  showRoot = false,
  printers,
  capabilities,
  capabilitiesLoading,
  capabilitiesError,
  submitting,
  submitAction,
  submitError,
  flow = 'library',
  preferredPrinterId,
  defaultPlateNumber,
  initialSlicerTargetId,
  flowCopy,
  onBack,
  onClose,
  onSavedAs,
  onSliceInputChanged,
  onSubmit
}: SliceFileModalProps & { restarted: boolean }) {
  const { tr } = useTr()
  const navigate = useNavigate()
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>()
  // The caller's row describes the version it opened, so after a restart its repair flags and saved-by
  // version are about content that is gone.
  const currentFileQuery = useOpenedLibraryFileQuery(openedFile.id, { enabled: restarted })
  const file = currentFileQuery.data?.file ?? openedFile
  const resourceBasePath = buildLibraryResourceBasePath(file.id, versionId)
  const requiresSinglePlate = flow === 'print'
  const saveActionVisible = flow === 'library'
  const dialogTitle = flowCopy?.title ?? (flow === 'print'
    ? tr('library.slice.prepare-title', { name: formatLibraryFileName(file.name) })
    : tr('library.slice.slice-title', { name: formatLibraryFileName(file.name) }))
  const dialogDescription = flowCopy?.description !== undefined
    ? flowCopy.description
    : (flow === 'print' ? tr('library.slice.prepare-description') : null)
  const isMobileViewport = useMobileViewport()
  const printActionLabel = flowCopy?.continueLabel ?? (flow === 'print' ? tr('library.slice.continue-to-print') : (isMobileViewport ? tr('library.slice.print') : tr('library.slice.print-now-action')))
  const saveActionLabel = isMobileViewport ? tr('common.save') : tr('library.slice.save-to-library-action')
  const lockedPreferredPrinter = useMemo(
    () => flow === 'print' && preferredPrinterId
      ? printers.find((printer) => printer.id === preferredPrinterId) ?? null
      : null,
    [flow, preferredPrinterId, printers]
  )
  const appliedMaterialDefaultsRef = useRef(false)
  // Mirrors appliedMaterialDefaultsRef as state so the form can wait for the 3MF's material
  // defaults before becoming interactive (avoids showing values that change once the slicer data
  // loads). The machine target needs no such latch, it DERIVES (see useMachineTarget), but
  // materials are path-dependent, so they still seed exactly once.
  const [materialDefaultsApplied, setMaterialDefaultsApplied] = useState(false)
  const [previewFileId, setPreviewFileId] = useState<string | null>(null)
  // Edited multi-plate arrangement from the interactive 3D editor. When set, it is
  // authoritative: the slice runs across every plate the edit defines (plate: 0).
  const [sceneEdit, setSceneEdit] = useState<SceneEdit | null>(null)
  // The bytes the editor session that produced `sceneEdit` authors from. Held BESIDE the edit
  // because the two are only meaningful together: the edit is a diff against these bytes, and by
  // submit time the session may have saved, which moves the file's head off them. Baking the head
  // instead re-applies an edit the save already baked in, which silently permuted an object's parts
  // and traded their materials. Null when the edit came from a session with no base file.
  const [sceneEditContentBase, setSceneEditContentBase] = useState<{ fileId: string; versionId?: string | null } | null>(null)
  /**
   * The hidden staged row holding the final browser-authored input for a direct editor slice.
   * Apply transfers only the edit because its target is not frozen until a later submit.
   */
  const [preparedSourceId, setPreparedSourceId] = useState<string | null>(null)
  // When the full 3D editor hands back a layout it also chooses the plate scope to
  // act on: a 1-based plate index, or 0 for all plates. Drives `plate` in the submit
  // payload so the editor's "print this plate" targets just that plate.
  const [editorPlatePreference, setEditorPlatePreference] = useState<number | null>(null)
  const slicerTargets = capabilities?.targets ?? EMPTY_SLICER_TARGETS
  const configured = Boolean(capabilities?.configured && capabilities?.healthy && slicerTargets.length > 0)
  // The engine target: the user's pick while that target still exists, else the shared fallback
  // ladder (which never lands on a prerelease). Derived rather than reconciled by an effect,
  // the same shape as the machine target below, and it retires the third copy of this ladder.
  const [slicerTargetIntent, setSlicerTargetIntent] = useState<string | undefined>(initialSlicerTargetId)
  const selectedSlicerTargetId = resolveSlicerTargetId(slicerTargets, capabilities?.defaultTargetId, slicerTargetIntent)
  // An updater form has to see the RESOLVED id, not the sparse intent (which is undefined until
  // the user picks): same rule as the machine target's setters.
  const selectedSlicerTargetIdRef = useRef(selectedSlicerTargetId)
  selectedSlicerTargetIdRef.current = selectedSlicerTargetId
  const setSelectedSlicerTargetId = useCallback((value: React.SetStateAction<string>) => {
    setSlicerTargetIntent(typeof value === 'function' ? value(selectedSlicerTargetIdRef.current) : value)
  }, [])
  // Reset whenever the chosen engine changes: an acknowledgement is about ONE project/engine pair.
  const [allowNewerProjectFile, setAllowNewerProjectFile] = useState(false)
  useEffect(() => {
    // Scoped to ONE project/engine pair: switching slicer version must re-ask, or an ack given for
    // a 2.7 engine would silently carry over to a different one.
    setAllowNewerProjectFile(false)
  }, [selectedSlicerTargetId, file.id])
  const shouldLoadSlicingPresets = configured && selectedSlicerTargetId.length > 0
  // Shared definition (key, usability check, retry/staleness) so views can PREFETCH the
  // same cache entry before this dialog opens: see `lib/slicingPresetsQuery.ts`.
  const slicingPresetsQuery = useQuery({
    ...slicingPresetsQueryOptions(selectedSlicerTargetId),
    enabled: shouldLoadSlicingPresets
  })
  const liveProfiles = slicingPresetsQuery.data?.profiles ?? EMPTY_SLICING_PRESETS
  // The editor owns the whole surface in the library flow, so it, not the slim dialog, is what
  // the snapshot protects. `flow`/`file.kind` are fixed for a mounted dialog (it is keyed per file).
  const editorOwnsSurface = opensFullEditor(flow, file)
  const { profiles, refresh: refreshSlicingPresets, revision: profilesSnapshotToken } = useSlicingPresetsSnapshot(liveProfiles, {
    hold: editorOwnsSurface,
    ready: liveProfiles.length > 0,
    scope: selectedSlicerTargetId,
    refetch: slicingPresetsQuery.refetch
  })
  // "Should have profiles but don't yet", not merely "the query is actively fetching". The slicer
  // can briefly return an empty list while restarting, so the query throws and retries with backoff;
  // between retries `isLoading` flickers false while `profiles` is still empty. Gating only on
  // `isLoading` let the slice dialog apply, and one-shot lock (`appliedBakedDefaultsRef`), its
  // filament defaults against an empty profile list during that gap, so a project's actual material
  // matched nothing and fell back to the generic machine default ("Bambu PLA Basic") until the dialog
  // was reopened after the profiles query had cached. Treat the whole load+retry window as waiting;
  // excluding the terminal error state preserves the existing error / empty-defaults handling.
  const waitingForSlicingPresets = shouldLoadSlicingPresets && liveProfiles.length === 0 && !slicingPresetsQuery.isError
  // Self-heal the profiles catalogue when the slicer recovers. The profiles query throws + retries
  // (×5) on an empty/restarting response, then settles into an error; previously a slice-progress WS
  // tick (`slicing`) would re-invalidate it and recover once the slicer came back, but that path now
  // only fires on actual profile mutations (`slicing.profiles`) to stop the per-tick refetch spam. So
  // recover here instead: on the slicer's unhealthy→healthy transition, refetch if the catalogue is
  // errored or empty: the editor un-strands itself without the user reopening, and a healthy slicer
  // with profiles already loaded triggers nothing.
  const slicerHealthy = Boolean(capabilities?.healthy)
  const prevSlicerHealthyRef = useRef(slicerHealthy)
  const profilesRefetch = slicingPresetsQuery.refetch
  const profilesIsError = slicingPresetsQuery.isError
  const profilesEmpty = liveProfiles.length === 0
  useEffect(() => {
    const wasHealthy = prevSlicerHealthyRef.current
    prevSlicerHealthyRef.current = slicerHealthy
    if (slicerHealthy && !wasHealthy && (profilesIsError || profilesEmpty)) {
      void profilesRefetch()
    }
  }, [slicerHealthy, profilesIsError, profilesEmpty, profilesRefetch])
  // The 3MF index doesn't depend on slicer profiles, so fetch it in PARALLEL with the (slow)
  // profile catalogue instead of after it: the plate/object list and per-object UI become
  // available sooner. Applying baked slice defaults still waits for both (see the
  // `appliedBakedDefaultsRef` effect, which gates on `waitingForSlicingPresets`).
  // Read again on every open: choices are seeded from this once, so an index cached from a replaced
  // version selected presets the file no longer has.
  const platesQuery = useLibraryPlatesQuery({ fileId: file.id, versionId })
  // Same snapshot rule as the catalogue above. The index is invalidated by `invalidateLibraryQueries`,
  // which the editor's OWN save calls, and re-reading the file after our own save is precisely what
  // the in-memory-after-open rule forbids (session state is authoritative until the next open).
  // Version restores and library-wide operations invalidate it too, and those are somebody else's
  // activity, which must not reshape a mounted editor either.
  const liveBakedIndex = platesQuery.data ?? null
  const [indexSnapshotToken, setIndexSnapshotToken] = useState(0)
  /**
   * Re-take the index snapshot. The one caller is Repair, which the user runs from the editor's own
   * alert and which rewrites the project's settings, so its result has to come back, while every
   * ambient invalidation above still gets nothing.
   */
  const refreshProjectIndex = useCallback(() => { setIndexSnapshotToken((token) => token + 1) }, [])
  const bakedIndex = useHeldSnapshot(liveBakedIndex, {
    hold: editorOwnsSurface,
    ready: liveBakedIndex != null,
    token: indexSnapshotToken
  })
  // The version this dialog is showing, as the index itself reports it. `file.uploadedAt` is only what
  // the caller's row said, and that row can be older than the content. Null until the read settles.
  const fileRevision = bakedIndex?.sourceFileUploadedAt
    ?? (platesQuery.isSuccess || platesQuery.isError ? file.uploadedAt : null)
  const { resolveFileProcessConfig, resolveFileFilamentConfig } = useWorkspacePresetResolvers({
    fileId: file.id,
    versionId,
    fileRevision
  })
  const slicePlateOptions = useMemo(() => bakedIndex?.plates ?? [], [bakedIndex])
  const canOpenThreeDimensionalPreview = file.kind === '3mf' && slicePlateOptions.length > 0
  const machineProfiles = useMemo(
    () => mergeProjectSlicingPresets(profiles.filter((profile) => profile.kind === 'machine'), buildProjectSlicingPresets(bakedIndex, 'machine')),
    [bakedIndex, profiles]
  )
  const processProfiles = useMemo(
    () => mergeProjectSlicingPresets(profiles.filter((profile) => profile.kind === 'process' && isVisibleProcessProfile(profile)), buildProjectSlicingPresets(bakedIndex, 'process')),
    [bakedIndex, profiles]
  )
  const installedFilamentProfiles = useMemo(
    () => profiles.filter((profile) => profile.kind === 'filament' && isVisibleFilamentProfile(profile)),
    [profiles]
  )
  const projectFilamentProfiles = useMemo(() => buildProjectSlicingPresets(bakedIndex, 'filament'), [bakedIndex])
  // Only worth asking about a project preset that HAS an installed twin to fall back to; one naming
  // a preset this catalogue does not carry must stay, unchanged or not.
  const redundantProjectPresetCandidates = useMemo(
    () => buildRedundantProjectPresetCandidates(projectFilamentProfiles, installedFilamentProfiles, bakedIndex),
    [bakedIndex, installedFilamentProfiles, projectFilamentProfiles]
  )
  const unchangedProjectFilamentPresetIds = useUnchangedProjectFilamentPresetIds({
    slicerTargetId: selectedSlicerTargetId,
    sourceFileId: file.id,
    presets: redundantProjectPresetCandidates,
    resolveConfig: resolveFileFilamentConfig
  })
  const filamentProfiles = useMemo(
    () => mergeProjectSlicingPresets(
      installedFilamentProfiles,
      projectFilamentProfiles.filter((profile) => !unchangedProjectFilamentPresetIds.has(profile.id))
    ),
    [installedFilamentProfiles, projectFilamentProfiles, unchangedProjectFilamentPresetIds]
  )
  // The whole printer/machine/nozzle/plate target lives in the shared core, as a DERIVATION over
  // the user's picks (never `printers[0]`, which was a guess that stuck; issue #66). This host only
  // supplies the real-printer context and the two readiness flags: every reconciliation effect that
  // used to live here writes nothing now, because there is nothing to reconcile.
  const machineTarget = useMachineTarget({
    file,
    bakedIndex,
    machineProfiles,
    processProfiles,
    printers,
    lockedPreferredPrinter,
    // Settled, NOT "data arrived": a project whose index fails to load must still reach a usable
    // target rather than waiting on a request that will never succeed.
    projectResolved: platesQuery.isSuccess || platesQuery.isError,
    catalogueResolved: !waitingForSlicingPresets
  })
  const {
    targetMode, printerId, selectedPrinter, selectPrinter,
    selectedPrinterModel, manualPrinterModel, selectPrinterModel,
    printerModelOptions, printerProfileId, selectedMachineProfile, selectPrinterProfile, targetPrinterModel,
    nozzleDiameter, setNozzleDiameter, nozzleDiameterOptions, selectedNozzleDiameters,
    nozzleFlows, setNozzleFlow, projectNozzleFlows, nozzleFlowOptions,
    plateType, handlePlateTypeChange, plateTypeOptions,
    compatibleMachineProfiles, selectableMachineProfiles, printerCompatibleProcessProfiles,
    conflicts: targetConflicts,
    origins: targetOrigins,
    machineSnapshot, restoreMachineSnapshot
  } = machineTarget
  const [processSettingsDialogOpen, setProcessSettingsDialogOpen] = useState(false)
  /** Set by the cross-catalog settings search; seeds the next catalog dialog's search box. */
  const [settingsSearchKey, setSettingsSearchKey] = useState<string | null>(null)
  const [filamentSettingsFilamentId, setFilamentSettingsFilamentId] = useState<number | null>(null)
  const [objectProcessOverrides, setObjectProcessOverrides] = useState<Record<string, Record<string, string | string[]>>>({})
  // The plate object whose restricted per-object settings dialog is open (the inline
  // Objects section's gear), stacked above the slim dialog / editor.
  const [editingSliceObject, setEditingSliceObject] = useState<{ id: number; name: string } | null>(null)
  const [plateMode, setPlateMode] = useState<'all' | 'single'>(() => requiresSinglePlate || defaultPlateNumber != null ? 'single' : 'all')
  const [plateNumber, setPlateNumber] = useState(() => String(defaultPlateNumber ?? 1))
  // Sibling of useMaterialSlots' materialEditListenerRef for global SETTINGS edits: the process
  // profile switch, the process-settings dialog's overrides, and the printer-settings dialog's
  // project machine overrides. The editor registers a snapshot-then-dirty handler so those edits
  // light Save and land in undo history. Null in the simple slice path.
  const settingsEditListenerRef = useRef<(() => void) | null>(null)
  const [saveDestinationOpen, setSaveDestinationOpen] = useState(false)
  const [slicingPresetsOpen, setSlicingPresetsOpen] = useState(false)
  // Slice-time object selection (single-plate only). Tracks the kept objects; defaults to all.
  const [selectedSliceObjectIds, setSelectedSliceObjectIds] = useState<Set<number>>(new Set())
  // Subscribed HERE rather than passed in: statuses arrive several times a second and every
  // observer re-renders on each frame, so the hosts that merely forwarded them were paying a
  // full page render for a dialog that is usually closed. See usePrinterStatuses.
  const printerStatuses = usePrinterStatuses({ ignoreTelemetry: true })
  // Ambient telemetry must not redraw the editor, which borrows this controller. The status object
  // is REPLACED on every MQTT frame, measured at ~1.4/s while an editor sat idle, and three
  // things derive from it (loaded materials, toolheads, the tray map), so a fresh reference here
  // re-rendered the whole 3D editor for a temperature tick. Held stable on the projection this
  // dialog actually reads; a real change (tray swapped, nozzle changed) still flows through.
  const selectedPrinterStatus = printerId ? printerStatuses[printerId] : undefined
  // Resolve the project's OWN process by name in the selected engine, independently of the
  // machine selection, and derive project deltas from the opened archive. This
  // is what the machine-switch fallback carries onto a builtin so a baked customization (e.g. wall
  // loops) isn't lost when the new preset overwrites every process key. Stable per file, so it does
  // not churn as the target changes.
  const [processReader, setProcessReader] = useState<{ read: () => Promise<string | null>; key: string } | null>(null)
  const setProjectProcessSettingsReader = useCallback((read: (() => Promise<string | null>) | null) => {
    setProcessReader(read ? { read, key: randomUUID() } : null)
  }, [])
  const processProfilesRef = useRef(processProfiles)
  processProfilesRef.current = processProfiles
  const resolveProcessConfig = useMemo<ProcessConfigResolver>(() => processReader
    ? projectProcessResolver({ readSettings: processReader.read, profiles: () => processProfilesRef.current, resolveInstalled: resolveFileProcessConfig })
    // Refreshing the catalogue explicitly releases the pinned installed baselines.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    : memoizeProcessPresetResolver(resolveFileProcessConfig), [processReader, profilesSnapshotToken, resolveFileProcessConfig])
  // A completed manager upload may refresh baselines while a different process draft is open.
  // Hold that draft's resolver until it closes, but release it for real source/engine changes.
  const processSettingsResolver = useHeldSnapshot(resolveProcessConfig, {
    hold: processSettingsDialogOpen,
    ready: true,
    token: 0,
    scope: JSON.stringify([processReader?.key, selectedSlicerTargetId, file.id, versionId])
  })
  const projectProcessProfileId = useMemo(
    () => processProfiles.find((profile) => isProjectSlicingPresetId(profile.id))?.id ?? null,
    [processProfiles]
  )
  const projectProcessResolveQuery = useQuery({
    queryKey: ['slice-project-process-carry', projectProcessProfileId, file.id, versionId, fileRevision, processReader?.key, selectedSlicerTargetId, profilesSnapshotToken],
    queryFn: () => resolveProcessConfig({ processProfileId: projectProcessProfileId as string, targetId: selectedSlicerTargetId || null, sourceFileId: file.id }),
    enabled: Boolean(projectProcessProfileId && file.id && liveProfiles.length > 0 && (flow !== 'library' || processReader)),
    staleTime: Infinity
  })
  const carryOverridesOnRepick = useDeepStableValue(
    useMemo(() => deriveProjectCarryOverrides(projectProcessResolveQuery.data), [projectProcessResolveQuery.data])
  )

  // Process-preset selection + the machine-switch fallback live in their own hook so the public
  // editor gets the identical behaviour without this component's printers and dispatch.
  const {
    compatibleProcessProfiles, selectedProcessProfile,
    processProfileId, setProcessProfileId,
    processSettingOverrides, setProcessSettingOverrides,
    processProfileSelectionTouchedRef, replacedProcessProfileName
  } = useProcessProfileSelection({
    processProfiles,
    printerCompatibleProcessProfiles,
    selectedMachineProfile,
    selectedPrinterModel,
    selectedNozzleDiameters,
    plateType,
    bakedProcessProfileName: bakedIndex?.processProfileName,
    carryOverridesOnRepick,
    projectProcessResolution: projectProcessResolveQuery.data,
    // The 3MF index arrives on its own query; until it does the project's own preset is missing
    // from the list, and a re-pick would latch a built-in permanently (see the hook's docs).
    projectPresetsReady: bakedIndex != null || platesQuery.isError,
    catalogueKey: selectedSlicerTargetId,
    catalogueReady: liveProfiles.length > 0 && machineTarget.resolved,
    carryOverridesReady: !projectProcessProfileId || projectProcessResolveQuery.isSuccess
  })
  const compatibleFilamentProfiles = useMemo(
    // Project filament presets stay available for every target, for the same reason as the
    // process list above.
    () => filamentProfiles.filter((profile) => isFilamentProfileCompatible(profile, selectedMachineProfile, selectedProcessProfile, selectedPrinterModel, selectedNozzleDiameters)),
    [filamentProfiles, selectedMachineProfile, selectedNozzleDiameters, selectedPrinterModel, selectedProcessProfile]
  )
  // The filament-manager plugin is optional. A disabled or unavailable endpoint simply contributes
  // no inventory choices, preserving the normal system/user-preset picker.
  const filamentInventoryQuery = useQuery<FilamentSpoolList>({
    queryKey: ['filament-manager', 'spools', 'slice-materials'],
    queryFn: ({ signal }) => apiFetch<FilamentSpoolList>('/api/plugins/filament-manager/spools?includeArchived=true', { signal }),
    retry: false,
    staleTime: 30_000
  })
  const inventoryMaterialOptions = useMemo(
    () => buildInventoryMaterialOptions(
      filamentInventoryQuery.data?.spools ?? [],
      compatibleFilamentProfiles,
      selectedMachineProfile,
      selectedPrinterModel
    ),
    [compatibleFilamentProfiles, filamentInventoryQuery.data?.spools, selectedMachineProfile, selectedPrinterModel]
  )
  const loadedMaterialSource = useMemo<LoadedMaterialSource | null>(
    () => targetMode === 'realPrinter' && selectedPrinterStatus
      ? {
          ams: selectedPrinterStatus.ams,
          externalSpools: selectedPrinterStatus.externalSpools,
          nozzleCount: selectedPrinterStatus.nozzles.length > 0 ? selectedPrinterStatus.nozzles.length : null,
          nozzleRack: selectedPrinterStatus.nozzleRack ? { layout: selectedPrinterStatus.nozzleRack.layout } : null
        }
      : null,
    [selectedPrinterStatus, targetMode]
  )
  // Keep the source referentially stable across status frames that don't touch
  // loaded-material data, so the material dropdown doesn't lose scroll position
  // or typed input while the printer streams temperature/progress updates.
  const stableLoadedMaterialSource = useDeepStableValue(loadedMaterialSource)
  // Tracked-spool identity (filament-manager registry): loaded-material rows
  // label a tracked custom spool as itself ("Michael's PLA"), not the preset.
  const resolveSlotFilament = useSlotFilamentIdentityLookup()
  const loadedMaterialOptions = useMemo(
    () => buildLoadedPrinterMaterialOptions(stableLoadedMaterialSource, compatibleFilamentProfiles, selectedMachineProfile, selectedPrinterModel, {
      printerId: printerId ?? null,
      resolveSpool: resolveSlotFilament
    }),
    [compatibleFilamentProfiles, printerId, resolveSlotFilament, selectedMachineProfile, selectedPrinterModel, stableLoadedMaterialSource]
  )
  const materialOptions = useMemo(
    () => buildSliceMaterialOptions(compatibleFilamentProfiles, [...loadedMaterialOptions, ...inventoryMaterialOptions]),
    [compatibleFilamentProfiles, inventoryMaterialOptions, loadedMaterialOptions]
  )
  const selectedPlate = !requiresSinglePlate && plateMode === 'all' ? 0 : Number.parseInt(plateNumber, 10)
  const baseProjectFilaments = useMemo(
    () => buildSliceDialogProjectFilaments(file, bakedIndex, selectedPlate),
    [bakedIndex, file, selectedPlate]
  )
  // The print/slice dialog targets one plate, so it lists, validates, and maps only the materials
  // that plate actually uses, a project can carry materials for other plates, and surfacing them
  // all there just invites mis-mapping. `desiredFilaments` still rewrites the full ordered set so
  // other plates are never dropped.
  //
  // The full 3D EDITOR is different: like BambuStudio it must show EVERY project material at all
  // times (you assign materials to parts across plates, and the 3D preview colours objects by
  // their own filament regardless of the active plate). Filtering to the active plate's used set
  // there hides materials and, worse, drops an object's filament from the colour set so it
  // renders black. So only narrow to the plate in the print/slim flow.
  const isFullProjectEditor = editorOwnsSurface
  const visibleFilamentsFilter = useCallback(
    (filament: { usedOnSelectedPlate: boolean }) => filament.usedOnSelectedPlate,
    []
  )
  // Removing a slot must remap the filament-INDEX references living with the process state:
  // see useMaterialSlots.onFilamentRemoved (positions above the removed one shift down).
  // Read the resolver cache at the gesture, not at render: warm-up resolves without a state write.
  const readLoadedProcessConfig = useCallback(() => resolveProcessConfig.peekSource?.(processProfileId)?.config
    ?? (processProfileId === projectProcessProfileId ? projectProcessResolveQuery.data?.config : undefined),
  [resolveProcessConfig, processProfileId, projectProcessProfileId, projectProcessResolveQuery.data])
  const handleFilamentIndexRemap = useCallback((removedPosition: number, replacementPosition?: number) => {
    setProcessSettingOverrides((current) => remapFilamentIndexOverrides(withLoadedProcessFilamentReferences(current, readLoadedProcessConfig()), removedPosition, replacementPosition))
    setObjectProcessOverrides((current) => remapPerObjectFilamentIndexOverrides(current, removedPosition, replacementPosition))
  }, [readLoadedProcessConfig, setProcessSettingOverrides])
  // A reorder renumbers every position at once: same duty, permutation form.
  const handleFilamentIndexPermute = useCallback((remap: ReadonlyMap<number, number>) => {
    setProcessSettingOverrides((current) => permuteFilamentIndexOverrides(withLoadedProcessFilamentReferences(current, readLoadedProcessConfig()), remap))
    setObjectProcessOverrides((current) => permutePerObjectFilamentIndexOverrides(current, remap))
  }, [readLoadedProcessConfig, setProcessSettingOverrides])
  // Declared BEFORE the material core: it feeds the core's nozzle-validity clamp (a stale
  // dual-nozzle assignment on a single-nozzle machine segfaults the slicer).
  const sliceToolheads = useMemo(
    () => buildSliceDialogToolheads(nozzleDiameter, nozzleFlows, targetMode === 'realPrinter' ? selectedPrinterStatus : undefined, selectedPrinterModel, projectNozzleFlows, nozzleFlowOptions),
    [nozzleDiameter, nozzleFlows, targetMode, selectedPrinterStatus, selectedPrinterModel, projectNozzleFlows, nozzleFlowOptions]
  )
  // The printer's own report outranks a pick, so there is nothing to choose for a nozzle it names.
  const reportedFlowExtruders = targetMode === 'realPrinter'
    ? (selectedPrinterStatus?.nozzles ?? []).filter((nozzle) => reportedNozzleFlow(nozzle) !== null).map((nozzle) => nozzle.extruderId)
    : undefined
  const engineVersion = slicerTargets.find((target) => target.id === selectedSlicerTargetId)?.version
  const installedHotendSizes = useMemo(
    () => printerNozzleInventory(selectedPrinterStatus)?.nozzles.map((nozzle) => nozzle.diameter) ?? null,
    [selectedPrinterStatus]
  )
  const measuredMixesRef = useRef<MeasuredMixTable | null>(null)
  const mixedNozzles = useMemo(
    () => resolveMixedNozzleTarget({ model: selectedPrinterModel, mainSize: nozzleDiameter, sizes: nozzleDiameterOptions, machineProfiles, engineVersion }),
    [selectedPrinterModel, nozzleDiameter, nozzleDiameterOptions, machineProfiles, engineVersion]
  )
  const materialSlots = useMaterialSlots({
    mixedNozzles,
    installedHotendSizes: targetMode === 'realPrinter' ? installedHotendSizes : null,
    measuredMixesRef,
    catalogueReady: liveProfiles.length > 0 && machineTarget.resolved,
    file,
    bakedIndex,
    baseProjectFilaments,
    filamentProfiles,
    compatibleFilamentProfiles,
    materialOptions,
    selectedMachineProfile,
    toolheadOptions: sliceToolheads,
    printNozzleSize: Number.parseFloat(nozzleDiameter) || null,
    extruderKindsDiffer: canonicalBambuModelKey(selectedPrinterModel) === 'X2D',
    visibleFilamentsFilter: isFullProjectEditor ? undefined : visibleFilamentsFilter,
    onFilamentRemoved: handleFilamentIndexRemap,
    onFilamentReordered: handleFilamentIndexPermute
  })
  const {
    projectFilaments, visibleProjectFilaments,
    filamentMaterialOptionIds,
    filamentColors, setFilamentColors,
    filamentToolheadIds, setFilamentToolheadIds, filamentGroupingByHand, forcedToolheadId, handFilamentGroupingToSlicer, materialNozzleSizes,
    filamentMaterialTypeFilters, setFilamentMaterialTypeFilters,
    filamentSettingOverridesById, setFilamentSettingOverridesById,
    handleAddFilament, handleSyncFilaments, handleUpsertMixedFilament, handleReplaceWithMixedFilament, handleRemoveFilament, handleReorderFilament, handleMaterialOptionChange,
    materialEditListenerRef,
    desiredFilaments, filamentMappingResult,
    onProjectSaved: handleProjectSaved,
    applyBakedMaterialDefaults,
    materialSnapshot, restoreMaterialSnapshot
  } = materialSlots
  /** What the process settings need to know about the printer, shared by every dialog and count here. */
  const processVisibilityContext = {
    printerModel: targetMode === 'manualProfile' ? manualPrinterModel : (selectedPrinter?.model ?? ''),
    engineVersion,
    nozzleDiameter,
    mixesNozzleSizes: materialNozzleSizes?.isMixed ?? false
  }
  // Only a project with a mix needs the measurements before the mixing dialog opens.
  measuredMixesRef.current = useMeasuredMixes(selectedSlicerTargetId, projectFilaments.some((filament) => filament.mixedFilament))
  const materialTransactions = useProcessMaterialTransactions({
    resolve: resolveProcessConfig,
    request: { processProfileId, targetId: selectedSlicerTargetId || null, sourceFileId: file.id },
    scope: [materialSnapshot, processSettingOverrides, objectProcessOverrides],
    actions: {
      onRemoveFilament: handleRemoveFilament,
      onReorderFilament: handleReorderFilament,
      onSyncFilaments: handleSyncFilaments,
      onReplaceWithMixedFilament: handleReplaceWithMixedFilament
    }
  })
  // Plugins may contribute ephemeral per-material slice settings. Keep them separate from the
  // user's tune-dialog edits so disabling a plugin or changing material removes its contribution,
  // while an explicit user value always wins when the two name the same setting.
  const [pluginFilamentSettings, setPluginFilamentSettings] = useState<PluginFilamentSettings>({})
  const handlePluginFilamentSettingsChange = useCallback((
    projectFilamentId: number,
    source: string,
    overrides: Record<string, string | string[]> | null
  ) => {
    setPluginFilamentSettings((current) => updatePluginFilamentSettings(
      current,
      projectFilamentId,
      source,
      overrides
    ))
  }, [])
  const effectiveFilamentMappings = useMemo(
    () => applyPluginFilamentSettings(filamentMappingResult.mappings, pluginFilamentSettings),
    [filamentMappingResult.mappings, pluginFilamentSettings]
  )
  const materialNozzle = useMaterialNozzles({
    materials: filamentMappingResult.mappings,
    toolheads: sliceToolheads,
    nozzleDiameter,
    nozzleSizesById: materialNozzleSizes?.byId ?? null,
    status: targetMode === 'realPrinter' ? selectedPrinterStatus : null,
    resolveConfig: resolveFileFilamentConfig,
    slicerTargetId: selectedSlicerTargetId,
    sourceFileId: file.id
  })
  const renderMaterialStatus = useCallback(({
    projectFilamentId,
    selectedOption,
    explicitSettings
  }: {
    projectFilamentId: number
    selectedOption: typeof materialOptions[number] | null
    explicitSettings: Record<string, string | string[]>
  }) => (
    <PluginSlot
      name="slicing.material.status"
      context={{
        projectFilamentId,
        printerModel: selectedPrinterModel,
        printerId: targetMode === 'realPrinter' ? printerId : null,
        ...materialNozzle(projectFilamentId),
        filament: selectedOption
          ? {
              spoolId: selectedOption.spoolId ?? null,
              brand: selectedOption.brand.trim() || null,
              filamentType: selectedOption.materialType.trim() || null,
              materialSubtype: selectedOption.materialSubtype ?? null,
              colorName: selectedOption.colorName ?? null
            }
          : null,
        explicitSettings,
        onSettingsChange: handlePluginFilamentSettingsChange
      }}
    />
  ), [handlePluginFilamentSettingsChange, materialNozzle, selectedPrinterModel, printerId, targetMode])
  // The editor's bed override. `targetPrinterModel` normalises an unresolved model to null, so an
  // unknown target simply passes nothing and the editor's scene falls back to the project's own
  // embedded settings: the accurate bed by definition. Previously this had to ask "has the guess
  // been replaced yet?" across three flags; with nothing guessing, null already means "not known".
  const editorTargetPrinterModel = targetPrinterModel ?? undefined
  // Materials still seed ONCE per engine target. Unlike the machine target they are
  // path-dependent, a user's option pick has to survive a catalogue refetch, and the add/remove
  // overlay has no derivation, so this stays a latch rather than becoming a derivation.
  useEffect(() => {
    appliedMaterialDefaultsRef.current = false
    setMaterialDefaultsApplied(false)
  }, [selectedSlicerTargetId])
  useEffect(() => {
    if (!bakedIndex || appliedMaterialDefaultsRef.current || !machineTarget.resolved) return
    // The callback composes the baked seed with the compat reconciliation in one updater, so effect
    // order across the module boundary is not load-bearing (see useMaterialSlots).
    applyBakedMaterialDefaults()
    appliedMaterialDefaultsRef.current = true
    setMaterialDefaultsApplied(true)
    // Include the target even when its catalogue is cached and resolved stays true: the reset
    // above must always be followed by a seed, or material readiness stays false indefinitely.
  }, [applyBakedMaterialDefaults, bakedIndex, machineTarget.resolved, selectedSlicerTargetId])
  useEffect(() => {
    if (!requiresSinglePlate || plateMode === 'single') return
    setPlateMode('single')
  }, [plateMode, requiresSinglePlate])
  useEffect(() => {
    if (plateMode !== 'single' || slicePlateOptions.length === 0) return
    if (slicePlateOptions.some((plate) => String(plate.index) === plateNumber)) return
    const firstPlate = slicePlateOptions[0]
    if (firstPlate) setPlateNumber(String(firstPlate.index))
  }, [plateMode, plateNumber, slicePlateOptions])
  const selectedPlateOption = useMemo(
    () => slicePlateOptions.find((plate) => plate.index === selectedPlate) ?? null,
    [selectedPlate, slicePlateOptions]
  )
  const plateObjects = useMemo(() => selectedPlateOption?.objects ?? [], [selectedPlateOption])
  const plateObjectIdsKey = useMemo(() => plateObjects.map((object) => object.id).join(','), [plateObjects])
  // Reset the selection to "all objects" whenever the active plate's object set changes. Keyed on
  // the id string (not the array) so a same-object refetch does not discard the user's deselections.
  useEffect(() => {
    setSelectedSliceObjectIds(new Set(plateObjectIdsKey ? plateObjectIdsKey.split(',').map(Number) : []))
  }, [plateObjectIdsKey])
  // The per-object overrides the FILE already carries, from the parsed index (this dialog never
  // loads the scene). Seeding from them is not cosmetic: the slice-time transform is authoritative
  // per object, so editing one setting against an empty seed used to tell the server the object had
  // only that setting -- silently dropping its other baked values from the slice.
  // EVERY plate, not just the selected one. The session map below accumulates an entry for each
  // plate the user visits, so a baseline scoped to the selected plate made every other plate's
  // object read as "changed" and ride along on slices nobody had customised.
  const bakedObjectOverrides = useMemo(() => bakedObjectProcessOverrides(slicePlateOptions), [slicePlateOptions])
  const bakedObjectOverridesKey = useMemo(() => JSON.stringify(bakedObjectOverrides), [bakedObjectOverrides])
  // Keyed on the CONTENT, so a refetch that returns the same overrides does not wipe an edit in
  // progress (the array identity changes on every refetch).
  useEffect(() => {
    const baked = JSON.parse(bakedObjectOverridesKey) as Record<string, Record<string, string | string[]>>
    // MERGE UNDER, never replace: an existing entry wins, so a refetch never clobbers a session
    // edit, and an object the user CLEARED keeps its explicit empty entry instead of having the
    // file's values seeded back over it (which is what made a clear reappear on a plate switch).
    // Replacing outright is separately wrong because the baked set is a snapshot of the FILE, not
    // of the session.
    setObjectProcessOverrides((current) => ({ ...baked, ...current }))
  }, [bakedObjectOverridesKey])
  // Per-object print selection + overrides are managed in the per-object dialog (a single plate's
  // objects). Available whenever the targeted plate has objects.
  const hasPlateObjects = selectedPlate > 0 && plateObjects.length > 0
  const toggleSliceObject = (id: number) => setSelectedSliceObjectIds((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  // Only narrow the slice when a strict subset is kept; otherwise let the slicer take every object.
  const submitSelectedObjectIds = hasPlateObjects && selectedSliceObjectIds.size < plateObjects.length
    ? plateObjects.filter((object) => selectedSliceObjectIds.has(object.id)).map((object) => object.id)
    : undefined
  // Send only the objects whose overrides DIFFER from what the file already carries; the rules and
  // the reasons live in `objectProcessOverrideSubmission.ts`, where they are tested.
  const submitObjectProcessOverrides = useMemo(
    () => changedObjectProcessOverrides(
      objectProcessOverrides,
      JSON.parse(bakedObjectOverridesKey) as Record<string, Record<string, string | string[]>>
    ),
    [objectProcessOverrides, bakedObjectOverridesKey]
  )
  // Material choices for filament-index process settings + the support-interface recommendation
  // prompt: the shared builder, so this host and the public editor's controller cannot drift
  // (see `buildProcessFilamentChoices` for the field semantics).
  const processFilamentChoices = useMemo(
    () => buildProcessFilamentChoices({ projectFilaments, materialOptions, filamentMaterialOptionIds, filamentColors, bakedIndex, selectedPlate }),
    [projectFilaments, materialOptions, filamentMaterialOptionIds, filamentColors, bakedIndex, selectedPlate]
  )
  // Slice-time layer G-code (filament changes + pauses): session edits keyed by plate
  // index, displayed over the file's baked entries (now part of the plates index). Edits
  // ride the slice request only, nothing persists to the library file. `undefined` per
  // plate means untouched; a present-but-empty list deliberately clears the baked entries.
  const [plateFilamentChangeEdits, setPlateFilamentChangeEdits] = useState<Record<number, Array<{ z: number; filamentId: number }>>>({})
  const [platePauseEdits, setPlatePauseEdits] = useState<Record<number, Array<{ z: number }>>>({})
  const gcodeFilamentOptions = useMemo<FilamentOption[]>(
    () => visibleProjectFilaments.map((filament) => {
      const option = materialOptions.find((entry) => entry.id === filamentMaterialOptionIds[filament.projectFilamentId]) ?? null
      return {
        id: filament.projectFilamentId,
        // Position in the FULL ordered list, not this narrowed one: the dialog only shows the
        // selected plate's materials, and a subset-relative number would disagree with the file.
        number: projectFilaments.findIndex((entry) => entry.projectFilamentId === filament.projectFilamentId) + 1,
        color: normalizeSliceFilamentColor(filamentColors[filament.projectFilamentId] ?? filament.color ?? '#FFFFFF'),
        label: option?.label ?? filament.label,
        colorName: null
      }
    }),
    [visibleProjectFilaments, projectFilaments, materialOptions, filamentMaterialOptionIds, filamentColors]
  )
  const submitFilamentChanges = useMemo<SceneEditPlateFilamentChanges[] | undefined>(() => {
    const entries = Object.entries(plateFilamentChangeEdits).map(([plateIndex, changes]) => ({
      plateIndex: Number(plateIndex),
      changes: changes.map((change) => ({
        ...change,
        // Sidecar display colour (slicer metadata only): the live palette colour for the material.
        color: normalizeSliceFilamentColor(filamentColors[change.filamentId] ?? '#FFFFFF')
      }))
    }))
    return entries.length > 0 ? entries : undefined
  }, [plateFilamentChangeEdits, filamentColors])
  const submitPauses = useMemo<SceneEditPlatePauses[] | undefined>(() => {
    const entries = Object.entries(platePauseEdits).map(([plateIndex, pauses]) => ({ plateIndex: Number(plateIndex), pauses }))
    return entries.length > 0 ? entries : undefined
  }, [platePauseEdits])
  const materialToolheadOptions = sliceToolheads.length > 1 ? sliceToolheads : []
  // Covers BOTH "nothing chosen" and "the chosen option no longer exists": the
  // latter (e.g. after a printer change rebuilt the AMS options) used to drop the
  // slot from the request silently while this gate still read as satisfied.
  const missingFilamentProfile = filamentMappingResult.unresolved.length > 0
  // Only a grouping made by hand needs a nozzle per material. With none named, the slicer groups.
  const missingFilamentToolhead = materialToolheadOptions.length > 0 && filamentGroupingByHand
    && filamentMappingResult.mappings.some((mapping) => !mapping.toolheadId)
  // Set by the settings panel, which resolves what each material's profile allows.
  const [unprintableGrouping, setUnprintableGrouping] = useState(false)
  // What the file says each material is made of, for one whose preset is not resolved.
  const fileMaterialTypes = useMemo(() => fileFilamentTypes(bakedIndex?.projectFilaments), [bakedIndex])
  const fileMaterialOpacities = useMemo(() => fileFilamentOpacities(bakedIndex?.projectFilaments), [bakedIndex])
  // A mix can break after it was made (a part removed, re-typed or moved to another nozzle size).
  // One the slicer would refuse, or that prints two material types together in what is being
  // sliced, stops the slice here, where the reason can be given (`mixStopsSlice`).
  const mixInputs = useMemo<MixedComponentOptionInputs>(() => ({
    projectFilaments,
    materialOptions,
    materialOptionIds: filamentMaterialOptionIds,
    materialTypeFilters: filamentMaterialTypeFilters,
    colors: filamentColors,
    nozzleSizes: materialNozzleSizes?.byId ?? null,
    fileTypes: fileMaterialTypes
  }), [projectFilaments, materialOptions, filamentMaterialOptionIds, filamentMaterialTypeFilters, filamentColors, materialNozzleSizes?.byId, fileMaterialTypes])
  const mixInUse = useMemo(() => mixesUsedByFile(bakedIndex, selectedPlate), [bakedIndex, selectedPlate])
  const brokenMix = useMemo(() => findSliceBlockingMix(mixInputs, mixInUse), [mixInputs, mixInUse])
  // The editor knows what its plates print with and judges the mixes that only matter when used.
  const editorBrokenMix = useMemo(() => findSliceBlockingMix(mixInputs, NO_MIX_IN_USE), [mixInputs])
  // Slice-config state is immutably updated, so capturing references gives a valid snapshot
  // the editor's undo/redo can restore (the Sets are copied to arrays + rebuilt). The printer
  // target contributes only the user's PICKS: the rest of it re-derives from them, so a restore
  // cannot land on an inconsistent combination the way it could when values and their "touched"
  // flags were restored separately.
  /**
   * The project's OWN machine settings, as a diff against the resolved printer preset. Held here
   * beside the process overrides because it travels with them everywhere: the slice request, the
   * save request, the undo snapshot. Scoped to the printer preset they were made for: on any other
   * preset they apply as none, as in Bambu Studio (see `useMachineSettingOverrides`).
   */
  const {
    machineSettingOverrides,
    setMachineSettingOverrides,
    seedMachineSettingOverrides,
    hasHeldMachineSettingOverrides,
    machineOverridesSetAside,
    machineOverridesSnapshot,
    restoreMachineOverridesSnapshot
  } = useMachineSettingOverrides(printerProfileId, selectedMachineProfile?.name ?? null)

  // Re-hydrate the project's own machine deltas, or the feature is write-only: see the hook.
  // Its return says whether the file's own deltas are KNOWN for the version open. A save clears the
  // project's machine record when it is handed an empty map, so it must never be handed one that is
  // empty merely because this lookup has not answered.
  const machineSettingOverridesKnown = useProjectMachineOverrides({
    // Held back until the version is known: these seed once, so another version's would stay.
    sourceFileId: fileRevision ? file.id : null,
    fileVersion: fileRevision ?? '',
    machineProfileId: printerProfileId,
    slicerTargetId: selectedSlicerTargetId,
    hasCurrentEdits: hasHeldMachineSettingOverrides,
    // Stamped with the preset the lookup asked about: the server answers a file's record only for
    // its own printer preset, so these belong to exactly that one.
    onSeed: useCallback((overrides: Record<string, string | string[]>, presetId: string) => {
      seedMachineSettingOverrides(overrides, presetId, selectedMachineProfile?.id === presetId ? selectedMachineProfile.name : null)
    }, [seedMachineSettingOverrides, selectedMachineProfile])
  })

  const configSnapshot = useMemo<SliceConfigSnapshot>(() => ({
    selectedSlicerTargetId,
    ...machineSnapshot,
    ...materialSnapshot,
    objectProcessOverrides,
    processProfileId,
    processProfileSelectionTouched: processProfileSelectionTouchedRef.current,
    processSettingOverrides,
    ...machineOverridesSnapshot
  }), [selectedSlicerTargetId, machineSnapshot, materialSnapshot, objectProcessOverrides, processProfileId, processSettingOverrides, machineOverridesSnapshot, processProfileSelectionTouchedRef])
  const restoreConfig = useCallback((snapshot: SliceConfigSnapshot) => {
    setSelectedSlicerTargetId(snapshot.selectedSlicerTargetId)
    restoreMachineSnapshot(snapshot)
    restoreMaterialSnapshot(snapshot)
    setObjectProcessOverrides(snapshot.objectProcessOverrides ?? {})
    // Session-only snapshots always carry these; guard for forward-compat.
    if (snapshot.processProfileId != null) setProcessProfileId(snapshot.processProfileId)
    processProfileSelectionTouchedRef.current = snapshot.processProfileSelectionTouched
    setProcessSettingOverrides(snapshot.processSettingOverrides ?? {})
    restoreMachineOverridesSnapshot(snapshot)
  }, [processProfileSelectionTouchedRef, restoreMachineSnapshot, restoreMachineOverridesSnapshot, restoreMaterialSnapshot, setProcessProfileId, setProcessSettingOverrides, setSelectedSlicerTargetId])
  const suggestedOutputFileName = useMemo(() => {
    if (!requiresSinglePlate && plateMode !== 'single') return buildSlicedOutputFileName(file.name)
    return buildSlicedOutputFileName(file.name, {
      plateName: selectedPlateOption?.name ?? null,
      plateNumber: Number.isInteger(selectedPlate) && selectedPlate > 0 ? selectedPlate : null,
      plateCount: slicePlateOptions.length
    })
  }, [file.name, plateMode, requiresSinglePlate, selectedPlate, selectedPlateOption?.name, slicePlateOptions.length])
  // The configuration form should not become interactive until the slicer capabilities, profiles,
  // and 3MF plate data have loaded and the embedded defaults are seeded, otherwise the user sees
  // values populate and change underneath them.
  const slicerDataReady = configured
    && !waitingForSlicingPresets
    && !slicingPresetsQuery.isLoading
    && !platesQuery.isLoading
    && !currentFileQuery.isLoading
    && (!platesQuery.data || materialDefaultsApplied)

  // A SET-but-incompatible profile id must block submission: the reconciliation effects re-pick
  // selections when the target changes, but a submit racing them (or any state they miss) would
  // send a cross-model pairing the slicer hard-rejects: the CLI's "process not compatible with
  // printer" exit, historically surfaced as an opaque mid-slice segfault. Gate on membership in
  // the compatible lists, not just non-emptiness. Only enforced once the slicer data is ready:
  // while profiles/plates are still loading the compatible lists are empty, and flagging the
  // seeded ids against them would misreport "incompatible" for ordinary loading states.
  const printerProfileIncompatible = slicerDataReady
    && printerProfileId.length > 0
    && !compatibleMachineProfiles.some((profile) => profile.id === printerProfileId)
  const processProfileIncompatible = slicerDataReady
    && processProfileId.length > 0
    && selectedProcessProfile == null

  // The project was saved by a NEWER Bambu Studio than the selected engine, which BambuStudio
  // refuses to open at all (exit 232 before anything loads). Unlike the settings-repair notice
  // this DOES gate: no retry or setting can get past the vendor's version check. The user can
  // override it with an explicit acknowledgement, which passes `--allow-newer-file`, the same
  // escape hatch Bambu Studio itself offers behind a warning.
  const selectedSlicerTarget = slicerTargets.find((target) => target.id === selectedSlicerTargetId) ?? null
  const projectIsNewerThanSlicer = isProjectNewerThanSlicer(file.projectVersion, selectedSlicerTarget?.version)
  const blockedByProjectVersion = projectIsNewerThanSlicer && !allowNewerProjectFile

  // ADVISORY ONLY, deliberately does not block slicing. A slice that targets a printer re-authors
  // the machine into the temporary copy handed to the engine (`authorProjectMachineFromProfile`,
  // applied to every slice path), and that write sizes the flush matrix for the target, so these
  // projects usually slice fine without being repaired. Gating them refused work that succeeds.
  // The stored file is still wrong, for a download into Bambu Studio, or a slice that re-authors
  // no machine, so the notice stays and offers the repair; only the user triggers it.
  const needsSettingsRepair = file.needsSettingsRepair === true && !sceneEdit

  const canSubmit = Boolean(configured)
    && slicerDataReady && !slicingPresetsQuery.isError
    && selectedSlicerTargetId.length > 0
    && suggestedOutputFileName.trim().length > 0
    && printerProfileId.length > 0
    && processProfileId.length > 0
    && !printerProfileIncompatible
    && !processProfileIncompatible
    && !blockedByProjectVersion
    // A flagged file is repaired deliberately in the editor, never printed through slice-time
    // fix-ups the user never sees. The repair alert above the footer names the remedy.
    && !needsSettingsRepair
    && selectedNozzleDiameters.length > 0
    && !missingFilamentProfile
    && !missingFilamentToolhead
    && !unprintableGrouping
    && brokenMix === null
    && (Boolean(sceneEdit) || (!requiresSinglePlate && plateMode === 'all') || (Number.isInteger(selectedPlate) && selectedPlate > 0))
    && (Boolean(sceneEdit) || !hasPlateObjects || selectedSliceObjectIds.size > 0)
    && (targetMode === 'realPrinter' ? printerId.length > 0 : true)
    && !submitting

  // Show the Bambu "*" marker when the process diverges from its preset: explicit session
  // overrides, or a project profile that carries the 3MF's (typically modified) embedded config.
  const processProfileModified = Object.keys(processSettingOverrides).length > 0
    || (selectedProcessProfile != null && isProjectSlicingPreset(selectedProcessProfile))

  const buildSubmitInput = (options?: { outputFileName?: string; outputFolderId?: string | null }): SliceFileSubmitInput => ({
    slicerTargetId: selectedSlicerTargetId,
    outputFileName: (options?.outputFileName ?? suggestedOutputFileName).trim(),
    outputFolderId: options?.outputFolderId ?? null,
    // With a custom layout the edit defines the plates; honor the editor's chosen
    // plate scope (a 1-based index, or 0 for all). Without an edit, use the slim
    // dialog's plate selection.
    plate: sceneEdit ? (editorPlatePreference ?? 0) : selectedPlate,
    sceneEdit: sceneEdit ?? undefined,
    // Only meaningful alongside an edit; a plain slice bakes nothing and reads the file as it is.
    contentBase: sceneEdit ? sceneEditContentBase : undefined,
    preparedSourceId: sceneEdit ? preparedSourceId : undefined,
    selectedObjectIds: sceneEdit ? undefined : submitSelectedObjectIds,
    objectProcessOverrides: submitObjectProcessOverrides,
    // Slice-time layer G-code edits (per-plate replace semantics; only touched plates are
    // sent). With a sceneEdit the edit carries its own entries, so these are omitted.
    filamentChanges: sceneEdit ? undefined : submitFilamentChanges,
    pauses: sceneEdit ? undefined : submitPauses,
    allowNewerProjectFile: allowNewerProjectFile || undefined,
    target: targetMode === 'realPrinter'
      ? {
          mode: 'realPrinter',
          printerId,
          printerProfileId,
          plateType,
          nozzleDiameters: selectedNozzleDiameters,
          toolheads: sliceToolheads,
          processProfileId,
          processSettingOverrides: Object.keys(processSettingOverrides).length > 0 ? processSettingOverrides : undefined,
          machineSettingOverrides: Object.keys(machineSettingOverrides).length > 0 ? machineSettingOverrides : undefined,
          filamentMappings: effectiveFilamentMappings
        }
      : {
          mode: 'manualProfile',
          printerProfileId,
          printerModel: manualPrinterModel,
          plateType,
          nozzleDiameters: selectedNozzleDiameters,
          toolheads: sliceToolheads,
          processProfileId,
          processSettingOverrides: Object.keys(processSettingOverrides).length > 0 ? processSettingOverrides : undefined,
          machineSettingOverrides: Object.keys(machineSettingOverrides).length > 0 ? machineSettingOverrides : undefined,
          filamentMappings: effectiveFilamentMappings
        }
  })

  const submit = (action: SliceFileSubmitAction, options?: { outputFileName?: string; outputFolderId?: string | null }) => {
    if (!canSubmit) return
    const input = buildSubmitInput(options)
    if (input.outputFileName.length === 0) return
    onSubmit(input, action)
  }

  const handleSubmit = (event: React.FormEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!saveActionVisible) {
      submit('print')
    }
  }

  // Maps a loaded option's trayId back to its tray so the settings panel's material menu can show
  // how much that tray has left (only for RFID/Bambu spools that report it).
  const printerTrayMap = useMemo(() => buildPrinterTrayMap(selectedPrinterStatus), [selectedPrinterStatus])

  // The machine a save should leave the project defined for. Sent whenever a printer + process are
  // selected, NOT only when the model differs from the project's source. "Same printer" does not
  // mean "fully defined": a project can name `printer_model: H2D` while carrying none of H2D's
  // dual-nozzle topology, and a same-model save used to skip authoring entirely and leave it that
  // way (which is how a project reached the slicer under-defined and failed with exit 206). The
  // SERVER decides whether anything needs authoring, it checks the embedded machine for
  // completeness (`projectHasCompleteMachine`) and no-ops when the project is already complete, so
  // an unchanged printer never rewrites the user's process settings. Always a manualProfile shape;
  // printerModel resolves a real printer's model or the manual selection.
  const retargetTarget: SlicingManualProfileTarget | null = (
    printerProfileId.length > 0
    && processProfileId.length > 0
    && Boolean(targetPrinterModel)
  )
    ? {
        mode: 'manualProfile',
        printerProfileId,
        // Whether the user PICKED this preset or the cascade derived it. The server cannot tell
        // from the id alone, and rewriting a project's machine on a derived id threw away
        // hand-tuned printers on ordinary saves.
        printerProfileChosen: targetOrigins.printerProfileId === 'user',
        processProfileChosen: processProfileSelectionTouchedRef.current,
        printerModel: selectedPrinterModel,
        plateType,
        nozzleDiameters: selectedNozzleDiameters,
        toolheads: toolheadsForSave(sliceToolheads, nozzleFlows),
        processProfileId,
        processSettingOverrides: Object.keys(processSettingOverrides).length > 0 ? processSettingOverrides : undefined,
        machineSettingOverrides: Object.keys(machineSettingOverrides).length > 0 ? machineSettingOverrides : undefined,
        filamentMappings: effectiveFilamentMappings
      }
    : null

  // The shared settings surface for both the slim dialog and the 3D editor's
  // Settings tab. State stays here (single source of truth); the controller is
  // the bridge. See SliceSettingsController.
  const sliceController: SliceSettingsController = {
    // Purge volumes are project-FILE content edited (and saved) by the editor, which injects this
    // itself from the archive it holds. The prepare-print dialog has no project save to ride, so
    // it offers no button rather than an edit that would silently go nowhere.
    flushVolumes: null,
    file, resourceBasePath, flow, requiresSinglePlate, canOpenThreeDimensionalPreview, isMobileViewport,
    workspaceSlug, navigate, onClose,
    slicerTargets, selectedSlicerTargetId, setSelectedSlicerTargetId,
    projectVersionWarning: projectIsNewerThanSlicer
      ? {
          projectVersion: file.projectVersion ?? null,
          engineVersion: selectedSlicerTarget?.version ?? null,
          acknowledged: allowNewerProjectFile,
          onAcknowledgedChange: setAllowNewerProjectFile
        }
      : null,
    slicerStatus: {
      capabilitiesLoading,
      hasCapabilities: capabilities != null,
      capabilitiesError,
      configured,
      slicerRestarting: Boolean(capabilities?.configured && !capabilities.healthy),
      slicerDataReady,
      profilesError: slicingPresetsQuery.isError
        ? (slicingPresetsQuery.error instanceof Error ? slicingPresetsQuery.error.message : tr('library.slice.presets-load-failed-version'))
        : null
    },
    // The editor's carve-outs from its snapshot: a preset the user edits in the manager, and a
    // Repair the user runs from the editor's own alert, must both reach the open editor. Explicit,
    // so ambient refetches stay excluded while these still get through.
    refreshSlicingPresets,
    refreshProjectIndex,
    printers, selectedPrinter, lockedPreferredPrinter, targetMode, selectPrinter,
    selectedPrinterModel, selectPrinterModel, printerModelOptions, targetConflicts,
    selectedMachineProfile, selectableMachineProfiles, selectPrinterProfile,
    nozzleDiameter, setNozzleDiameter, nozzleDiameterOptions, materialNozzleSizes, toolheads: sliceToolheads, nozzleFlowOptions, reportedFlowExtruders, setNozzleFlow,
    plateType, setPlateType: handlePlateTypeChange, plateTypeOptions,
    plateMode, setPlateMode, sceneEdit, setSceneEdit, plateNumber, setPlateNumber, slicePlateOptions, setPreviewFileId,
    setProjectProcessSettingsReader,
    resolveConfig: resolveProcessConfig,
    currentProcessProfileId: processProfileId, replacedProcessProfileName,
    compatibleProcessProfiles, selectedProcessProfile, processProfileModified, setProcessProfileId, setProcessSettingOverrides,
    machineSettingOverrides, setMachineSettingOverrides, machineSettingOverridesKnown,
    machineOverridesSetAside,
    processProfileSelectionTouchedRef, selectedSlicerTargetIdForGuards: selectedSlicerTargetId, processSettingOverrides, setProcessSettingsDialogOpen,
    settingsSearchKey, setSettingsSearchKey,
    hasPlateObjects, selectedSliceObjectIds, plateObjects,
    onToggleSliceObject: toggleSliceObject,
    openSliceObjectSettings: (objectId, name) => setEditingSliceObject({ id: objectId, name }),
    plateGcode: file.kind === '3mf' && selectedPlate > 0 && selectedPlateOption
      ? {
          filamentChanges: plateFilamentChangeEdits[selectedPlate] ?? selectedPlateOption.filamentChanges ?? [],
          pauses: platePauseEdits[selectedPlate] ?? selectedPlateOption.pauses ?? [],
          onFilamentChangesChange: (changes) => setPlateFilamentChangeEdits((current) => ({ ...current, [selectedPlate]: changes })),
          onPausesChange: (pauses) => setPlatePauseEdits((current) => ({ ...current, [selectedPlate]: pauses })),
          filamentOptions: gcodeFilamentOptions
        }
      : null,
    perObjectSettings: selectedProcessProfile ? {
      slicerTargetId: selectedSlicerTargetId,
      processProfileId: selectedProcessProfile.id,
      sourceFileId: file.id,
      globalOverrides: processSettingOverrides,
      readProjectConfig: readLoadedProcessConfig,
      visibilityContext: processVisibilityContext,
      filamentChoices: processFilamentChoices,
      value: objectProcessOverrides,
      onChange: setObjectProcessOverrides,
      printSelection: selectedSliceObjectIds,
      onTogglePrint: toggleSliceObject
    } : null,
    projectFilaments: visibleProjectFilaments, materialOptions, loadedMaterialOptions, printerTrayMap, materialToolheadOptions,
    filamentTrackSwitchReady: selectedPrinterStatus ? isFilamentTrackSwitchReady(selectedPrinterStatus) : false,
    filamentMaterialOptionIds, filamentMaterialTypeFilters, setFilamentMaterialTypeFilters,
    filamentToolheadIds, setFilamentToolheadIds, filamentColors, setFilamentColors,
    filamentGroupingByHand, forcedToolheadId, handFilamentGroupingToSlicer, onUnprintableGroupingChange: setUnprintableGrouping,
    hotendGroupingHandedOver: bakedIndex?.filamentGroupingByHand === true && printerModelHasDirectRack(selectedPrinterModel),
    filamentSettingOverridesById, openFilamentSettings: setFilamentSettingsFilamentId,
    renderMaterialStatus,
    handleMaterialOptionChange,
    materialChangeError: materialTransactions.materialChangeError,
    desiredFilaments, retargetTarget, onAddFilament: handleAddFilament, onSyncFilaments: materialTransactions.onSyncFilaments,
    onUpsertMixedFilament: handleUpsertMixedFilament,
    fileMaterialTypes, fileMaterialOpacities,
    mixInUse,
    nextMaterialId: materialSlots.nextMaterialId,
    onReplaceWithMixedFilament: materialTransactions.onReplaceWithMixedFilament,
    onRemoveFilament: materialTransactions.onRemoveFilament, onReorderFilament: materialTransactions.onReorderFilament,
    configSnapshot, restoreConfig, materialEditListenerRef, onProjectSaved: handleProjectSaved, settingsEditListenerRef,
    // The editor resolves each slot's preset at SAVE time from this, so the saved project carries the
    // material's physics and not just its name. Omitting it is not a smaller feature, it silently
    // reverts the save to dropping those values (see `workspaceFilamentResolver.ts`).
    resolveFilamentConfig: resolveFileFilamentConfig
  }

  // The editor owns geometry; the slice is otherwise valid when printer/process/
  // filament settings are complete. (Plate/object-selection clauses are excluded:
  // the editor expresses plate scope via its own action.)
  const canSliceFromEditor = Boolean(configured)
    && slicerDataReady && !slicingPresetsQuery.isError
    && selectedSlicerTargetId.length > 0
    && printerProfileId.length > 0
    && processProfileId.length > 0
    && !printerProfileIncompatible
    && !processProfileIncompatible
    && !blockedByProjectVersion
    && selectedNozzleDiameters.length > 0
    && !missingFilamentProfile
    && !missingFilamentToolhead
    && !unprintableGrouping
    && editorBrokenMix === null
    && (targetMode === 'realPrinter' ? printerId.length > 0 : true)
    && !submitting

  // Human-readable explanation for a disabled Slice button so the editor never just greys it
  // out "for unknown reasons". See resolveSliceDisabledReason for the clause ordering.
  const sliceDisabledReason = resolveSliceDisabledReason({
    canSlice: canSliceFromEditor,
    configured: Boolean(configured),
    selectedSlicerTargetId,
    profilesError: slicingPresetsQuery.isError
      ? (slicingPresetsQuery.error instanceof Error ? slicingPresetsQuery.error.message : tr('library.slice.presets-load-failed'))
      : null,
    slicerDataReady,
    printerProfileId,
    processProfileId,
    printerProfileIncompatible,
    processProfileIncompatible,
    blockedByProjectVersion,
    nozzleDiameterCount: selectedNozzleDiameters.length,
    missingFilamentProfile,
    staleFilamentSlotNumbers: filamentMappingResult.unresolved
      .filter((slot) => slot.reason === 'staleSelection')
      .map((slot) => projectFilaments.findIndex((filament) => filament.projectFilamentId === slot.projectFilamentId) + 1),
    missingFilamentToolhead,
    unprintableGrouping,
    brokenMix: editorBrokenMix,
    targetMode,
    printerId,
    submitting
  })

  // Slice a single plate from the 3D editor without persisting a project: produces a
  // hidden gcode + slicing stats and opens the results dialog (which can save/print).
  const handleEditorSlice = async (opts: {
    plate: number
    sceneEdit: SceneEdit
    contentBase: { fileId: string; versionId?: string | null } | null
    sourceFile?: LibraryFile
    stageSnapshot: (target: SlicingTarget, slicerTargetId: string | null, signal?: AbortSignal) => Promise<string | Uint8Array | null>
    signal: AbortSignal
  }) => {
    if (!canSliceFromEditor) return
    const sourceFile = opts.sourceFile ?? file
    // Name the output from the scope actually being sliced: `suggestedOutputFileName`
    // tracks the editor's per-object plate selection (always a single plate), so a
    // whole-project slice (plate 0) would otherwise wrongly get a "Plate 1" suffix.
    const slicedPlate = opts.plate > 0 ? opts.sceneEdit.plates.find((plate) => plate.index === opts.plate) : null
    const outputFileName = buildSlicedOutputFileName(
      sourceFile.name,
      opts.plate > 0
        ? { plateName: slicedPlate?.name ?? null, plateNumber: opts.plate, plateCount: opts.sceneEdit.plates.length }
        : undefined
    )
    const frozenInput: SliceFileSubmitInput = {
      ...buildSubmitInput({ outputFileName }),
      plate: opts.plate,
      sceneEdit: opts.sceneEdit,
      // Both overridden from `opts` rather than read back from state: the setState calls above have
      // not committed yet, so `buildSubmitInput` still sees the previous edit (null on a first
      // slice). They must stay in lockstep; an edit baked against the wrong bytes is the bug.
      contentBase: opts.contentBase,
      selectedObjectIds: undefined,
      // Land the (initially hidden) gcode next to the source project, so "Save to
      // library" only has to reveal it.
      outputFolderId: sourceFile.folderId ?? null
    }
    // The scene edit already uses saved positions; translate the host's stable session ids too.
    // Keep this on frozenInput so the prepared proof and final request describe the same target.
    frozenInput.target = slicingTargetWithSavedMaterials(
      frozenInput.target,
      projectFilaments.map((filament) => filament.projectFilamentId)
    )
    // Freeze the request target BEFORE the bake. The editor owns the open bytes, but this host owns
    // the authoritative mapping/preset target; preparing from controller fragments earlier made a
    // process-only change appear in the request while the staged project kept the old process.
    const stagedFileId = await opts.stageSnapshot(
      slicingTargetSchema.parse(frozenInput.target),
      frozenInput.slicerTargetId || null,
      opts.signal
    )
    if (typeof stagedFileId !== 'string') {
      throw new Error(tr('library.slice.prepared-not-confirmed'))
    }
    opts.signal.throwIfAborted()
    const input: SliceFileSubmitInput = {
      ...frozenInput,
      sceneEdit: sceneEditForPreparedSlice(opts.sceneEdit),
      preparedSourceId: stagedFileId
    }

    setSceneEdit(opts.sceneEdit)
    setSceneEditContentBase(opts.contentBase)
    setPreparedSourceId(stagedFileId)
    setEditorPlatePreference(opts.plate)
    await onSubmit(input, 'slice', { keepDialogOpen: true, sourceFile, signal: opts.signal })
  }

  // Context handed to the 3D editor (the "full slicer"). Shared by the slim
  // dialog's "Open full editor" button and the direct-open path below.
  const editorSlotContext = {
    fileId: file.id,
    baseVersionId: versionId ?? null,
    isNewProject,
    initialImportFileId,
    // The library context the new file should default into when saved (so the save dialog can
    // browse folders and the save lands on the right bridge).
    bridgeId,
    folderId: currentFolderId,
    currentEdit: sceneEdit,
    onApply: (
      edit: SceneEdit,
      editContentBase: { fileId: string; versionId?: string | null } | null,
      stagedFileId: string | null
    ) => {
      setSceneEdit(edit)
      setSceneEditContentBase(editContentBase)
      setPreparedSourceId(stagedFileId)
    },
    onSlice: handleEditorSlice,
    onSliceInputChanged,
    canSlice: canSliceFromEditor,
    sliceDisabledReason,
    slicing: submitting && (submitAction === 'print' || submitAction === 'slice'),
    sliceConfig: sliceController,
    initialPlateIndex: Number.parseInt(plateNumber, 10),
    targetPrinterModel: editorTargetPrinterModel,
    onSavedAs,
    onClose
  }
  // Simple mode is gone for the library flow: slicing opens the full 3D editor
  // directly. The print-prep flow (a file targeted at one printer) keeps the slim
  // dialog. The editor handles its own plate loading/errors.
  const editorOnly = editorOwnsSurface

  return (
    <>
      {editorOnly ? (
        <PluginSlot name="slicing.editor" context={{ ...editorSlotContext, autoOpen: true }} />
      ) : (
      <Modal open onClose={onClose}>
        {/* The dialog is the form, so the title follows the close button directly; no gap, as the
            title and body set their own spacing. */}
        <ScrollableModalDialog component="form" onSubmit={handleSubmit} sx={{ maxWidth: 560, width: '100%', gap: 0 }}>
          <ModalClose />
          <Typography level="h4">{dialogTitle}</Typography>
          <ScrollableDialogBody sx={{ mt: 1 }}>
            <Stack spacing={1.25}>
              {dialogDescription && (
                <Typography level="body-sm" textColor="text.tertiary">
                  {dialogDescription}
                </Typography>
              )}
            {restarted && <FileReplacedAlert />}
            {/* Above the slice settings because it describes the project itself, not a setting. */}
            {needsSettingsRepair && <RepairProjectSettingsAlert reasons={file.settingsRepairReasons} unrepairableReasons={file.unrepairableSettingsRepairReasons} />}
            {sliceController.projectVersionWarning && <ProjectVersionWarningAlert {...sliceController.projectVersionWarning} />}
            {/* The panel renders its own slicer availability/loading notices. */}
            {/* Same manager the editor offers. This dialog is inside a workspace, so its
                presets are the stored ones: the reason the public editor has no button
                does not apply here, and preparing a print is exactly when someone wants
                to add or fix a process preset. */}
            <SliceSettingsPanel
              controller={sliceController}
              mode="simple"
              onManagePresets={() => setSlicingPresetsOpen(true)}
              canEditPrinterPreset
              presetSourceStatus={<PluginSlot name="slicing.presets.syncStatus" />}
            />
            {(!saveDestinationOpen || submitAction !== 'save') && submitError && <Typography level="body-sm" color="danger">{submitError}</Typography>}
          </Stack>
          </ScrollableDialogBody>
          <DialogActions sx={{ pt: 1, justifyContent: onBack ? 'space-between' : undefined }}>
            {onBack && (
              <Button
                type="button"
                variant="plain"
                color="neutral"
                startDecorator={<ArrowBackRoundedIcon />}
                onClick={onBack}
                disabled={submitting}
              >
                {tr('common.back')}
              </Button>
            )}
            <Stack direction="row" spacing={1}>
              <Button type="button" variant="plain" onClick={onClose}>{flow === 'print' ? tr('common.cancel') : tr('common.close')}</Button>
              {saveActionVisible && (
                <Button
                  type="button"
                  variant="outlined"
                  loading={submitting && submitAction === 'save'}
                  disabled={!canSubmit || submitting}
                  startDecorator={<ContentCutRoundedIcon />}
                  onClick={() => setSaveDestinationOpen(true)}
                >
                  {saveActionLabel}
                </Button>
              )}
              <Button
                type="button"
                loading={submitting && submitAction === 'print'}
                disabled={!canSubmit || submitting}
                // The print-prep flow "continues" to a follow-up step (printer selection or
                // the queue dialog), so no print icon; the direct library print keeps it.
                startDecorator={flow === 'print' ? undefined : <PrintRoundedIcon />}
                onClick={() => submit('print')}
              >
                {printActionLabel}
              </Button>
            </Stack>
          </DialogActions>
        </ScrollableModalDialog>
      </Modal>
      )}
      {/* Top level for the same reason as the settings dialogs below: it has to stack
          above this dialog rather than inside its scrolling body. */}
      <SlicingPresetsDialog open={slicingPresetsOpen} onClose={() => setSlicingPresetsOpen(false)} onPresetsChanged={refreshSlicingPresets} />
      {/* Per-object + process settings dialogs live at the top level so they stack
          above the editor in editor-only mode (and above the slim dialog otherwise). */}
      {editingSliceObject && selectedProcessProfile && (
        // Restricted per-object settings for one object of the inline Objects list (the
        // panel's gear). Baselined on the global effective config (profile + global
        // overrides) so per-object edits read and reset relative to what the object would
        // otherwise inherit: matching Bambu Studio.
        <LazyDialogBoundary name="object settings" pendingLabel={tr('library.slice.lazy.opening-object-settings')} failureTitle={tr('library.slice.lazy.failed-object-settings')} onClose={() => setEditingSliceObject(null)}>
          <ProcessSettingsDialog
            open
            onClose={() => setEditingSliceObject(null)}
            slicerTargetId={selectedSlicerTargetId}
            processProfileId={selectedProcessProfile.id}
            processProfileName={editingSliceObject.name}
            sourceFileId={file.id}
            resolveConfig={resolveFileProcessConfig}
            initialOverrides={objectProcessOverrides[String(editingSliceObject.id)] ?? EMPTY_OBJECT_OVERRIDES}
            visibilityContext={{ ...processVisibilityContext, isGlobalConfig: false }}
            allowedKeys={PER_OBJECT_PROCESS_KEYS}
            filamentChoices={processFilamentChoices}
            baseOverlay={processSettingOverrides}
            titlePrefix={tr('editor.dialogs.process-settings.object-title')}
            applyScope={editorOnly ? 'project' : 'slice'}
            onApply={(overrides) => {
              // A cleared object keeps an EXPLICIT empty entry rather than being deleted, matching
              // the editor's own per-object dialog. Only that empty entry strips the file's values:
              // the slice-time transform rewrites the objects it is GIVEN, so deleting the key meant
              // nothing was sent and "clear" silently did nothing (and came back on a plate switch,
              // when the baked seed merged underneath again).
              setObjectProcessOverrides((current) => ({ ...current, [String(editingSliceObject.id)]: overrides }))
              setEditingSliceObject(null)
            }}
          />
        </LazyDialogBoundary>
      )}
      {processSettingsDialogOpen && selectedProcessProfile && (
        <LazyDialogBoundary name="settings" pendingLabel={tr('library.slice.lazy.opening-settings')} failureTitle={tr('library.slice.lazy.failed-settings')} onClose={() => { setProcessSettingsDialogOpen(false); setSettingsSearchKey(null) }}>
          <ProcessSettingsDialog
            open={processSettingsDialogOpen}
            initialQuery={settingsSearchKey ?? undefined}
            onClose={() => { setProcessSettingsDialogOpen(false); setSettingsSearchKey(null) }}
            slicerTargetId={selectedSlicerTargetId}
            processProfileId={selectedProcessProfile.id}
            processProfileName={selectedProcessProfile.name}
            sourceFileId={file.id}
            resolveConfig={processSettingsResolver}
            initialOverrides={processSettingOverrides}
            visibilityContext={processVisibilityContext}
            profileOptions={compatibleProcessProfiles}
            filamentChoices={processFilamentChoices}
            applyScope={editorOnly ? 'project' : 'slice'}
            onPresetSaved={refreshSlicingPresets}
            // Same rule the material dialog next door uses: the workspace's own preset can be
            // updated in place, a built-in or a project-embedded one can only be saved as new.
            canUpdateProfile={(profileId) => slicingPresetProvenance(profileId) === 'workspace'}
            onProfileChange={(profileId, carryOverrides) => {
              // Snapshot pre-edit state for the editor's undo/dirty (no-op in the simple slice path).
              settingsEditListenerRef.current?.()
              processProfileSelectionTouchedRef.current = true
              setProcessProfileId(profileId)
              setProcessSettingOverrides(carryOverrides)
            }}
            onApply={(overrides) => {
              settingsEditListenerRef.current?.()
              setProcessSettingOverrides(overrides)
            }}
          />
        </LazyDialogBoundary>
      )}
      {filamentSettingsFilamentId != null && (() => {
        const pickedOption = materialOptions.find((entry) => entry.id === filamentMaterialOptionIds[filamentSettingsFilamentId])
        const option = materialNozzleSizes?.sizedOption(filamentSettingsFilamentId, pickedOption) ?? pickedOption
        // Resolve the material's slicing-profile id (see the tune button in SliceSettingsPanel).
        const profileId = option?.profileId
          ?? (option?.id.startsWith('profile:') ? option.id.slice('profile:'.length) : null)
        if (!profileId) return null
        // Bambu system presets are read-only; only a workspace custom preset can be updated in place.
        const canEditOriginal = !profileId.startsWith('builtin:') && !profileId.startsWith('project:')
        return (
          <LazyDialogBoundary name="settings" pendingLabel={tr('library.slice.lazy.opening-settings')} failureTitle={tr('library.slice.lazy.failed-settings')} onClose={() => { setFilamentSettingsFilamentId(null); setSettingsSearchKey(null) }}>
            <FilamentSettingsDialog
              open
              initialQuery={settingsSearchKey ?? undefined}
              onClose={() => { setFilamentSettingsFilamentId(null); setSettingsSearchKey(null) }}
              slicerTargetId={selectedSlicerTargetId}
              filamentProfileId={profileId}
              filamentProfileName={option?.presetLabel ?? option?.material ?? option?.label ?? tr('library.materials.material-numbered', { number: filamentSettingsFilamentId })}
              filamentPresetFullName={option?.profileId ? option.material : null}
              printerModel={targetMode === 'manualProfile' ? manualPrinterModel : selectedPrinter?.model}
              printerProfileId={printerProfileId}
              printerSettingOverrides={machineSettingOverrides}
              sourceFileId={file.id}
              resolveConfig={resolveFileFilamentConfig}
              projectFilamentId={filamentSettingsFilamentId}
              initialOverrides={filamentSettingOverridesById[filamentSettingsFilamentId] ?? {}}
              onPresetSaved={refreshSlicingPresets}
              canEditOriginal={canEditOriginal}
              applyScope={editorOnly ? 'project' : 'slice'}
              onApply={(overrides) => {
                materialEditListenerRef.current?.()
                setFilamentSettingOverridesById((prev) => {
                  const next = { ...prev }
                  if (Object.keys(overrides).length === 0) delete next[filamentSettingsFilamentId]
                  else next[filamentSettingsFilamentId] = overrides
                  return next
                })
              }}
            />
          </LazyDialogBoundary>
        )
      })()}
      {saveActionVisible && saveDestinationOpen && (
        <LibraryDestinationDialog
          title={tr('library.slice.save-sliced-file')}
          description={tr('library.slice.save-sliced-file-description')}
          showFiles
          fileNameField={{
            label: tr('library.slice.file-name'),
            initialValue: suggestedOutputFileName,
            extension: '.gcode.3mf'
          }}
          initialFolderId={currentFolderId}
          folders={folders}
          bridgeId={bridgeId}
          bridgeName={bridgeName}
          showRoot={showRoot}
          dialogWidth={720}
          submitting={submitting && submitAction === 'save'}
          error={submitAction === 'save' ? submitError : null}
          confirmStartDecorator={<ContentCutRoundedIcon />}
          confirmActionLabel={({ outputFolderId, rootDestinationLabel }) => outputFolderId ? tr('library.slice.save-here') : tr('library.slice.save-to-root', { destination: rootDestinationLabel })}
          onClose={() => setSaveDestinationOpen(false)}
          onSubmit={({ outputFileName, outputFolderId }) => submit('save', { outputFileName: outputFileName ?? suggestedOutputFileName, outputFolderId })}
        />
      )}
      <PluginSlot
        name="library.overlays"
        context={{ previewFileId, previewPlateIndex: Number.parseInt(plateNumber, 10), onPreviewClose: () => setPreviewFileId(null) }}
      />
    </>
  )
}

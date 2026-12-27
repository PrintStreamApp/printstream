/**
 * Mounts `EditorView` for an open local project, wiring the local seams plus the local slice-settings
 * controller. Kept separate from {@link LocalProjectEditor} so the controller's hooks (catalogue
 * queries, settings state) run only while a project is actually open, a hook cannot be called
 * conditionally, so the "no project yet" branch must not host it.
 *
 * Slicing uses the anonymous ephemeral queue. It uploads only the browser-authored, engine-ready
 * project after an explicit click and exposes no printer, bridge, library, history, or dispatch seam.
 * Everything else, arrange, transform, materials, process presets, plate/nozzle/model, works
 * against the settings sidebar the controller feeds. The import seam differs in ONE way here: the
 * local store has no library to import from, which `EditorView` reads off the store; formats are
 * the same on both hosts. Materials are derived by `EditorView` from the controller (no separate
 * `materials` prop), so a material pick or recolour in the sidebar updates the 3D view live.
 *
 * This host renders the three surfaces that have no still-mounted slice dialog to render them from:
 * the global process tune dialog, the per-material tune dialog, and the slicing-preset manager. The
 * manager is the BROWSER-STORAGE one: the workspace manager's every request needs a workspace, so
 * handing the editor that one is what made "Manage" report a permission error here.
 */
import { PUBLIC_RETARGET_RESOLVERS } from './lib/browserMachineRetarget'
import { lazy, useCallback, useMemo, useRef, useState } from 'react'
import { Box } from '@mui/joy'
import { readProcessVariantLayoutFromJson } from '@printstream/shared'
import EditorView from './EditorView'
import { slicingTargetWithSavedMaterials } from '../../lib/slicingTargetMaterials'
import { useMobileViewport } from '../../components/useMobileViewport'
import { LazyDialogBoundary } from '../../components/LazyDialogBoundary'
import { createLocalProjectSource } from './lib/editorProjectSource'
import { createLocalSaveTarget } from './lib/localSaveTarget'
import type { LocalImportStore } from './lib/localImportStore'
import type { ClientThreeMfProject } from './lib/clientThreeMfProject'
import type { LocalProjectFile } from './lib/localProjectFile'
import { useLocalSliceSettingsController } from './useLocalSliceSettingsController'
import { PublicSlicingDialog } from './PublicSlicingDialog'
import { submitPublicSlice, type PublicSlicingSession } from './lib/publicSlicingClient'
import { usePromptDialog } from '../../components/PromptDialogProvider'
import { hasPostProcessingScripts, hasPostProcessingValue } from './lib/projectScriptSafety'
import { useTr } from '../../localization/i18n'

// Global process + per-material "tune" dialogs. The library host renders these from its
// still-mounted slice dialog; a workspace-less host has no such wrapper, so it renders them here,
// wired to the local controller + anonymous resolvers. (Per-object process dialogs are rendered by
// EditorView itself.)
const ProcessSettingsDialog = lazy(() => import('../../components/ProcessSettingsDialog'))
const FilamentSettingsDialog = lazy(() => import('../../components/library/FilamentSettingsDialog'))
// The preset manager stores into this browser, never a workspace. Lazy for the same reason the
// tune dialogs are: it is opened rarely and pulls in the upload/parse path.
const LocalSlicingPresetsDialog = lazy(() => import('./LocalSlicingPresetsDialog'))

export interface LocalEditorSurfaceProps {
  project: ClientThreeMfProject
  projectFile: LocalProjectFile | null
  importStore: LocalImportStore
  /** Live handle to the current archive bytes (the bake copies through un-rewritten entries). */
  archiveRef: () => ClientThreeMfProject['archive'] | null
  onProjectFileChanged: (file: LocalProjectFile | null) => void
  onClose: () => void
}

export function LocalEditorSurface({ project, projectFile, importStore, archiveRef, onProjectFileChanged, onClose }: LocalEditorSurfaceProps) {
  const { tr } = useTr()
  const isMobileViewport = useMobileViewport()
  const { confirm } = usePromptDialog()
  const projectSource = useMemo(() => createLocalProjectSource(project), [project])
  const {
    controller,
    slicingAvailable,
    slicingReady,
    sliceDisabledReason,
    targetPrinterModel,
    resolveProcessConfig,
    resolveFilamentConfig,
    installedFilamentPresets,
    processSettingsDialogOpen,
    processFilamentChoices,
    filamentSettingsFilamentId,
    setFilamentSettingsFilamentId,
    setFilamentSettingOverridesById,
  } = useLocalSliceSettingsController({ project, isMobileViewport, onClose })
  const [publicSliceSession, setPublicSliceSession] = useState<PublicSlicingSession | null>(null)
  const [submittingPublicSlice, setSubmittingPublicSlice] = useState(false)

  const slicePublicProject = useCallback(async (options: Parameters<NonNullable<React.ComponentProps<typeof EditorView>['onSlice']>>[0]) => {
    const target = controller.retargetTarget
    if (!target || !slicingAvailable || !slicingReady) return
    const carriesHostScripts = hasPostProcessingScripts(project.archive.indexEntries().projectSettingsJson)
      || hasPostProcessingValue(target.processSettingOverrides?.post_process)
    if (carriesHostScripts) {
      const accepted = await confirm({
        title: tr('editor.dialogs.local-project.scripts-title'),
        description: tr('editor.dialogs.local-project.scripts-description'),
        confirmLabel: tr('editor.dialogs.local-project.scripts-confirm'),
        color: 'warning'
      })
      if (!accepted) return
    }
    const { post_process: _removedHostScripts, ...safeProcessOverrides } = target.processSettingOverrides ?? {}
    const safeTarget = slicingTargetWithSavedMaterials({
      ...target,
      processSettingOverrides: Object.keys(safeProcessOverrides).length > 0 ? safeProcessOverrides : undefined
    }, controller.projectFilaments.map((filament) => filament.projectFilamentId))
    setSubmittingPublicSlice(true)
    try {
      const prepared = await options.stageSnapshot(safeTarget, controller.selectedSlicerTargetId, options.signal)
      if (!(prepared instanceof Uint8Array)) {
        throw new Error(tr('editor.dialogs.local-project.prepare-failed'))
      }
      const session = await submitPublicSlice(
        prepared,
        project.fileName,
        {
          preparedProject: { contractVersion: 1 },
          // The overrides describe the opened project's nozzle columns, not the target's.
          processOverridesLayout: readProcessVariantLayoutFromJson(project.archive.indexEntries().projectSettingsJson),
          slicerTargetId: controller.selectedSlicerTargetId || undefined,
          target: safeTarget,
          plate: options.plate,
          allowNewerProjectFile: controller.projectVersionWarning?.acknowledged || undefined
        },
        options.signal,
        () => undefined,
        setPublicSliceSession
      )
      setPublicSliceSession(session)
    } finally {
      setSubmittingPublicSlice(false)
    }
  }, [confirm, controller, project.archive, project.fileName, slicingAvailable, slicingReady, tr])

  // Read through a ref so the catalogue settling does not rebuild the save target (which would
  // otherwise be a new object on every catalogue update, for a value only a save ever reads).
  const filamentPresetsRef = useRef(installedFilamentPresets)
  filamentPresetsRef.current = installedFilamentPresets
  const saveTarget = useMemo(
    () => createLocalSaveTarget({
      resolveProcessConfig,
      archive: archiveRef,
      importStore,
      projectFile: () => projectFile,
      onProjectFileChanged,
      filamentPresets: () => filamentPresetsRef.current
    }),
    [resolveProcessConfig, archiveRef, importStore, projectFile, onProjectFileChanged]
  )

  const presetManager = useCallback(
    (managerProps: { open: boolean; onClose: () => void }) => {
      // Only mount (and thus fetch the chunk) once the manager has been asked for. `EditorView`
      // calls this render prop unconditionally, so without the gate `React.lazy` fetched the dialog
      // on every editor open and painted its "Opening presets…" shell over a project nobody had
      // asked to leave. Worse on failure: `LazyDialogFailureNotice` renders an OPEN modal whose only
      // exit is `onClose`, and here that just re-clears a flag already false, so the boundary never
      // unmounts and the notice cannot be dismissed at all. Every other boundary in this file, and
      // `PreviewOverlay`, gate the same way.
      if (!managerProps.open) return null
      return (
        <LazyDialogBoundary name="local presets" pendingLabel={tr('editor.dialogs.local-project.lazy-opening-presets')} failureTitle={tr('editor.dialogs.local-project.lazy-failed-presets')} onClose={managerProps.onClose}>
          <LocalSlicingPresetsDialog {...managerProps} />
        </LazyDialogBoundary>
      )
    },
    [tr]
  )

  return (
    <Box sx={{ height: '100%', minHeight: 0 }}>
      <EditorView
        baseFileId={null}
        projectSource={projectSource}
        importStore={importStore}
        saveTarget={saveTarget}
        sliceConfig={controller}
        canSlice={slicingAvailable && slicingReady}
        sliceDisabledReason={!slicingAvailable ? tr('editor.dialogs.local-project.slicing-unavailable') : sliceDisabledReason ?? undefined}
        slicing={submittingPublicSlice}
        onSlice={slicePublicProject}
        // Drives the bed + zones and follows a model switch, exactly as the library host does; and
        // fetch the plate mesh from the anonymous catalogue so it loads with no workspace.
        targetPrinterModel={targetPrinterModel}
        bedModelPath="/api/public/slicing/bed-model"
        flushDataPath="/api/public/slicing/flush-data"
        flushCalibrationPath="/api/public/slicing/flush-calibration"
        resolveProcessConfig={resolveProcessConfig}
        resolveFilamentConfig={resolveFilamentConfig}
        // Straight off the in-tab parse: this host has no library DTO to read them from, and the
        // reasons are a pure function of the project's settings. Without them a file opened from
        // disk showed no warning at all, even though `filamentPhysics` is precisely the defect this
        // host CAN fix, its save resolves presets and writes the values back.
        repairReasons={project.index.settingsRepairReasons}
        presetManager={presetManager}
        hosting="page"
        onClose={onClose}
      />
      {publicSliceSession && (
        <PublicSlicingDialog
          session={publicSliceSession}
          onSessionChange={setPublicSliceSession}
          onClose={() => setPublicSliceSession(null)}
        />
      )}
      {processSettingsDialogOpen && controller.selectedProcessProfile && (
        <LazyDialogBoundary name="settings" pendingLabel={tr('library.slice.lazy.opening-settings')} failureTitle={tr('library.slice.lazy.failed-settings')} onClose={() => { controller.setProcessSettingsDialogOpen(false); controller.setSettingsSearchKey(null) }}>
          <ProcessSettingsDialog
            open
            initialQuery={controller.settingsSearchKey ?? undefined}
            onClose={() => { controller.setProcessSettingsDialogOpen(false); controller.setSettingsSearchKey(null) }}
            slicerTargetId={controller.selectedSlicerTargetId}
            processProfileId={controller.selectedProcessProfile.id}
            processProfileName={controller.selectedProcessProfile.name}
            // Project presets resolve from the in-tab 3MF via resolveConfig, so no server file id.
            sourceFileId={null}
            initialOverrides={controller.processSettingOverrides}
            visibilityContext={{
              printerModel: controller.selectedPrinterModel,
              engineVersion: controller.slicerTargets.find((target) => target.id === controller.selectedSlicerTargetId)?.version,
              nozzleDiameter: controller.nozzleDiameter,
              mixesNozzleSizes: controller.materialNozzleSizes?.isMixed ?? false
            }}
            profileOptions={controller.compatibleProcessProfiles}
            filamentChoices={processFilamentChoices}
            applyScope="project"
            resolveConfig={resolveProcessConfig}
            onProfileChange={(profileId, carryOverrides) => {
              controller.settingsEditListenerRef.current?.()
              controller.processProfileSelectionTouchedRef.current = true
              controller.setProcessProfileId(profileId)
              controller.setProcessSettingOverrides(carryOverrides)
            }}
            onApply={(overrides) => {
              controller.settingsEditListenerRef.current?.()
              controller.setProcessSettingOverrides(overrides)
            }}
          />
        </LazyDialogBoundary>
      )}
      {filamentSettingsFilamentId != null && (() => {
        const pickedOption = controller.materialOptions.find(
          (entry) => entry.id === controller.filamentMaterialOptionIds[filamentSettingsFilamentId]
        )
        const option = controller.materialNozzleSizes?.sizedOption(filamentSettingsFilamentId, pickedOption) ?? pickedOption
        // Resolve the material's slicing-preset id the same way the tune button does: see the
        // button in SliceSettingsPanel. No id means nothing to base an edit on.
        const profileId = option?.profileId
          ?? (option?.id.startsWith('profile:') ? option.id.slice('profile:'.length) : null)
        if (!profileId) return null
        return (
          <LazyDialogBoundary name="settings" pendingLabel={tr('library.slice.lazy.opening-settings')} failureTitle={tr('library.slice.lazy.failed-settings')} onClose={() => { setFilamentSettingsFilamentId(null); controller.setSettingsSearchKey(null) }}>
            <FilamentSettingsDialog
              open
              initialQuery={controller.settingsSearchKey ?? undefined}
              onClose={() => { setFilamentSettingsFilamentId(null); controller.setSettingsSearchKey(null) }}
              slicerTargetId={controller.selectedSlicerTargetId}
              filamentProfileId={profileId}
              filamentProfileName={option?.presetLabel ?? option?.material ?? option?.label ?? tr('editor.plate.material-number', { id: filamentSettingsFilamentId })}
              filamentPresetFullName={option?.profileId ? option.material : null}
              printerModel={controller.selectedPrinterModel}
              printerProfileId={controller.selectedMachineProfile?.id ?? null}
              printerSettingOverrides={controller.machineSettingOverrides}
              resolvePrinter={PUBLIC_RETARGET_RESOLVERS.machine}
              // Project filaments resolve from the in-tab 3MF via resolveConfig, so no server file id.
              sourceFileId={null}
              projectFilamentId={filamentSettingsFilamentId}
              initialOverrides={controller.filamentSettingOverridesById[filamentSettingsFilamentId] ?? {}}
              // No "Update preset": saving one needs a workspace to store it in. A built-in stays
              // read-only here exactly as it is signed in.
              applyScope="project"
              resolveConfig={resolveFilamentConfig}
              onApply={(overrides) => {
                controller.materialEditListenerRef.current?.()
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
    </Box>
  )
}

export default LocalEditorSurface

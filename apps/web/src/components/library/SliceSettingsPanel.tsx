/**
 * Shared slice-settings surface extracted from `pages/LibraryView.tsx`.
 *
 * Owns the `SliceSettingsPanel` (the slicer/printer/plate/process/materials
 * controls) plus the `SliceSettingsController` and `SliceConfigSnapshot`
 * contracts that bridge `SliceFileModal`'s state into it, so the SAME panel
 * renders both in the slim slice dialog (`mode='simple'`) and inside the model
 * studio's 3D editor (`mode='editor'`). Each material renders as one compact
 * swatch row (number + preset/colour name, plus the nozzle picker) whose click is
 * owned by `MaterialSwatchButton`: the printer's loaded materials when one is
 * targeted, otherwise the expanded type/preset/color inputs in
 * `MaterialEditDialog`. State stays owned by the caller; only values/setters flow
 * through the controller.
 */
import type { MaterialNozzleSizes } from '../../lib/mixedNozzleSizes'
import { MaterialNozzleSizeSelect } from './MaterialNozzleSizeSelect'
import { ProcessPresetPicker } from './ProcessPresetPicker'
import { memo } from 'react'
import type React from 'react'
import type { ReactNode } from 'react'
import { lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { RemoveMaterialDialog } from './RemoveMaterialDialog'
import {
  Alert, Badge, Box, Button, ButtonGroup, Chip, CircularProgress, Dropdown, FormControl, FormHelperText, FormLabel, IconButton, Input,
  Link, List, ListItem, Menu, MenuButton, Option, Select, Sheet, Stack, Switch, Tooltip, Typography
} from '@mui/joy'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import InventoryRoundedIcon from '@mui/icons-material/Inventory2Rounded'
import { Printer3dRoundedIcon } from '../Printer3dRoundedIcon'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import OpacityRoundedIcon from '@mui/icons-material/OpacityRounded'
import GradientRoundedIcon from '@mui/icons-material/GradientRounded'
import SyncRoundedIcon from '@mui/icons-material/SyncRounded'
import AccountTreeRoundedIcon from '@mui/icons-material/AccountTreeRounded'
import DragIndicatorRoundedIcon from '@mui/icons-material/DragIndicatorRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import RestoreRoundedIcon from '@mui/icons-material/RestoreRounded'
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import type {
  LibraryFile,
  FlushCalibrationVerdict,
  PrinterNozzleFlow,
  Printer,
  ProjectFlushContext,
  SceneEdit,
  SceneEditFilament,
  SceneEditFlushVolumes,
  SlicingCapabilities,
  SlicingManualProfileTarget,
  SlicingPresetSummary,
  ThreeMfIndex
} from '@printstream/shared'
import { type ProcessConfig, type ProcessVisibilityContext, calcFlushVolumeFromColor, canonicalBambuModelKey, formatNozzleDiameterLabel, isProcessOptionVisibleInMode, machineSettingsCatalog, MAX_MIXED_FILAMENTS, MAX_PHYSICAL_FILAMENTS, suggestProjectFlushVolumes } from '@printstream/shared'
import { useNavigate } from 'react-router-dom'
import { prioritizeLoadedMaterialOptionsForFilament } from '../../lib/sliceLoadedMaterialOptions'
import type { PrinterTrayOption } from '../../lib/libraryViewHelpers'
import { hotendsDecideNozzleFlow, nozzleFlowFields, type MachineNozzleFlowOptions } from '../../lib/nozzleFlowOptions'
import { NozzleFlowSelect } from './NozzleFlowSelect'
import { filamentColorDisplayName, resolveProjectFilamentColorName } from '../../lib/filamentColor'
import {
  buildSliceDialogProjectFilaments,
  buildSliceDialogToolheads,
  buildSliceToolheadId,
  resolveMaterialToolheadId,
  plateTypeDisplayLabel,
  plateTypeRejectedWarning,
  formatPrinterModelLabel,
  groupSliceMaterialOptionsByGroup,
  narrowMaterialOptions,
  normalizeSliceFilamentColor,
  resolveMaterialTypeOptions,
  resolveSliceDialogTargetPrinterModel,
  type SliceMaterialOption
} from '../../lib/slicingPresetMatching'
import type { MachineTargetConflict, MachineTargetIntent } from '../../lib/machineTargetResolution'
import { AddMaterialDialog } from './AddMaterialDialog'
import { PrinterPickerDialog } from '../PrinterPickerDialog'
import { LazyDialogBoundary } from '../LazyDialogBoundary'

// Code-split: the machine settings catalog is large and only loads when the gear is used.
const MachineSettingsDialog = lazy(() => import('../settings/MachineSettingsDialog'))
// Code-split for the same reason, and it is the heaviest of the four: `settingsSearch.ts` imports
// ALL THREE generated catalogs at module scope and builds its 442-entry index at import time, so
// a static import puts the whole catalogue in the eagerly loaded panel chunk (this panel mounts on
// every slice dialog and in both editor hosts, including the public one) for a dialog most sessions
// never open.
const SettingsSearchDialog = lazy(() => import('../settings/SettingsSearchDialog'))
import type { AddedMaterialChoice, MaterialSyncEntry, MixedMaterialChoice, SessionFilamentSlot } from './useMaterialSlots'
import { machineOverridesSetAsideWarning, machineTargetConflictWarnings } from '../../lib/machineSwitchWarnings'
import { MaterialEditDialog } from './MaterialEditDialog'
import { MaterialSwatchButton } from './MaterialSwatchButton'
import { LoadedMaterialMenuItems } from './LoadedMaterialMenuItems'
import { SlicingPresetAutocomplete } from './SlicingPresetAutocomplete'
import { SettingsTuneButton } from '../SettingsTuneButton'
import type { SettingsCatalogKind } from '../settings/settingsSearch'
import { PlateFilamentChangesSection, PlatePausesSection, type FilamentOption } from './PlateGcodeSections'
import { StickySectionHeader } from './StickySectionHeader'
import type { EmbeddedProjectPreset } from '@printstream/shared/three-mf'
import type { SettingFilamentChoice } from '../settings/SettingValueField'
import { ProjectPresetsDialog } from './ProjectPresetsDialog'
import { FlushVolumesDialog } from './FlushVolumesDialog'
import { FilamentGroupingDialog } from './FilamentGroupingDialog'
import { useGroupingFilamentConfigs, type GroupingFilament } from './useGroupingFilamentConfigs'
import { findUnprintableGrouping, type GroupingToolhead } from '../../lib/filamentGroupingRules'
import type { FlushGridFilament } from './FlushVolumesGrid'
import type { FlushDatasets } from '../../lib/flushVolumesModel'
import { useFilamentChangedCount, useProcessChangedCount } from './useBakedPresetChanges'
import type { ProcessConfigResolver } from '../ProcessSettingsDialog'
import type { FilamentConfigResolver } from './FilamentSettingsDialog'
import { LibraryPlateCardPicker } from '../LibraryPlateSelect'
import { useEffectiveSlicerDeveloperMode } from '../../lib/slicerDeveloperMode'
import { useSingleListReorderDrag } from '../../hooks/useListReorderDrag'
import { ListReorderCaret } from '../ListReorderCaret'
import { SyncAmsDialog } from './SyncAmsDialog'
import { productOf, type MappableMaterial } from './amsMaterialMapping'
import { MixedFilamentDialog } from './MixedFilamentDialog'
import { buildMixedFilamentComponentOptions, findBrokenMixes, mixStopsSlice, NO_MIX_IN_USE, type BrokenMix, type IsMixInUse } from './mixedMaterialOptions'
import { describeMixProblem, mixMaterialType, type MixedFilamentComponentOption } from '../../lib/mixedFilamentDraft'
import { findPalettePreset } from '../../lib/paletteKit'
import { tr, useTr } from '../../localization/i18n'

/** A translator, as `useTr` returns, for helpers called from the panel's render. */

/** The nozzle size menu's entry for choosing a size per material instead. */
const MIXED_NOZZLE_SIZES = 'mixed'

/**
 * What a mix is called in the list: the material type of its parts. The name stored with a mix
 * differs between one just made (its type) and one read from a file (its preset).
 */
function mixTypeLabel(componentIds: readonly number[], materials: readonly MixedFilamentComponentOption[]): string | undefined {
  return mixMaterialType(materials.filter((material) => componentIds.includes(material.id)))
}
const NO_REPORTED_FLOWS: readonly number[] = []

/**
 * Stateful bridge from `SliceFileModal` to the shared `SliceSettingsPanel`.
 *
 * The slice form's state stays owned by `SliceFileModal` (single source of
 * truth); this object exposes the values/setters/derived lists the settings UI
 * reads so the SAME panel can render both in the slim slicing dialog and inside
 * the 3D editor's "Settings" tab without duplicating controls. Module-scope
 * helpers/autocompletes used by the panel stay referenced directly (the panel
 * lives in this module), so only stateful values flow through here.
 */
export interface SliceSettingsController {
  file: LibraryFile
  resourceBasePath: string
  flow: 'library' | 'print'
  requiresSinglePlate: boolean
  canOpenThreeDimensionalPreview: boolean
  isMobileViewport: boolean
  workspaceSlug: string | undefined
  navigate: ReturnType<typeof useNavigate>
  onClose: () => void
  // Slicer
  slicerTargets: SlicingCapabilities['targets']
  selectedSlicerTargetId: string
  setSelectedSlicerTargetId: React.Dispatch<React.SetStateAction<string>>
  /**
   * Set when the project was saved by a NEWER Bambu Studio than the selected engine, which
   * BambuStudio refuses to open outright (exit 232). NOT rendered by this panel: the sidebar is
   * too narrow for the warning + "slice it anyway" acknowledgement, so each host places it wide:
   * the plain slice dialog in its body, the editor as a banner under its title (the same spot as
   * the settings-repair notice). It rides the controller so the editor can reach it at all;
   * without that the editor showed only the disabled-reason tooltip, a dead end.
   */
  projectVersionWarning: {
    projectVersion: string | null
    engineVersion: string | null
    acknowledged: boolean
    onAcknowledgedChange: (next: boolean) => void
  } | null
  /** Slicer availability/loading state, surfaced as notices in the settings panel. */
  slicerStatus: {
    capabilitiesLoading: boolean
    hasCapabilities: boolean
    capabilitiesError: string | null
    configured: boolean
    /** Slicer is installed but not currently healthy (e.g. restarting): show a wait, not an error. */
    slicerRestarting: boolean
    slicerDataReady: boolean
    profilesError: string | null
  }
  // Printer
  printers: Printer[]
  selectedPrinter: Printer | null
  lockedPreferredPrinter: Printer | null
  targetMode: 'realPrinter' | 'manualProfile'
  /**
   * Pick (or clear) the real printer to target. ONE action rather than the underlying
   * `printerId` + `targetMode` setters so a single user gesture stays a single undoable
   * step in the editor, two wrapped setters would push two history frames and take two
   * Ctrl+Z to reverse. Same reason {@link selectPrinterModel} exists.
   */
  selectPrinter: (printer: Printer | null) => void
  selectedPrinterModel: string
  /**
   * Pick the manual printer model. Records it as the user's INTENT, which is what stops the
   * derived target from steering it back: part of the same gesture, so it must not be a
   * separate call the editor's undo wrapper cannot see.
   */
  selectPrinterModel: (model: string) => void
  printerModelOptions: string[]
  /**
   * Picks the current target cannot represent (e.g. a plate this machine does not offer). Rendered
   * as a notice rather than applied silently: the pick is still recorded, so it comes back if the
   * user switches to a machine that offers it. See `lib/machineTargetResolution.ts`.
   */
  targetConflicts?: MachineTargetConflict[]
  /**
   * The resolved machine preset behind the current target. Exposed so consumers can read its
   * declared limits (e.g. the layer-height envelope a machine switch warns against) rather than
   * re-resolving the catalogue themselves.
   */
  selectedMachineProfile: SlicingPresetSummary | null
  /**
   * The machine presets the current model + nozzle can actually use, i.e. what the Preset picker
   * offers. Already filtered and already the set the resolver chooses from, so a pick made here
   * can never name a machine the rest of the target contradicts.
   */
  selectableMachineProfiles: SlicingPresetSummary[]
  /**
   * Override the machine preset the cascade resolved to. One gesture, for the same undo reason as
   * {@link selectPrinterModel}.
   */
  selectPrinterProfile: (profileId: string) => void
  nozzleDiameter: string
  setNozzleDiameter: React.Dispatch<React.SetStateAction<string>>
  nozzleDiameterOptions: string[]
  /** The nozzle size per material; null or absent when this printer or engine cannot mix sizes. */
  materialNozzleSizes?: MaterialNozzleSizes | null
  /** The toolheads being sliced for, with the flow each one is sliced at. */
  toolheads: ReturnType<typeof buildSliceDialogToolheads>
  /** The flows each nozzle of the chosen printer preset is made in; undefined when no preset says. */
  nozzleFlowOptions?: MachineNozzleFlowOptions
  /** The extruders whose fitted flow the printer reports, so there is none to pick for them. */
  reportedFlowExtruders?: readonly number[]
  setNozzleFlow: (extruderId: number, flow: PrinterNozzleFlow) => void
  plateType: string
  setPlateType: React.Dispatch<React.SetStateAction<string>>
  plateTypeOptions: string[]
  // Plate (slim mode only)
  plateMode: 'all' | 'single'
  setPlateMode: React.Dispatch<React.SetStateAction<'all' | 'single'>>
  sceneEdit: SceneEdit | null
  setSceneEdit: React.Dispatch<React.SetStateAction<SceneEdit | null>>
  plateNumber: string
  setPlateNumber: React.Dispatch<React.SetStateAction<string>>
  slicePlateOptions: ThreeMfIndex['plates']
  setPreviewFileId: React.Dispatch<React.SetStateAction<string | null>>
  // Process
  /**
   * Refresh the host's slicer catalogue after a preset save or after closing the manager.
   * The editor holds a snapshot against ambient updates; workspace hosts wait for fresh data
   * before adopting it, while browser-only hosts re-read local storage synchronously.
   */
  refreshSlicingPresets?: () => void | Promise<void>
  /**
   * Re-take the host's snapshot of the parsed 3MF index. Called after a Repair, which rewrites the
   * project's settings from inside the editor; ordinary library invalidations must NOT call it.
   */
  refreshProjectIndex?: () => void
  /** Editor registers its pinned archive reader; the host uses it for all project process lookups. */
  setProjectProcessSettingsReader?: (reader: (() => Promise<string | null>) | null) => void
  compatibleProcessProfiles: SlicingPresetSummary[]
  selectedProcessProfile: SlicingPresetSummary | null
  currentProcessProfileId?: string
  /** The preset the selected one replaced when the printer or nozzle changed, or null. */
  replacedProcessProfileName?: string | null
  processProfileModified: boolean
  setProcessProfileId: React.Dispatch<React.SetStateAction<string>>
  setProcessSettingOverrides: React.Dispatch<React.SetStateAction<Record<string, string | string[]>>>
  processProfileSelectionTouchedRef: React.MutableRefObject<boolean>
  selectedSlicerTargetIdForGuards: string
  processSettingOverrides: Record<string, string | string[]>
  setProcessSettingsDialogOpen: React.Dispatch<React.SetStateAction<boolean>>
  /**
   * The setting key the cross-catalog search picked, seeded into whichever catalog dialog opens
   * next as its search text. Lives on the controller rather than in this panel because the process
   * and filament dialogs are mounted by the HOST while the printer one is mounted here, so the
   * panel cannot hand the key to two of the three itself. Null when the search is not driving.
   */
  settingsSearchKey: string | null
  setSettingsSearchKey: React.Dispatch<React.SetStateAction<string | null>>
  /**
   * The project's OWN machine settings, as a diff against the resolved printer preset: a printer
   * modified for this project only, without minting a global preset. The machine counterpart to
   * {@link processSettingOverrides}, and applied the same way, after the machine step so it lands
   * on top of the preset rather than under it.
   */
  machineSettingOverrides: Record<string, string | string[]>
  setMachineSettingOverrides: React.Dispatch<React.SetStateAction<Record<string, string | string[]>>>
  /**
   * Whether {@link machineSettingOverrides} reflects what the OPEN FILE records, as opposed to
   * simply not having been loaded yet.
   *
   * The save reads an empty map as "reset every printer override", so it must be able to tell that
   * apart from "the re-hydration lookup has not answered". False while it is in flight, when it
   * failed, and on a host with no file to read.
   */
  machineSettingOverridesKnown: boolean
  /**
   * Printer-setting changes held for a DIFFERENT printer preset, and therefore not applied (see
   * `lib/machineSettingOverrideScope.ts`). Drives the notice that says so. Null when none.
   */
  machineOverridesSetAside: { keyCount: number; presetName: string | null } | null
  hasPlateObjects: boolean
  selectedSliceObjectIds: Set<number>
  plateObjects: Array<{ id: number; name: string }>
  /** Toggle whether a plate object is included in the slice/print (independent of a process profile). */
  onToggleSliceObject: (objectId: number) => void
  /** Open the restricted per-object process-settings dialog for one plate object (simple mode). */
  openSliceObjectSettings: (objectId: number, name: string) => void
  /**
   * Per-plate layer G-code editing for the targeted plate (simple mode): effective filament
   * changes + pauses (session edit over the file's baked entries) and their setters. Null when
   * no single plate is targeted (all-plates mode has no one plate to edit) or the file has none.
   */
  plateGcode: {
    filamentChanges: Array<{ z: number; filamentId: number }>
    pauses: Array<{ z: number }>
    onFilamentChangesChange: (changes: Array<{ z: number; filamentId: number }>) => void
    onPausesChange: (pauses: Array<{ z: number }>) => void
    filamentOptions: FilamentOption[]
  } | null
  /**
   * Everything the editor sidebar needs to render per-object print toggles and
   * process overrides inline (no separate dialog). Null when no process profile is
   * selected yet. `value`/`globalOverrides` use the raw override-map shape.
   */
  perObjectSettings: {
    slicerTargetId: string
    processProfileId: string
    sourceFileId: string | null
    globalOverrides: Record<string, string | string[]>
    /** The process the project prints with, before `globalOverrides`; undefined until it is loaded. */
    readProjectConfig?: () => ProcessConfig | undefined
    visibilityContext: Partial<ProcessVisibilityContext>
    /** The project's materials, for settings that name one. */
    filamentChoices: SettingFilamentChoice[]
    value: Record<string, Record<string, string | string[]>>
    onChange: (next: Record<string, Record<string, string | string[]>>) => void
    printSelection: Set<number>
    onTogglePrint: (objectId: number) => void
  } | null
  // Materials
  projectFilaments: ReturnType<typeof buildSliceDialogProjectFilaments>
  materialOptions: SliceMaterialOption[]
  loadedMaterialOptions: SliceMaterialOption[]
  /**
   * Live trays of the targeted printer keyed by mapping value, so a loaded-material row can
   * show how much that tray has left. Empty when no real printer is targeted.
   */
  printerTrayMap: Map<number, PrinterTrayOption>
  materialToolheadOptions: ReturnType<typeof buildSliceDialogToolheads>
  /** Ready FTS routing removes Convenience mode because either inlet can serve either nozzle. */
  filamentTrackSwitchReady?: boolean
  filamentMaterialOptionIds: Record<number, string>
  filamentMaterialTypeFilters: Record<number, string>
  setFilamentMaterialTypeFilters: React.Dispatch<React.SetStateAction<Record<number, string>>>
  filamentToolheadIds: Record<number, string>
  setFilamentToolheadIds: React.Dispatch<React.SetStateAction<Record<number, string>>>
  /** Whether the user grouped the materials onto nozzles; false leaves the grouping to the slicer. */
  filamentGroupingByHand: boolean
  /** The nozzle every material prints with because no other has the print's size; null when there is a choice. */
  forcedToolheadId: string | null
  /** Leave the nozzle grouping to the slicer, and keep it there when the file is read again. */
  handFilamentGroupingToSlicer: () => void
  /**
   * The file groups its materials onto a nozzle rack's hotends by hand (BambuStudio's "Nozzle
   * Manual") and the target is a one-extruder rack printer, where that grouping cannot be kept.
   */
  hotendGroupingHandedOver?: boolean
  /** Told whenever a hand-made grouping starts or stops holding a material its nozzle cannot print. */
  onUnprintableGroupingChange?: (unprintable: boolean) => void
  filamentColors: Record<number, string>
  setFilamentColors: React.Dispatch<React.SetStateAction<Record<number, string>>>
  /** Per-material filament setting overrides keyed by projectFilamentId (material "tune" dialog). */
  filamentSettingOverridesById: Record<number, Record<string, string | string[]>>
  /**
   * Workspace plugin status beside a material choice. Optional because the public editor has no
   * workspace or plugin graph. The workspace host owns the slot and supplies this renderer.
   */
  renderMaterialStatus?: (context: {
    projectFilamentId: number
    selectedOption: SliceMaterialOption | null
    explicitSettings: Record<string, string | string[]>
  }) => ReactNode
  /** Open the material settings dialog for a given filament slot. */
  openFilamentSettings: React.Dispatch<React.SetStateAction<number | null>>
  handleMaterialOptionChange: (projectFilamentId: number, option: SliceMaterialOption | null) => void
  /**
   * Add/remove materials (Bambu-style). `desiredFilaments` is the full ordered filament
   * list to bake into the saved/sliced 3MF, or null when the user has not changed the
   * count (so unchanged projects don't rewrite project_settings.config). `onAddFilament`
   * appends a slot from a material the user confirmed in the add dialog, nothing is created
   * until then; `onRemoveFilament` drops one (the UI disables removing the last). Only
   * surfaced in the editor ('editor' mode).
   */
  desiredFilaments: SceneEditFilament[] | null
  /**
   * Manual-profile target for the currently-selected machine when it is cross-model with the
   * project's source (so saving should retarget the 3MF to it, Bambu "switch printer + save").
   * Null when the selection matches the source model (no machine switch needed on save).
   */
  retargetTarget: SlicingManualProfileTarget | null
  /** Preparation errors leave slots and undo history untouched. */
  materialChangeError?: string | null
  // beforeCommit checkpoints scene/config only after asynchronous process preparation succeeds.
  onAddFilament: (choice: AddedMaterialChoice | readonly AddedMaterialChoice[]) => void
  onSyncFilaments: (entries: readonly MaterialSyncEntry[], beforeCommit?: () => void) => void
  onUpsertMixedFilament: (choice: MixedMaterialChoice) => void
  /**
   * The id the next added material or mix gets (see `materialIds.ts`). For a caller that has to
   * name new materials before they exist, such as an import that paints with them.
   */
  nextMaterialId?: number
  /** The material type the file records per material id, for one whose preset is not resolved. */
  fileMaterialTypes?: Readonly<Record<number, string | null>>
  /** How solid the file says each see-through material is, 0 to 1, per material id. */
  fileMaterialOpacities?: Readonly<Record<number, number>>
  /**
   * Add a mix in place of a material: the material goes and whatever used it uses the mix, as one
   * edit and one undo step. `beforeCommit` gets the mix's new id just before anything changes.
   */
  onReplaceWithMixedFilament: (choice: MixedMaterialChoice, replacedMaterialId: number, beforeCommit?: (mixId: number) => void) => void
  /** Where Bambu's measured mixes are read from, when not the workspace's own route. */
  measuredMixesPath?: string
  onRemoveFilament: (projectFilamentId: number, replacementId?: number, beforeCommit?: () => void) => void
  /**
   * Drag-reorder a material to an insertion gap (0..N, between-rows semantics: same conversion
   * as the plate strip's `movePlate`). Slot NUMBERS are positional identity in the saved 3MF, so
   * the reorder is persisted by the next save renumbering the slots; session ids stay stable
   * meanwhile and row numbers are derived from position. Editor mode only, like add/remove.
   */
  /** `beforeCommit` gets each material's old and new 1-based position, and is not called when nothing moves. */
  onReorderFilament: (fromIndex: number, insertAt: number, beforeCommit?: (remap: ReadonlyMap<number, number>) => void) => void
  /**
   * Whether a material is assigned to any object/part (the 3D editor supplies live usage).
   * When true, removal asks for a replacement. Absent means no known scene usage.
   */
  filamentInUse?: (projectFilamentId: number) => boolean
  /**
   * Whether what is being sliced prints with a mix: from the live scene in the 3D editor, painted
   * areas included, and from the file's own record in the slice dialog.
   */
  mixInUse?: IsMixInUse
  /** Includes unverified source paint; does not imply actual usage for tower or badge decisions. */
  filamentRemovalNeedsReplacement?: (projectFilamentId: number) => boolean
  /**
   * Whether a material flagged by {@link filamentInUse} is used ONLY for supports (no object/
   * part/layer/paint reference). Used by the materials summary and replacement confirmation.
   */
  filamentSupportOnly?: (projectFilamentId: number) => boolean
  /**
   * Purge-volume editing (`FlushVolumesDialog`): the editor only, and only when the project has
   * more than one material, mirroring BambuStudio, which shows its flushing button exactly when a
   * prime tower is in play. Null elsewhere, and the Materials header renders no button.
   *
   * `context` is read from the project's own settings (machine dead volumes, dataset codes, the
   * stored matrix); `value` is the session's edit, which rides the save as `SceneEdit.flushVolumes`.
   */
  flushVolumes: {
    context: ProjectFlushContext
    /** Measured tables from the slicer; `{}` falls back to the colour formula. */
    datasets: FlushDatasets
    /** Whether the engine's own numbers agreed with ours; null when never checked. */
    calibration: FlushCalibrationVerdict | null
    value: SceneEditFlushVolumes | null
    onChange: (next: SceneEditFlushVolumes) => void
    /** Offered inside the dialog when the stored matrix contradicts the machine. */
    onRepair?: () => void
  } | null
  /**
   * Point-in-time snapshot of the whole slice configuration + a restore fn, so the editor's
   * undo/redo can revert a printer/material/process edit alongside the scene (this state
   * lives here, in the slice controller, not in the editor's scene state).
   */
  configSnapshot: SliceConfigSnapshot
  restoreConfig: (snapshot: SliceConfigSnapshot) => void
  /**
   * Mutable listener the full editor sets to its `markDirty`, invoked whenever a material is
   * changed through one of this controller's OWN dialogs (the filament-settings dialog, which
   * the editor renders behind itself). Lets those edits flip the editor's unsaved-changes flag
   * even though they bypass the markDirty-wrapped controller the editor hands to this panel.
   */
  materialEditListenerRef: React.MutableRefObject<(() => void) | null>
  /**
   * Notification from the editor's save flow that the project was just persisted with the
   * CURRENT material list (add/remove overlays baked into the file as slots 1..N). The
   * controller uses it to rebase its session overlay onto the refreshed file, without it,
   * an added material appears twice after Save (once from the refetched base, once from the
   * still-pending overlay) until the editor is reopened.
   */
  /**
   * Returns the OLD→NEW base-index map for anything still holding pre-save `sourceIndex` values
   * (the editor's undo frames); null when the session never diverged from the file.
   */
  onProjectSaved: () => Map<number, number> | null
  /**
   * Sibling of {@link materialEditListenerRef} for GLOBAL settings edits: the process profile
   * selection, the overrides applied by the process-settings dialog, and the project's machine
   * overrides applied by the printer-settings dialog. The full editor sets it to a
   * snapshot-then-dirty handler; call it BEFORE mutating `processProfileId` /
   * `processSettingOverrides` / `machineSettingOverrides` so the pre-edit values are captured for
   * undo. Null (no-op) outside the editor. These edits otherwise bypass the editor's dirty/undo
   * exactly as material picks would.
   */
  settingsEditListenerRef: React.MutableRefObject<(() => void) | null>
  /**
   * Anonymous process-config resolver (public 3MF editor only). When set, the process tune dialog
   * and the "changed vs preset" badge resolve baselines through it instead of the workspace route, so
   * they work with no workspace. Absent for the library host, which uses the workspace route.
   */
  resolveConfig?: ProcessConfigResolver
  /**
   * How this host resolves a filament preset's config: the filament counterpart of `resolveConfig`.
   * The library host passes `resolveWorkspaceFilamentConfig`, the public 3MF editor its anonymous one,
   * and either may pass `undefined` while its catalogue is still loading.
   *
   * REQUIRED (though nullable) on purpose. It was optional, and the library host simply never set
   * it, which type-checked perfectly while disabling the editor's save-time preset resolution, so
   * every library save silently kept dropping the material physics it was meant to restore. Being
   * required turns forgetting it into a compile error; passing `undefined` is still allowed, but
   * only deliberately.
   */
  resolveFilamentConfig: FilamentConfigResolver | undefined
}

/**
 * Everything the editor's undo/redo must be able to put back when a slice-settings edit is
 * reversed. It covers the WHOLE configuration, not just materials: the printer target and
 * nozzle/plate choices sit here too, because changing the printer model re-resolves the
 * process and filament presets, so reverting only the materials would leave the project on
 * the new machine with the old machine's presets.
 *
 * The fields are interdependent (a machine profile is only valid for some models, a nozzle
 * diameter only for some machine profiles), which is why the snapshot is restored WHOLESALE:
 * `SliceFileModal`'s reconciliation effects re-derive an invalid combination, and putting the
 * values back one at a time would trip them mid-restore. Restoring a set that was valid when
 * captured leaves every one of those effects a no-op.
 */
export interface SliceConfigSnapshot {
  // Printer target. Just the user's PICKS: printer, model, nozzle, flow, plate. Everything else
  // about the target (machine profile, option lists, compatibility) re-derives from them, so it
  // cannot be restored into an inconsistent combination, which is why the pre-S2 snapshot had to
  // carry "touched" flags alongside the values to put the defaulting effects back in the right mode.
  selectedSlicerTargetId: string
  machineTargetIntent: MachineTargetIntent
  // Materials
  /**
   * The session's own material list, or null while it still follows the file. Captured as a LIST
   * (not a delta over the file) so restoring it is exact even after a save rewrote the file's
   * slots, that is what lets undo put a removed material back. See `SessionFilamentSlot`.
   */
  sessionSlots: SessionFilamentSlot[] | null
  // Process
  /** Per-object process overrides, so the editor's undo/redo can revert a gear edit. */
  objectProcessOverrides: Record<string, Record<string, string | string[]>>
  /** Selected process profile id, so undo can revert a profile switch alongside its overrides. */
  processProfileId: string
  processProfileSelectionTouched: boolean
  /** Global process-setting overrides, so the editor's undo/redo can revert a global process edit. */
  processSettingOverrides: Record<string, string | string[]>
  /**
   * The project's HELD machine overrides and the preset they belong to, so undo can revert an
   * "Apply to this project" printer edit and a printer switch restores them with their scope.
   */
  machineSettingOverrides: Record<string, string | string[]>
  machineOverridesPresetId?: string | null
  machineOverridesPresetName?: string | null
}

/**
 * Shared slice-settings surface. `mode='simple'` renders the full set for the slim
 * prepare-print dialog, incl. the all/single-plate selector plus, below Materials
 * (mirroring the editor sidebar's order), the inline Objects list (print toggles +
 * per-object settings) and the per-plate filament-change/pause sections.
 * `mode='editor'` omits those: the 3D editor has its own plate strip and renders
 * its own object list and G-code sections after this panel. Both modes share one
 * `controller` instance, so edits in either surface update the same state.
 */
/**
 * **Memoised.** The 3MF editor rebuilds nothing else this large per render, and it sits beside the
 * object list in the same scroller, so an unrelated edit re-rendering it is a visible cost. The
 * memo only holds while callers pass a stable `controller` -- build it with `useMemo`, never as a
 * spread literal in JSX (which is what the editor used to do, defeating the memoisation
 * `sliceConfigForPanel` already had).
 */
export const SliceSettingsPanel = memo(function SliceSettingsPanel({ controller, mode, onManagePresets, canEditPrinterPreset, presetSourceStatus, embeddedPresets, onRemoveEmbeddedPreset }: {
  controller: SliceSettingsController
  mode: 'simple' | 'editor'
  activePlateIndex?: number
  /**
   * Open the host's slicing-preset manager. Optional because only a host that HAS one passes it:
   * the workspace editor and the slice/prepare-print dialog both open `SlicingPresetsDialog`,
   * while the PUBLIC editor has no workspace and therefore no stored presets to manage, so it
   * renders no button at all. That last case is the only reason this is optional.
   */
  onManagePresets?: () => void
  /**
   * Whether stored presets can be read and written: i.e. there is a workspace behind this panel.
   * Gates the printer-preset gear; the preset's NAME shows either way.
   *
   * A capability flag rather than the `onManagePresets`-style callback its siblings use, and
   * deliberately so: the process and material dialogs are host-owned because they emit overrides
   * their host has to merge, whereas the printer editor edits a stored preset and returns nothing.
   * With no output to hand back there is nothing for a host to own, so the panel mounts it and the
   * host only answers whether it is allowed.
   */
  canEditPrinterPreset?: boolean
  /**
   * Status for a preset SOURCE the host wires up (today: the Bambu Cloud sync's "3 preset
   * updates available" chip). Passed as a node rather than rendered here for the same
   * reason `onManagePresets` is a callback, only a host with a workspace has one. The
   * public editor has no workspace and no plugin graph, so it passes nothing and this
   * renders nothing; a `PluginSlot` placed directly in this shared panel would reach into
   * both hosts, including that one.
   */
  presetSourceStatus?: ReactNode
  /**
   * Presets the project carries inside itself, with a remover.
   *
   * A COMPONENT prop rather than a controller field, deliberately: this is project-FILE state the
   * editor owns in `EditorState` (removals are undoable and apply on save), not slicing config, and
   * the ~90-field controller is the wrong home for something only one host can act on. Un-defaulted
   * like `onManagePresets`: the prepare-print dialog can see a project's presets but cannot save,
   * so it passes nothing and the section does not render.
   */
  embeddedPresets?: readonly EmbeddedProjectPreset[]
  onRemoveEmbeddedPreset?: (entryPath: string) => void
}) {
  const { tr } = useTr()
  const {
    file, resourceBasePath, flow, requiresSinglePlate, canOpenThreeDimensionalPreview,
    slicerTargets, selectedSlicerTargetId, setSelectedSlicerTargetId, slicerStatus,
    printers, selectedPrinter, lockedPreferredPrinter, targetMode, selectPrinter,
    selectedMachineProfile, selectableMachineProfiles, selectPrinterProfile,
    selectedPrinterModel, selectPrinterModel, printerModelOptions, targetConflicts,
    nozzleDiameter, setNozzleDiameter, nozzleDiameterOptions, materialNozzleSizes, toolheads, nozzleFlowOptions, reportedFlowExtruders = NO_REPORTED_FLOWS, setNozzleFlow,
    plateType, setPlateType, plateTypeOptions,
    plateMode, setPlateMode, sceneEdit, setSceneEdit, plateNumber, setPlateNumber, slicePlateOptions, setPreviewFileId,
    compatibleProcessProfiles, selectedProcessProfile, currentProcessProfileId, replacedProcessProfileName, setProcessProfileId, setProcessSettingOverrides,
    processProfileSelectionTouchedRef, selectedSlicerTargetIdForGuards, processSettingOverrides, setProcessSettingsDialogOpen, settingsEditListenerRef, resolveConfig, resolveFilamentConfig,
    settingsSearchKey, setSettingsSearchKey,
    machineSettingOverrides, setMachineSettingOverrides, machineOverridesSetAside,
    hasPlateObjects, selectedSliceObjectIds, plateObjects, onToggleSliceObject, openSliceObjectSettings, plateGcode, perObjectSettings,
    projectFilaments, materialOptions, loadedMaterialOptions, printerTrayMap, materialToolheadOptions, filamentTrackSwitchReady,
    filamentMaterialOptionIds, filamentMaterialTypeFilters, setFilamentMaterialTypeFilters,
    filamentToolheadIds, setFilamentToolheadIds, filamentGroupingByHand, forcedToolheadId, handFilamentGroupingToSlicer, hotendGroupingHandedOver, onUnprintableGroupingChange, filamentColors, setFilamentColors,
    filamentSettingOverridesById, openFilamentSettings, renderMaterialStatus,
    handleMaterialOptionChange,
    onAddFilament, onSyncFilaments, onUpsertMixedFilament, fileMaterialTypes, fileMaterialOpacities, onReplaceWithMixedFilament, onRemoveFilament, onReorderFilament, filamentInUse, mixInUse, filamentRemovalNeedsReplacement, filamentSupportOnly, flushVolumes
  } = controller
  const hotendsDecide = hotendsDecideNozzleFlow(selectedPrinterModel)
  const flowFields = nozzleFlowFields(toolheads, nozzleFlowOptions, reportedFlowExtruders, hotendsDecide)
  // Local, unlike the process/material dialogs whose open-state rides the controller: this one
  // edits a stored preset and emits nothing, so no host or controller has a stake in it.
  const [printerPresetDialogOpen, setPrinterPresetDialogOpen] = useState(false)
  const [settingsSearchOpen, setSettingsSearchOpen] = useState(false)
  /**
   * Route a search result to the dialog that owns its catalog, seeding the key as that dialog's
   * search text so it opens on the page holding the setting.
   *
   * Filament settings are per-MATERIAL, so a filament result has to pick one; it opens the first
   * project material, which is the only non-arbitrary choice available (BambuStudio's filament tab
   * likewise always has one filament selected). The others are project-wide and need no target.
   *
   * The key is set ONLY on a branch that really opens something. Every target here is conditional
   * (each dialog renders behind its own selected preset, and a project may have no materials at
   * all), and a key set for a dialog that never mounted is never cleared by that dialog's close
   * handler: it would sit there and silently pre-filter the NEXT settings dialog the user opened
   * by hand, to a setting they searched for minutes ago. `settingsSearchUnavailable` disables those
   * rows with a reason, so these guards should be unreachable; they stay because the alternative to
   * an unreachable guard here is a silent dead click plus that stale key.
   */
  /**
   * The first material whose settings dialog can actually open, or null.
   *
   * A filament result has to pick a material, and BOTH hosts refuse to render the dialog for one
   * with no resolvable preset id (`if (!profileId) return null`), so "the project has materials" is
   * not the question: it is "does any material resolve a preset". The id resolution is the same one
   * `FilamentTuneButton` performs, deliberately, since a divergence would offer a row that opens a
   * dialog that is not there.
   */
  const searchableFilamentId = useMemo(() => {
    for (const filament of projectFilaments) {
      const option = materialOptions.find((candidate) => candidate.id === filamentMaterialOptionIds[filament.projectFilamentId]) ?? null
      const profileId = option?.profileId
        ?? (option?.id.startsWith('profile:') ? option.id.slice('profile:'.length) : null)
      if (profileId) return filament.projectFilamentId
    }
    return null
  }, [filamentMaterialOptionIds, materialOptions, projectFilaments])

  /**
   * Why each catalog cannot be opened right now; the search dialog disables those rows.
   *
   * Each entry mirrors a condition the DIALOG ITSELF is mounted behind, so anything the search
   * offers really opens. Getting one wrong is not a cosmetic miss: the row absorbs the click, the
   * search key is set for a dialog that never mounts, and since only that dialog's `onClose` clears
   * the key it then pre-filters the next settings dialog the user opens by hand.
   */
  const settingsSearchUnavailable = useMemo((): Partial<Record<SettingsCatalogKind, string>> => ({
    ...(selectedProcessProfile && selectedSlicerTargetIdForGuards ? {} : { process: tr('library.slice.search-unavailable-process') }),
    // `canEditPrinterPreset` as well as the preset itself: a host that hides the printer gear (the
    // public editor, which has no workspace) has no resolver for the machine route either, so
    // offering the row would open a dialog whose every request 403s. That is the exact trap the
    // model-studio guide records against defaulting a workspace surface into that host.
    ...(selectedMachineProfile && canEditPrinterPreset && selectedSlicerTargetIdForGuards
      ? {}
      : { machine: tr('library.slice.search-unavailable-machine') }),
    ...(searchableFilamentId != null ? {} : { filament: tr('library.slice.search-unavailable-filament') })
  }), [canEditPrinterPreset, searchableFilamentId, selectedMachineProfile, selectedProcessProfile, selectedSlicerTargetIdForGuards, tr])

  const openSearchResult = useCallback((kind: SettingsCatalogKind, key: string) => {
    const open = (show: () => void) => {
      setSettingsSearchKey(key)
      setSettingsSearchOpen(false)
      show()
    }
    if (settingsSearchUnavailable[kind]) return
    if (kind === 'machine') { open(() => setPrinterPresetDialogOpen(true)); return }
    if (kind === 'process') { open(() => setProcessSettingsDialogOpen(true)); return }
    if (searchableFilamentId != null) open(() => openFilamentSettings(searchableFilamentId))
  }, [openFilamentSettings, searchableFilamentId, settingsSearchUnavailable, setProcessSettingsDialogOpen, setSettingsSearchKey])
  const showPlateSection = mode === 'simple'
  // The inline Objects + per-plate G-code sections are simple-mode only: the 3D editor
  // renders its own object list and G-code sections after this panel.
  const showInlineObjects = mode === 'simple'
  // Add/remove materials is an editing affordance (Bambu-style), only in the editor.
  const showMaterialEditing = mode === 'editor'
  // Drag-reorder for the material rows (editor only, like add/remove). Items are POSITIONS in the
  // ordered list: slot order is positional identity in the saved 3MF, so the drop hands the
  // controller a (fromIndex, insertion gap) pair and the save renumbers the slots. Same pointer
  // state machine as the editor's plate strip, so touch gets hold-to-drag here too.
  const materialRowIndices = useMemo(() => projectFilaments.map((_unused, index) => index), [projectFilaments])
  const materialDrag = useSingleListReorderDrag({
    vertical: true,
    itemIndices: materialRowIndices,
    onDrop: (from, insertAt) => onReorderFilament(from, insertAt)
  })
  const showMaterialReorder = showMaterialEditing && projectFilaments.length > 1
  // What the printer has loaded, for the Add button's menu. Unlike a material ROW there is no slot
  // to prioritize by nozzle yet, so the list is the plain grouped one; empty for a manual-profile
  // target, which is exactly when Add falls back to opening the dialog directly.
  const loadedMaterialsForAdd = targetMode === 'realPrinter' ? loadedMaterialOptions : []
  /**
   * A loaded material as a new slot's identity. Same three fields the add dialog produces (see
   * `AddMaterialDialog`), so both paths create identical slots, plus the tray's toolhead: picking
   * from the printer says which nozzle the material is on, which a manual pick does not.
   */
  const addedChoiceFromOption = (option: SliceMaterialOption): AddedMaterialChoice => ({
    optionId: option.id,
    // A tray always reports a colour; `normalizeSliceFilamentColor` covers the malformed case, and
    // `handleAddFilament` normalizes again on the way into the slot.
    color: normalizeSliceFilamentColor(option.color),
    label: option.materialType || option.material || 'PLA',
    ...(option.toolheadId ? { toolheadId: option.toolheadId } : {})
  })
  // No printers means nothing to pick: an empty "Printer" autocomplete is noise in a workspace that
  // has not added one yet, and on a host that cannot have them at all (the public editor, where a
  // browser cannot reach a printer) it would be a control that can never do anything. Targeting a
  // printer MODEL is separate and stays, it is what decides process compatibility.
  const showPrinterPicker = printers.length > 0
  // The target model is unresolved until the project's index says what it is (or, for a project
  // that names none, until the catalogue arrives and a default is chosen). Nothing guesses in the
  // meantime, so the control waits instead of offering a value nobody picked.
  const modelResolved = selectedPrinterModel !== 'unknown'
  // A project can name a plate the target printer does not take. It stays selected, with this beside it.
  const plateTypeWarning = plateTypeRejectedWarning(plateType, resolveSliceDialogTargetPrinterModel(selectedPrinterModel, selectedMachineProfile))
  // Which material's expanded type/preset/color dialog is open (opened by clicking the
  // compact swatch row). Panel-local: both surfaces render their own panel instance.
  const [materialDialogFilamentId, setMaterialDialogFilamentId] = useState<number | null>(null)
  const [addingMaterial, setAddingMaterial] = useState(false)
  const [removingMaterialId, setRemovingMaterialId] = useState<number | null>(null)
  const closeRemoveMaterial = useCallback(() => setRemovingMaterialId(null), [])
  // `undefined` is closed, null adds, and an id edits that existing virtual slot.
  const [mixedFilamentTarget, setMixedFilamentTarget] = useState<number | null | undefined>(undefined)
  const [syncAmsOpen, setSyncAmsOpen] = useState(false)
  const [projectPresetsOpen, setProjectPresetsOpen] = useState(false)
  const [flushVolumesOpen, setFlushVolumesOpen] = useState(false)
  const [filamentGroupingOpen, setFilamentGroupingOpen] = useState(false)
  const mixedComponentOptions = useMemo(
    () => buildMixedFilamentComponentOptions({
      projectFilaments,
      materialOptions,
      materialOptionIds: filamentMaterialOptionIds,
      materialTypeFilters: filamentMaterialTypeFilters,
      colors: filamentColors,
      nozzleSizes: materialNozzleSizes?.byId ?? null,
      fileTypes: fileMaterialTypes,
      fileOpacities: fileMaterialOpacities
    }),
    [fileMaterialOpacities, fileMaterialTypes, filamentColors, filamentMaterialOptionIds, filamentMaterialTypeFilters, materialNozzleSizes, materialOptions, projectFilaments]
  )

  /** Mixes with something wrong with them, each with what in words and whether it stops this slice. */
  const brokenMixes = useMemo(() => findBrokenMixes(projectFilaments, mixedComponentOptions).map((broken) => ({
    ...broken,
    text: describeMixProblem(broken.problem),
    stopsThisSlice: mixStopsSlice(broken, mixInUse ?? NO_MIX_IN_USE)
  })), [mixInUse, mixedComponentOptions, projectFilaments])
  const brokenMixById = useMemo(() => new Map(brokenMixes.map((broken) => [broken.projectFilamentId, broken])), [brokenMixes])

  const palettePresetOffer = useMemo(() => {
    const mixCount = projectFilaments.filter((filament) => filament.mixedFilament).length
    return { preset: findPalettePreset(materialOptions), physicalCount: projectFilaments.length - mixCount, mixCount }
  }, [materialOptions, projectFilaments])

  const materialLimitReached = projectFilaments.filter((filament) => !filament.mixedFilament).length >= MAX_PHYSICAL_FILAMENTS
  const mixLimitReached = projectFilaments.filter((filament) => filament.mixedFilament).length >= MAX_MIXED_FILAMENTS

  const editingMixedFilament = useMemo(
    () => resolveEditingMixedMaterial({
      targetId: mixedFilamentTarget,
      projectFilaments,
      colors: filamentColors,
      materialTypeFilters: filamentMaterialTypeFilters
    }),
    [filamentColors, filamentMaterialTypeFilters, mixedFilamentTarget, projectFilaments]
  )

  const groupingFilaments = useMemo(
    () => buildGroupingFilaments({
      projectFilaments,
      materialOptions,
      loadedMaterialOptions,
      materialOptionIds: filamentMaterialOptionIds,
      colors: filamentColors,
      settingOverridesById: filamentSettingOverridesById,
      filamentSupportOnly,
      flushVolumes
    }),
    [
      filamentColors,
      filamentMaterialOptionIds,
      filamentSettingOverridesById,
      filamentSupportOnly,
      flushVolumes,
      loadedMaterialOptions,
      materialOptions,
      projectFilaments
    ]
  )

  const groupingToolheads = useMemo(
    () => buildGroupingToolheads(materialToolheadOptions, selectedPrinterModel),
    [materialToolheadOptions, selectedPrinterModel]
  )

  // The nozzle each material is grouped onto, by the same rule the slice request uses. Empty while
  // the slicer does the grouping.
  const groupedToolheadIds = useMemo(() => {
    const offered = new Set(materialToolheadOptions.map((toolhead) => toolhead.id))
    return Object.fromEntries(projectFilaments.flatMap((filament) => {
      const option = materialOptions.find((entry) => entry.id === filamentMaterialOptionIds[filament.projectFilamentId]) ?? null
      const picks = forcedToolheadId ? { [filament.projectFilamentId]: forcedToolheadId } : filamentToolheadIds
      const toolheadId = filament.mixedFilament
        ? undefined
        : resolveMaterialToolheadId(filament, option, picks, offered, filamentGroupingByHand)
      return toolheadId ? [[filament.projectFilamentId, toolheadId] as const] : []
    }))
  }, [filamentGroupingByHand, filamentMaterialOptionIds, filamentToolheadIds, forcedToolheadId, materialOptions, materialToolheadOptions, projectFilaments])

  // Profiles are only resolved while they are needed: for a grouping made by hand, which is checked
  // before slicing, and while the dialog is open.
  const groupingProfiles = useGroupingFilamentConfigs({
    enabled: groupingToolheads !== null && (filamentGroupingByHand || filamentGroupingOpen),
    filaments: groupingFilaments,
    resolveConfig: resolveFilamentConfig,
    slicerTargetId: selectedSlicerTargetIdForGuards,
    sourceFileId: file.id
  })
  const unprintableGrouping = useMemo(
    () => (groupingToolheads && filamentGroupingByHand
      ? findUnprintableGrouping(groupingFilaments, groupedToolheadIds, groupingProfiles.configs, groupingToolheads)
      : []),
    [filamentGroupingByHand, groupedToolheadIds, groupingFilaments, groupingProfiles.configs, groupingToolheads]
  )
  const hasUnprintableGrouping = unprintableGrouping.length > 0
  // Until the profiles are in, a hand-made grouping has not been checked, so the slice waits.
  const groupingUnchecked = groupingToolheads !== null && filamentGroupingByHand && groupingProfiles.loading
  useEffect(() => {
    onUnprintableGroupingChange?.(hasUnprintableGrouping || groupingUnchecked)
    // A panel that goes away takes its finding with it, or the host stays blocked by nothing.
    return () => onUnprintableGroupingChange?.(false)
  }, [groupingUnchecked, hasUnprintableGrouping, onUnprintableGroupingChange])
  const forcedToolhead = materialToolheadOptions.find((toolhead) => toolhead.id === forcedToolheadId) ?? null

  /**
   * The nozzle the file last recorded for each material, among the ones offered now. While the slicer
   * chooses, the list outlines these, so that the first pick, which fixes them, moves nothing on screen.
   */
  const recordedToolheadIds = useMemo((): Record<number, string> => {
    const offered = new Set(materialToolheadOptions.map((toolhead) => toolhead.id))
    return Object.fromEntries(projectFilaments.flatMap((filament) => {
      const id = filament.nozzleId != null ? buildSliceToolheadId(filament.nozzleId) : null
      return id && offered.has(id) && !filament.mixedFilament ? [[filament.projectFilamentId, id] as const] : []
    }))
  }, [materialToolheadOptions, projectFilaments])

  /**
   * Pick a material's nozzle. The first pick turns the slicer's grouping into the user's own, as in
   * BambuStudio, where choosing by hand fixes every material: the others keep the nozzle the file last
   * recorded for them, which the list already outlined.
   */
  const pickFilamentToolhead = (projectFilamentId: number, toolheadId: string) => {
    setFilamentToolheadIds((current) => {
      const picked = Object.fromEntries(Object.entries(current).filter(([, id]) => Boolean(id)))
      return { ...(filamentGroupingByHand ? {} : recordedToolheadIds), ...picked, [projectFilamentId]: toolheadId }
    })
  }

  const groupingFlushMatrix = useMemo(
    () => buildGroupingFlushMatrix({
      groupingFilaments,
      projectFilaments,
      colors: filamentColors,
      flushVolumes
    }),
    [filamentColors, flushVolumes, groupingFilaments, projectFilaments]
  )
  const amsSyncOptions = useMemo(() => loadedMaterialOptions
    .filter((option) => option.source === 'ams' && option.trayId != null)
    .sort((left, right) => (left.trayId ?? 0) - (right.trayId ?? 0)), [loadedMaterialOptions])
  /** The project's own materials as the sync dialog matches them; a mix is made of these and follows them. */
  const syncMaterials = useMemo(() => projectFilaments.flatMap((filament, index): MappableMaterial[] => {
    if (filament.mixedFilament) return []
    const id = filament.projectFilamentId
    const option = materialOptions.find((candidate) => candidate.id === filamentMaterialOptionIds[id])
    return [{
      projectFilamentId: id,
      number: index + 1,
      type: option?.materialType || filamentMaterialTypeFilters[id] || fileMaterialTypes?.[id] || filament.label,
      color: normalizeSliceFilamentColor(filamentColors[id] ?? filament.color),
      presetName: option?.presetLabel ?? option?.material ?? null,
      product: option ? productOf(option) : null
    }]
  }), [fileMaterialTypes, filamentColors, filamentMaterialOptionIds, filamentMaterialTypeFilters, materialOptions, projectFilaments])
  /** Materials nothing prints with, which Mapping drops as BambuStudio does. None where use is not known. */
  const syncUnusedIds = useMemo(() => {
    const inMixes = new Set(projectFilaments.flatMap((filament) => filament.mixedFilament?.componentIds ?? []))
    const unused = syncMaterials.map((material) => material.projectFilamentId).filter((id) =>
      filamentInUse !== undefined && !filamentInUse(id) && !inMixes.has(id)
      && !filamentSupportOnly?.(id) && !filamentRemovalNeedsReplacement?.(id))
    // Something has to be left to print with.
    return new Set(unused.length < syncMaterials.length ? unused : [])
  }, [filamentInUse, filamentRemovalNeedsReplacement, filamentSupportOnly, projectFilaments, syncMaterials])
  const syncWouldOrphanObject = syncMaterials.slice(amsSyncOptions.length)
    .some((material) => filamentInUse?.(material.projectFilamentId) ?? false)
  // Whether the Materials header carries the project-presets action, which decides where the
  // `ml: 'auto'` push lives: with two actions it belongs on the FIRST of them, or both claim it and
  // the pair splits across the header.
  const hasProjectPresets = Boolean(embeddedPresets && onRemoveEmbeddedPreset && embeddedPresets.length > 0)
  const [printerPickerOpen, setPrinterPickerOpen] = useState(false)
  // Pre-open "changed values" badge for the process row: how far the FINAL sliced values
  // (embedded project config + session overrides) differ from the external preset.
  // Same source as the dialog's own tiering, so both agree on which options exist at all.
  const showDeveloperOptions = useEffectiveSlicerDeveloperMode()
  // The visibility inputs mirror what this panel hands the dialog, so the badge counts exactly the
  // rows the dialog will show (a conditionally-hidden modified setting inflated the badge before).
  // No baked-preset resolution to wait on, unlike the process count: a machine override is always a
  // diff against the resolved INSTALLED preset, so the map itself is the answer. It is still
  // VISIBILITY-gated, exactly as the dialog gates its own modified count -- a develop-tier setting
  // the user cannot see must not badge a control they then open to find nothing to reset.
  const machineChangedCount = useMemo(
    () => Object.keys(machineSettingOverrides).filter((key) => {
      const option = machineSettingsCatalog.options[key]
      return option ? isProcessOptionVisibleInMode(option, showDeveloperOptions) : true
    }).length,
    [machineSettingOverrides, showDeveloperOptions]
  )
  // Set aside, not applied, after a printer switch -- and therefore said out loud. See the helper.
  const machineOverridesNotice = useMemo(
    () => machineOverridesSetAside
      ? machineOverridesSetAsideWarning({ setAsideKeyCount: machineOverridesSetAside.keyCount, presetName: machineOverridesSetAside.presetName })
      : null,
    [machineOverridesSetAside]
  )

  const processChangedCount = useProcessChangedCount({
    slicerTargetId: selectedSlicerTargetIdForGuards,
    processProfileId: selectedProcessProfile?.id ?? null,
    sourceFileId: file.id,
    overrides: processSettingOverrides,
    resolveConfig,
    visibilityContext: { printerModel: selectedPrinterModel, engineVersion: slicerTargets.find((target) => target.id === selectedSlicerTargetId)?.version, nozzleDiameter, mixesNozzleSizes: materialNozzleSizes?.isMixed ?? false },
    developerMode: showDeveloperOptions
  })
  return (
    <>
      {slicerStatus.capabilitiesLoading && !slicerStatus.hasCapabilities && (
        <Stack direction="row" spacing={1} alignItems="center">
          <CircularProgress size="sm" />
          <Typography level="body-sm" textColor="text.secondary">{tr('library.slice.checking-slicer')}</Typography>
        </Stack>
      )}
      {!slicerStatus.capabilitiesLoading && slicerStatus.capabilitiesError && (
        <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>{slicerStatus.capabilitiesError}</Alert>
      )}
      {/* Slicer is installed but starting/restarting: keep the user waiting (the
          capabilities query polls and recovers) rather than showing a dead-end error. */}
      {!slicerStatus.capabilitiesLoading && !slicerStatus.capabilitiesError && slicerStatus.slicerRestarting && (
        <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 2 }}>
          <CircularProgress size="sm" />
          <Typography level="body-sm" textColor="text.secondary">{tr('library.slice.waiting-for-slicer')}</Typography>
        </Stack>
      )}
      {!slicerStatus.capabilitiesLoading && !slicerStatus.capabilitiesError && !slicerStatus.slicerRestarting && !slicerStatus.configured && (
        <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
          {tr('library.slice.slicer-unavailable')}
        </Alert>
      )}
      {slicerStatus.configured && !slicerStatus.capabilitiesError && !slicerStatus.slicerDataReady && !slicerStatus.profilesError && (
        <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 2 }}>
          <CircularProgress size="sm" />
          <Typography level="body-sm" textColor="text.secondary">{tr('library.slice.loading-slicer-data')}</Typography>
        </Stack>
      )}
      {/* When the slicer is restarting, the profile-load failure is transient: show the
          wait above instead of the "reopen the editor" error. */}
      {slicerStatus.profilesError && !slicerStatus.slicerRestarting && (
        <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>{slicerStatus.profilesError}</Alert>
      )}
      {slicerStatus.slicerDataReady && (<>
      {/* Every section header below is a DIRECT child of the scrolling column and its body the
          next sibling: that is what lets each pinned header be covered by the next rather than
          shoved off the top. Do not wrap a section in its own <Stack>. See StickySectionHeader. */}
      <StickySectionHeader spacing={1}>
        <Typography level="title-sm">{tr('library.slice.section-slicer')}</Typography>
        {/* Panel-level, because the manager it opens covers ALL THREE preset kinds. It used to sit
            in the Process header, which read as "manage process presets" and left the printer and
            material kinds with no route to the same dialog. The Slicer section is the only heading
            whose scope is the whole panel, so it is the one this belongs under. */}
        {/* Beside `Manage presets`, because they are the same subject: a preset SOURCE covers all
            three preset kinds, and under Process its updates read as "process presets have
            updates" while the printer and material kinds looked untouched.

            This only works because the slot renders a COMPACT control. An earlier revision put a
            full labelled row here and it wrapped its own buttons onto two lines, clipped `Manage`
            and gave the panel a horizontal scrollbar at sidebar width. The header is one
            uniform-height row that cannot wrap (see StickySectionHeader), so anything living here
            has to be icon-sized. */}
        <Stack direction="row" spacing={0.5} alignItems="center" sx={{ ml: 'auto' }}>
          {presetSourceStatus}
          {onManagePresets && (
            <Button type="button" size="sm" variant="soft" startDecorator={<TuneRoundedIcon />} onClick={onManagePresets}>
              {tr('library.slice.manage-presets')}
            </Button>
          )}
        </Stack>
      </StickySectionHeader>
      <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
        <Stack spacing={1}>
          <FormControl>
            <Select<string>
              value={selectedSlicerTargetId || null}
              placeholder={tr('library.slice.choose-slicer-version')}
              disabled={slicerTargets.length === 0}
              slotProps={{ button: { 'aria-label': tr('library.slice.version') } }}
              onChange={(_event, value) => setSelectedSlicerTargetId(value ?? '')}
            >
              {slicerTargets.map((target) => (
                <Option key={target.id} value={target.id}>{target.label}</Option>
              ))}
            </Select>
          </FormControl>
        </Stack>
      </Sheet>
      <StickySectionHeader spacing={1}>
        <Typography level="title-sm">{tr('library.slice.section-printer')}</Typography>
        {/* The selection moved out of the card below: a narrow sidebar gave a fleet one cramped
            line with no way to scan by model. The button reads as the section's action, matching
            the Materials header. Hidden exactly when the inline picker was. */}
        {showPrinterPicker && (
          <Button
            type="button"
            size="sm"
            variant="soft"
            startDecorator={<Printer3dRoundedIcon />}
            sx={{ ml: 'auto', maxWidth: '60%' }}
            disabled={Boolean(lockedPreferredPrinter)}
            onClick={() => setPrinterPickerOpen(true)}
          >
            <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {selectedPrinter ? selectedPrinter.name : tr('library.slice.choose-printer')}
            </Box>
          </Button>
        )}
      </StickySectionHeader>
      <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
        <Box
          sx={{
            // The settings now live in a narrow sidebar, so keep at most two inputs
            // per line everywhere (the layout reads well at desktop and phone widths).
            display: 'grid',
            gap: 1,
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            // Two nozzles of their own flow take a row, left one on the left.
            gridTemplateAreas: flowFields.length > 1
              ? '"model plateType" "nozzleDiameter nozzleDiameter" "nozzleFlow1 nozzleFlow0" "printerPreset printerPreset"'
              : '"model plateType" "nozzleDiameter nozzleFlow" "printerPreset printerPreset"'
          }}
        >
            <FormControl sx={{ gridArea: 'model', minWidth: 0 }}>
              <FormLabel>{tr('library.slice.model')}</FormLabel>
              <Select<string>
                // 'unknown' means the project has not said yet and nothing is guessing. Show that
                // as waiting rather than rendering the literal word, which reads like a real answer.
                value={modelResolved ? selectedPrinterModel : null}
                placeholder={tr('library.slice.loading')}
                disabled={!modelResolved || targetMode === 'realPrinter' || Boolean(lockedPreferredPrinter)}
                onChange={(_event, value) => {
                  if (targetMode === 'realPrinter') return
                  selectPrinterModel(value ?? printerModelOptions[0] ?? 'unknown')
                }}
              >
                {printerModelOptions.map((model) => (
                  <Option key={model} value={model}>{formatPrinterModelLabel(model)}</Option>
                ))}
              </Select>
            </FormControl>
            <FormControl sx={{ gridArea: 'nozzleDiameter', minWidth: 0 }}>
              <FormLabel>{tr('library.slice.nozzle-diameter')}</FormLabel>
              <Select<string>
                value={materialNozzleSizes?.byId ? MIXED_NOZZLE_SIZES : nozzleDiameter}
                disabled={Boolean(lockedPreferredPrinter)}
                onChange={(_event, value) => {
                  if (value === MIXED_NOZZLE_SIZES) {
                    if (!materialNozzleSizes?.byId) materialNozzleSizes?.setMixed(true)
                    return
                  }
                  if (materialNozzleSizes?.byId) materialNozzleSizes.setMixed(false)
                  if (value !== nozzleDiameter) setNozzleDiameter(value ?? '')
                }}
              >
                {nozzleDiameterOptions.map((option) => (
                  <Option key={option} value={option}>{formatNozzleDiameterLabel(option) ?? `${option} mm`}</Option>
                ))}
                {/* Only where it means something: one material has nothing to mix. */}
                {materialNozzleSizes && (projectFilaments.length > 1 || materialNozzleSizes.byId) && (
                  <Option value={MIXED_NOZZLE_SIZES}>{tr('library.slice.nozzle-mixed')}</Option>
                )}
              </Select>
            </FormControl>
            {flowFields.map((field) => (
              <NozzleFlowSelect
                key={field.extruderId}
                flows={field.flows}
                options={field.options}
                nozzleLabel={field.nozzleLabel}
                gridArea={flowFields.length > 1 ? `nozzleFlow${field.extruderId}` : 'nozzleFlow'}
                hotendsDecide={hotendsDecide}
                // Not for a dialog tied to one printer: an X1 or P1 does not say which flow is fitted.
                fixed={field.fixed}
                onPick={(flow) => setNozzleFlow(field.extruderId, flow)}
              />
            ))}
            <FormControl sx={{ gridArea: 'plateType', minWidth: 0 }}>
              <FormLabel>{tr('library.slice.plate-type')}</FormLabel>
              <Select<string> value={plateType} disabled={Boolean(lockedPreferredPrinter)} onChange={(_event, value) => setPlateType(value ?? '')}>
                {plateTypeOptions.map((option) => (
                  <Option key={option} value={option}>{plateTypeDisplayLabel(option)}</Option>
                ))}
              </Select>
              {plateTypeWarning && (
                <FormHelperText sx={{ color: 'warning.plainColor' }}>{plateTypeWarning}</FormHelperText>
              )}
            </FormControl>
            {/*
              Which machine preset the four controls above resolved to, the way into its settings,
              and the way to overrule it. Named rather than left implicit: Model + Nozzle + Flow
              pick a preset by cascade (`lib/machineTargetResolution.ts`), and nothing on screen
              used to say which one won, so "edit the printer's settings" had no subject.

              It is a PICKER because the cascade's answer is a default, not the only valid one: a
              model + nozzle routinely has several presets (the vendor's, its Pro variant, the
              user's saved ones) and the cascade cannot know which is wanted. The pick is recorded
              as intent, so the next re-resolution does not steer it back.

              Shaped like its siblings deliberately: label above in a FormControl like the four
              selects, and the shared `SlicingPresetAutocomplete` like the Process and filament
              preset pickers, because a preset list is long and collision-prone enough to need
              type-ahead and the disambiguating labels that component owns. A bare Select here
              made one row of this section read as a different kind of control from every other.

              The picker shows in every host; the gear only where stored presets can be written,
              so the public editor (no workspace, nothing to save to) names the preset without
              offering an edit that would 401.
            */}
            {selectedMachineProfile && (
              <FormControl sx={{ gridArea: 'printerPreset', minWidth: 0 }}>
                <FormLabel>{tr('library.slice.preset')}</FormLabel>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <SlicingPresetAutocomplete
                      profiles={selectableMachineProfiles}
                      value={selectedMachineProfile}
                      placeholder={tr('library.slice.choose-printer-preset')}
                      ariaLabel={tr('library.slice.printer-preset')}
                      // A printer modified for THIS project reads the same way a modified process
                      // does; without it the only way to know is to open the dialog.
                      modified={machineChangedCount > 0}
                      // Clearing is not a state this target can hold: something must be selected
                      // for the slice to have a machine, so a null is ignored rather than applied.
                      onChange={(profile) => { if (profile) selectPrinterProfile(profile.id) }}
                    />
                  </Box>
                  {canEditPrinterPreset && (
                    <Tooltip title={machineChangedCount > 0
                      ? tr('library.slice.edit-printer-settings-changed', { count: machineChangedCount })
                      : tr('library.slice.edit-printer-settings-named', { name: selectedMachineProfile.name })}
                    >
                      <span>
                        <IconButton
                          size="sm"
                          variant="plain"
                          color="neutral"
                          disabled={!selectedSlicerTargetIdForGuards}
                          onClick={() => setPrinterPresetDialogOpen(true)}
                          aria-label={tr('library.slice.edit-printer-settings')}
                        >
                          <TuneRoundedIcon fontSize="small" />
                          {machineChangedCount > 0 && (
                            <Chip size="sm" variant="solid" color="primary" sx={{ ml: 0.5 }}>{machineChangedCount}</Chip>
                          )}
                        </IconButton>
                      </span>
                    </Tooltip>
                  )}
                </Stack>
              </FormControl>
            )}
        </Box>
        {/* A pick this target cannot represent. Sits with the controls it is about, and stays
            visible while the conflict lasts, a toast would vanish while the wrong value remains
            on screen. The pick itself is kept, so switching back restores it. */}
        {(materialNozzleSizes?.byId || machineOverridesNotice || (targetConflicts && targetConflicts.length > 0)) && (
          <Stack spacing={0.5} sx={{ mt: 1 }}>
            {/* Bambu Studio gives the same caution where it lists the nozzles of a mixed print. */}
            {materialNozzleSizes?.byId && (
              <Alert size="sm" color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon fontSize="small" />}>
                {tr('library.slice.nozzle-mixed-caution')}
              </Alert>
            )}
            {machineOverridesNotice && (
              <Alert key={machineOverridesNotice.key} size="sm" color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                {machineOverridesNotice.message}
              </Alert>
            )}
            {machineTargetConflictWarnings(targetConflicts ?? []).map((warning) => (
              <Alert key={warning.key} size="sm" color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                {warning.message}
              </Alert>
            ))}
          </Stack>
        )}
      </Sheet>
      {showPlateSection && (<>
      <StickySectionHeader><Typography level="title-sm">{tr('library.slice.section-plate')}</Typography></StickySectionHeader>
      <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
        <Stack spacing={1}>
          {!requiresSinglePlate && (
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={1}
              sx={{ alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between' }}
            >
              <ButtonGroup size="md" variant="outlined" sx={{ '--ButtonGroup-radius': 'var(--joy-radius-sm)', width: { xs: '100%', sm: 'auto' }, '& > *': { flex: { xs: 1, sm: 'initial' } } }}>
                <Button
                  type="button"
                  variant={plateMode === 'all' ? 'solid' : 'outlined'}
                  color={plateMode === 'all' ? 'primary' : 'neutral'}
                  onClick={() => setPlateMode('all')}
                >
                  {tr('library.slice.all-plates')}
                </Button>
                <Button
                  type="button"
                  variant={plateMode === 'single' ? 'solid' : 'outlined'}
                  color={plateMode === 'single' ? 'primary' : 'neutral'}
                  onClick={() => setPlateMode('single')}
                >
                  {tr('library.slice.specific-plate')}
                </Button>
              </ButtonGroup>
              {canOpenThreeDimensionalPreview && (
                <Button
                  type="button"
                  variant="outlined"
                  color="neutral"
                  size="sm"
                  startDecorator={<VisibilityRoundedIcon />}
                  onClick={() => setPreviewFileId(file.id)}
                  sx={{ width: { xs: '100%', sm: 'auto' } }}
                >
                  {tr('library.slice.preview')}
                </Button>
              )}
            </Stack>
          )}
          {sceneEdit && (
            <Chip
              variant="soft"
              color="primary"
              size="md"
              endDecorator={
                <Tooltip title={tr('library.slice.reset-layout')}>
                  <IconButton
                    size="sm"
                    variant="plain"
                    color="primary"
                    onClick={() => setSceneEdit(null)}
                    aria-label={tr('library.slice.reset-custom-layout')}
                  >
                    <RestoreRoundedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              }
              sx={{ alignSelf: 'flex-start' }}
            >
              {tr('library.slice.custom-layout', {
                models: tr('library.slice.custom-layout-models', { count: sceneEdit.instances.length }),
                plates: tr('library.slice.custom-layout-plates', { count: sceneEdit.plates.length })
              })}
            </Chip>
          )}
          {(requiresSinglePlate || plateMode === 'single') && (
            slicePlateOptions.length > 0 ? (
              <LibraryPlateCardPicker
                fileId={file.id}
                resourceBasePath={resourceBasePath}
                thumbnailVersion={file.uploadedAt}
                plates={slicePlateOptions}
                value={Number.parseInt(plateNumber, 10)}
                onChange={(value) => setPlateNumber(String(value))}
                label={flow === 'print' ? tr('library.slice.choose-plate-print') : tr('library.slice.choose-plate-slice')}
                onPreview={canOpenThreeDimensionalPreview ? () => setPreviewFileId(file.id) : undefined}
              />
            ) : (
              <FormControl sx={{ flex: 1 }}>
                <FormLabel>{tr('library.slice.plate-number')}</FormLabel>
                <Input type="number" slotProps={{ input: { min: 1, step: 1 } }} value={plateNumber} onChange={(event) => setPlateNumber(event.target.value)} />
              </FormControl>
            )
          )}
        </Stack>
      </Sheet>
      </>)}
      <StickySectionHeader spacing={1}>
        <Typography level="title-sm">{tr('library.slice.section-process')}</Typography>
      </StickySectionHeader>
      <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
        <Stack spacing={1}>
          <FormControl sx={{ flex: 1 }}>
            <FormLabel>{tr('library.slice.process-global')}</FormLabel>
            <Stack direction="row" spacing={1} alignItems="center">
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <ProcessPresetPicker
                  profiles={compatibleProcessProfiles}
                  value={selectedProcessProfile}
                  currentProfileId={currentProcessProfileId}
                  targetId={selectedSlicerTargetIdForGuards || null}
                  sourceFileId={file.id}
                  overrides={processSettingOverrides}
                  resolveConfig={resolveConfig}
                  modified={processChangedCount > 0}
                  onChange={(profileId, overrides) => {
                    settingsEditListenerRef.current?.()
                    processProfileSelectionTouchedRef.current = true
                    setProcessProfileId(profileId)
                    setProcessSettingOverrides(overrides)
                  }}
                />
              </Box>
              <Tooltip title={selectedProcessProfile
                ? (processChangedCount > 0 ? tr('library.slice.edit-process-settings-changed', { count: processChangedCount }) : tr('library.slice.edit-process-settings'))
                : tr('library.slice.choose-quality-first')}
              >
                <span>
                  <IconButton
                    size="sm"
                    variant="plain"
                    color="neutral"
                    disabled={!selectedProcessProfile || !selectedSlicerTargetIdForGuards}
                    onClick={() => setProcessSettingsDialogOpen(true)}
                    aria-label={tr('library.slice.edit-process-settings')}
                  >
                    <TuneRoundedIcon fontSize="small" />
                    {processChangedCount > 0 && (
                      <Chip size="sm" variant="solid" color="primary" sx={{ ml: 0.5 }}>{processChangedCount}</Chip>
                    )}
                  </IconButton>
                </span>
              </Tooltip>
              {/* Sits beside the process tune button because this is the panel that holds all
                  three catalogs' presets, so it is the one place a result for any of them can be
                  opened without guessing which preset the user meant. */}
              <Tooltip title={tr('library.slice.search-settings-tooltip')}>
                <span>
                  <IconButton
                    size="sm"
                    variant="plain"
                    color="neutral"
                    onClick={() => setSettingsSearchOpen(true)}
                    aria-label={tr('library.slice.search-all-settings')}
                  >
                    <SearchRoundedIcon fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
            </Stack>
            {replacedProcessProfileName && (
              <FormHelperText>{tr('library.slice.process-replaced', { name: replacedProcessProfileName })}</FormHelperText>
            )}
          </FormControl>
        </Stack>
      </Sheet>
      {(projectFilaments.length > 0 || showMaterialEditing) && (<>
          <StickySectionHeader spacing={1}>
            <Typography level="title-sm">{tr('library.materials.section')}</Typography>
            {/* Opens the picker; the slot is created only once a material is confirmed. */}
            {/* Beside Add material, not as a section of its own: this is an occasional housekeeping
                trip into the project file, not something to keep on screen while choosing materials.
                Hidden when the project carries none (most do), so it is never a dead affordance,
                and the count makes its presence the information. */}
            {/* One right-aligned group, so each control does not have to work out whether it is
                the first of them. The header is a single uniform-height row in a ~540px sidebar,
                and every header is the same height so pinned ones cover each other exactly (see
                StickySectionHeader), which means it cannot wrap. Secondary actions stay as icons
                with their names in tooltips. */}
            <Stack direction="row" spacing={0.5} alignItems="center" sx={{ ml: 'auto' }}>
            {embeddedPresets && onRemoveEmbeddedPreset && embeddedPresets.length > 0 && (
              // Icon + count rather than a labelled button: spelled out it took ~160px of a
              // ~540px sidebar (narrower again in the prepare-print dialog) and pushed the other
              // controls into wrapping. The count is still the information, now as a badge, with
              // the label in the tooltip.
              <Tooltip title={tr('library.presets.project-presets-count', { count: embeddedPresets.length })}>
                <Badge badgeContent={embeddedPresets.length} size="sm" color="neutral">
                  <IconButton
                    type="button"
                    size="sm"
                    variant="plain"
                    color="neutral"
                    aria-label={tr('library.presets.project-presets-count', { count: embeddedPresets.length })}
                    onClick={() => setProjectPresetsOpen(true)}
                  >
                    <InventoryRoundedIcon />
                  </IconButton>
                </Badge>
              </Tooltip>
            )}
            {showMaterialEditing && targetMode === 'realPrinter' && amsSyncOptions.length > 0 && (
              <Tooltip title={tr('library.materials.sync-with-ams')}>
                <IconButton
                  type="button"
                  size="sm"
                  variant="plain"
                  color="neutral"
                  aria-label={tr('library.materials.sync-with-ams')}
                  onClick={() => setSyncAmsOpen(true)}
                >
                  <SyncRoundedIcon />
                </IconButton>
              </Tooltip>
            )}
            {groupingToolheads && !forcedToolheadId && groupingFilaments.length > 1 && (
              <Tooltip title={tr('library.materials.group-tooltip')}>
                <IconButton
                  type="button"
                  size="sm"
                  variant="plain"
                  color="neutral"
                  aria-label={tr('library.materials.filament-grouping')}
                  onClick={() => setFilamentGroupingOpen(true)}
                >
                  <AccountTreeRoundedIcon />
                </IconButton>
              </Tooltip>
            )}
            {/* Beside the other material tools, not below the list. It is a materials-level action
                like the others, and the icon-only treatment keeps this compact header consistent.
                Still gated on there being a PAIR: one material has nothing to purge into, which is
                how BambuStudio gates it too. */}
            {flushVolumes && projectFilaments.length > 1 && (
              <Tooltip title={tr('library.flush.title')}>
                <IconButton
                  type="button"
                  size="sm"
                  variant="plain"
                  color="neutral"
                  aria-label={tr('library.flush.title')}
                  onClick={() => setFlushVolumesOpen(true)}
                >
                  <OpacityRoundedIcon />
                </IconButton>
              </Tooltip>
            )}
            {showMaterialEditing && mixedComponentOptions.length >= 2 && (
              <Tooltip title={mixLimitReached ? tr('library.materials.mixed-limit', { max: MAX_MIXED_FILAMENTS }) : tr('library.materials.add-mixed')}>
                <IconButton
                  type="button"
                  size="sm"
                  variant="plain"
                  color="neutral"
                  // Stays focusable, so the reason it is unavailable can still be read.
                  aria-disabled={mixLimitReached}
                  aria-label={tr('library.materials.add-mixed')}
                  onClick={() => { if (!mixLimitReached) setMixedFilamentTarget(null) }}
                >
                  <GradientRoundedIcon />
                </IconButton>
              </Tooltip>
            )}
            {controller.materialChangeError && <Alert color="danger">{controller.materialChangeError}</Alert>}
            {showMaterialEditing && (loadedMaterialsForAdd.length > 0 ? (
              // Same two choices the row swatch offers, for the same reason: a material the printer
              // is already holding should not have to be named by hand.
              <Dropdown>
                {/* `color` is explicit: Joy's Button defaults to primary but MenuButton to neutral,
                    so without it the same button changed tone the moment a printer was selected. */}
                <MenuButton size="sm" variant="soft" color="primary" disabled={materialLimitReached} startDecorator={<AddRoundedIcon />}>
                  {tr('common.add')}
                </MenuButton>
                <Menu
                  placement="bottom-end"
                  sx={{ zIndex: (theme) => theme.zIndex.tooltip, minWidth: 280, maxWidth: 'calc(100vw - 32px)', maxHeight: '60vh', overflowY: 'auto' }}
                >
                  <LoadedMaterialMenuItems
                    loaded={{
                      groups: groupSliceMaterialOptionsByGroup(loadedMaterialsForAdd),
                      trayMap: printerTrayMap,
                      onSelect: (option) => onAddFilament(addedChoiceFromOption(option))
                    }}
                    manualLabel={tr('library.materials.choose-manually')}
                    onChooseManually={() => setAddingMaterial(true)}
                  />
                </Menu>
              </Dropdown>
            ) : (
              <Button type="button" size="sm" variant="soft" disabled={materialLimitReached} startDecorator={<AddRoundedIcon />} onClick={() => setAddingMaterial(true)}>
                {tr('common.add')}
              </Button>
            ))}
            </Stack>
          </StickySectionHeader>
          <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
            <Stack spacing={0.75} ref={materialDrag.setContainerElement} sx={{ position: 'relative' }}>
              {projectFilaments.length === 0 && showMaterialEditing && (
                <Typography level="body-sm" textColor="text.tertiary">{tr('library.materials.empty')}</Typography>
              )}
              {hasUnprintableGrouping && (
                <Alert
                  color="danger"
                  variant="soft"
                  size="sm"
                  // With one nozzle of the print's size there is no other grouping to offer.
                  endDecorator={forcedToolhead ? undefined : (
                    <Button type="button" size="sm" variant="soft" color="danger" onClick={() => setFilamentGroupingOpen(true)}>
                      {tr('library.materials.grouping-regroup')}
                    </Button>
                  )}
                >
                  <Stack spacing={0.25}>
                    {unprintableGrouping.map((issue) => (
                      <span key={issue.filamentId}>
                        {tr('library.materials.grouping-cannot-print', { nozzle: issue.toolheadLabel, material: issue.filamentLabel })}
                      </span>
                    ))}
                  </Stack>
                </Alert>
              )}
              {brokenMixes.some((broken) => broken.stopsThisSlice) && (
                // Said in the list itself, because a mix that stops the slice has to explain
                // itself, and a tooltip on its row cannot be read on a touch screen.
                <Alert color="danger" variant="soft" size="sm">
                  <Stack spacing={0.25}>
                    {brokenMixes.filter((broken) => broken.stopsThisSlice).map((broken) => (
                      <span key={broken.projectFilamentId}>
                        {tr('slicing.disabled.broken-mix', { number: broken.number, problem: broken.text })}
                      </span>
                    ))}
                  </Stack>
                </Alert>
              )}
              {hotendGroupingHandedOver && (
                <Typography level="body-xs" textColor="text.tertiary">{tr('slicing.progress.hotend-grouping-handed-over')}</Typography>
              )}
              {forcedToolhead && (
                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('library.materials.grouping-single-nozzle', { nozzle: forcedToolhead.label, size: nozzleDiameter })}
                </Typography>
              )}
              {groupingToolheads && !forcedToolhead && groupingFilaments.length > 1 && (filamentGroupingByHand ? (
                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('library.materials.grouping-by-hand-caption')}{' '}
                  <Link component="button" type="button" level="body-xs" onClick={handFilamentGroupingToSlicer}>
                    {tr('library.materials.grouping-let-slicer-choose')}
                  </Link>
                </Typography>
              ) : (
                <Typography level="body-xs" textColor="text.tertiary">{tr('library.materials.grouping-automatic-caption')}</Typography>
              ))}
              {projectFilaments.map((filament, filamentIndex) => {
                const chosenOptionId = filamentMaterialOptionIds[filament.projectFilamentId]
                const selectedOption = materialOptions.find((option) => option.id === chosenOptionId) ?? null
                const selectionProblem = filament.mixedFilament || selectedOption
                  ? null
                  : chosenOptionId ? 'unavailable' : 'unselected'
                const typeFilter = filamentMaterialTypeFilters[filament.projectFilamentId] ?? selectedOption?.materialType ?? ''
                const selectedToolheadId = groupedToolheadIds[filament.projectFilamentId] ?? ''
                // While the slicer chooses, where the file last put this material: drawn as an outline.
                const recordedToolheadId = filamentGroupingByHand ? '' : recordedToolheadIds[filament.projectFilamentId] ?? ''
                const useToolheadButtonSet = materialToolheadOptions.length === 2
                const normalizedColor = normalizeSliceFilamentColor(filamentColors[filament.projectFilamentId] ?? filament.color)
                // Same family derivation as the color picker, so the swatch's colour NAME
                // matches what the expanded dialog will show. Display only, in the shown language.
                const colorName = filamentColorDisplayName(resolveProjectFilamentColorName({
                  color: normalizedColor,
                  filamentName: [selectedOption?.brand, (selectedOption?.material ?? selectedOption?.materialType ?? typeFilter) || filament.label].filter(Boolean).join(' ') || null,
                  filamentType: (selectedOption?.materialType ?? typeFilter) || filament.label
                })) ?? normalizedColor.toUpperCase()
                const presetName = selectionProblem
                  ? tr('library.materials.choose-filament')
                  : selectedOption ? (selectedOption.presetLabel ?? selectedOption.label) : filament.label
                const presetUnmatched = Boolean(selectedOption && selectedOption.source !== 'manual' && !selectedOption.profileId)
                // What the printer currently has loaded for this slot, in the priority order the
                // pickers use. Empty for a manual-profile target, which is exactly when the swatch
                // has nothing to list and falls back to opening the dialog on click.
                const loadedMaterialsForFilament = targetMode === 'realPrinter'
                  ? prioritizeLoadedMaterialOptionsForFilament(loadedMaterialOptions, filament.nozzleId ?? null)
                  : []
                return (
                  <Stack
                    key={filament.projectFilamentId}
                    ref={(element: HTMLElement | null) => materialDrag.setTileElement(filamentIndex, element)}
                    direction="row"
                    alignItems="center"
                    sx={{
                      flexWrap: 'wrap',
                      columnGap: 0.75,
                      rowGap: 0.5,
                      // Reorder feedback matches the plate strip: dim the row being dragged; the
                      // landing position is the caret drawn in the target gap.
                      ...(materialDrag.drag?.itemIndex === filamentIndex ? { opacity: 0.45 } : {})
                    }}
                  >
                    {showMaterialReorder && (
                      // Dedicated handle rather than whole-row drag: unlike a plate tile, the row
                      // is made of interactive controls, and arming a drag from a button press
                      // would eat their clicks. Hold-to-drag on touch, per the shared hook.
                      <Box
                        onPointerDown={(event) => materialDrag.handleTilePointerDown(filamentIndex, event)}
                        onClick={(event) => { if (materialDrag.shouldSuppressClick()) event.stopPropagation() }}
                        aria-label={tr('library.materials.reorder', { number: filamentIndex + 1 })}
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          flexShrink: 0,
                          cursor: 'grab',
                          color: 'text.tertiary',
                          // The handle is a drag surface: without this, touch presses pick native
                          // scrolling before the hold timer can arm the drag.
                          touchAction: 'none',
                          '&:hover': { color: 'text.secondary' }
                        }}
                      >
                        <DragIndicatorRoundedIcon fontSize="small" />
                      </Box>
                    )}
                    {filament.mixedFilament ? (
                      <Tooltip
                        title={describeBrokenMix(brokenMixById.get(filament.projectFilamentId))}
                      >
                      <Button
                        type="button"
                        size="sm"
                        variant="soft"
                        // A mix with something wrong stands out, and says what on hover or focus:
                        // red when it stops this slice, amber when it is only worth knowing.
                        color={brokenMixColor(brokenMixById.get(filament.projectFilamentId))}
                        startDecorator={(
                          <Box sx={{ width: 18, height: 18, borderRadius: '50%', bgcolor: normalizedColor, border: '1px solid', borderColor: 'divider' }} />
                        )}
                        onClick={() => setMixedFilamentTarget(filament.projectFilamentId)}
                        // As wide, as tall and in the same text size as the material rows (`MaterialSwatchButton`).
                        sx={{ flex: '1 1 140px', justifyContent: 'flex-start', minWidth: 0, height: 'var(--Input-minHeight, 2.25rem)', minHeight: 0, px: 1, fontSize: 'xs' }}
                      >
                        {/* Its number is how the objects name it, and its parts tell two mixes apart. */}
                        <Box component="span" sx={{ mr: 0.75 }}>{filamentIndex + 1}</Box>
                        {tr('library.materials.mixed-label', { label: mixTypeLabel(filament.mixedFilament.componentIds, mixedComponentOptions) ?? filament.label })}
                        <Box component="span" sx={{ ml: 0.75, fontWeight: 'normal', whiteSpace: 'nowrap' }}>
                          {filament.mixedFilament.componentIds
                            .map((id) => projectFilaments.findIndex((entry) => entry.projectFilamentId === id) + 1)
                            .map((number) => number > 0 ? number : '?')
                            .join(' + ')}
                        </Box>
                      </Button>
                      </Tooltip>
                    ) : (
                      <MaterialSwatchButton
                        filamentIndex={filamentIndex}
                        presetName={presetName}
                        fullPresetName={selectedOption?.profileId ? selectedOption.material : null}
                        colorName={colorName}
                        color={normalizedColor}
                        presetUnmatched={presetUnmatched}
                        selectionProblem={selectionProblem}
                        selectedMaterialOptionId={selectedOption?.id ?? null}
                        loadedMaterials={loadedMaterialsForFilament.length > 0
                          ? {
                              groups: groupSliceMaterialOptionsByGroup(loadedMaterialsForFilament),
                              trayMap: printerTrayMap,
                              // Through the controller (not the picker Modal) so the editor's dirty
                              // flag and undo see the pick without the materialEditListenerRef detour.
                              onSelect: (option) => handleMaterialOptionChange(filament.projectFilamentId, option)
                            }
                          : null}
                        onOpenMaterialDialog={() => setMaterialDialogFilamentId(filament.projectFilamentId)}
                      />
                    )}
                    {/* A mix has no settings of its own; the gap keeps its row in line with the others. */}
                    {filament.mixedFilament && <Box aria-hidden sx={{ width: '2rem', flexShrink: 0 }} />}
                    {!filament.mixedFilament && materialToolheadOptions.length > 0 && !forcedToolheadId && (useToolheadButtonSet ? (
                      <ButtonGroup
                        size="sm"
                        // Soft group with a solid selected button (the GizmoToolbar pattern).
                        variant="soft"
                        aria-label={tr('library.materials.nozzle-for', { number: filamentIndex + 1 })}
                        sx={{
                          '--ButtonGroup-radius': 'var(--joy-radius-sm)',
                          flexShrink: 0,
                          // Padding is pinned on the BUTTONS, not through `& > *`: at that
                          // specificity Joy's own per-variant padding still won for the soft
                          // children (12px) while the solid one took the 8px, so choosing a nozzle
                          // shrank the group by ~9px and the row jumped. Measured, not guessed:
                          // the earlier note here blamed borders, which account for under 1.5px.
                          '& .MuiButton-root': { minWidth: 0, paddingInline: '8px' }
                        }}
                      >
                        {[...materialToolheadOptions].sort((left, right) => {
                          const rank = (position: 'left' | 'right' | 'single' | null | undefined) => position === 'left' ? 0 : position === 'right' ? 1 : 2
                          return rank(left.position) - rank(right.position)
                        }).map((toolhead) => {
                          // Single-letter labels keep the row compact; the full label rides the tooltip.
                          const buttonLabel = toolhead.position === 'left'
                            ? 'L'
                            : toolhead.position === 'right'
                              ? 'R'
                              : toolhead.label
                          const selected = selectedToolheadId === toolhead.id
                          const recorded = !selected && recordedToolheadId === toolhead.id
                          return (
                            <Button
                              key={toolhead.id}
                              type="button"
                              variant={selected ? 'solid' : 'soft'}
                              color={selected ? 'primary' : 'neutral'}
                              // Only a ring, on the unpicked colours, so it cannot be taken for a pick. An
                              // inset ring rather than the outlined variant, so the button keeps its size.
                              sx={recorded ? { boxShadow: 'inset 0 0 0 1px var(--joy-palette-primary-400)' } : undefined}
                              aria-pressed={selected}
                              aria-label={toolhead.label}
                              onClick={() => pickFilamentToolhead(filament.projectFilamentId, toolhead.id)}
                              title={toolhead.label}
                            >
                              {buttonLabel}
                            </Button>
                          )
                        })}
                      </ButtonGroup>
                    ) : (
                      <Select<string>
                        size="sm"
                        value={selectedToolheadId || null}
                        placeholder={tr('library.materials.nozzle')}
                        slotProps={{ button: { 'aria-label': tr('library.materials.nozzle-for', { number: filamentIndex + 1 }) } }}
                        sx={{ flexShrink: 0, minWidth: 96 }}
                        onChange={(_event, value) => {
                          if (value) pickFilamentToolhead(filament.projectFilamentId, value)
                        }}
                      >
                        {materialToolheadOptions.map((toolhead) => (
                          <Option key={toolhead.id} value={toolhead.id}>{toolhead.label}</Option>
                        ))}
                      </Select>
                    ))}
                    {!filament.mixedFilament && materialNozzleSizes?.byId && (
                      <MaterialNozzleSizeSelect
                        filamentIndex={filamentIndex}
                        projectFilamentId={filament.projectFilamentId}
                        option={selectedOption}
                        nozzleSizes={materialNozzleSizes}
                      />
                    )}
                    {!filament.mixedFilament && (
                      <FilamentTuneButton
                        filamentIndex={filamentIndex}
                        projectFilamentId={filament.projectFilamentId}
                        selectedOption={materialNozzleSizes?.sizedOption(filament.projectFilamentId, selectedOption) ?? selectedOption}
                        slicerTargetId={selectedSlicerTargetIdForGuards}
                        sourceFileId={file.id}
                        resolveConfig={resolveFilamentConfig}
                        overrides={filamentSettingOverridesById[filament.projectFilamentId] ?? {}}
                        onOpen={() => openFilamentSettings(filament.projectFilamentId)}
                      />
                    )}
                    {!filament.mixedFilament && renderMaterialStatus?.({
                      projectFilamentId: filament.projectFilamentId,
                      selectedOption,
                      explicitSettings: filamentSettingOverridesById[filament.projectFilamentId] ?? {}
                    })}
                    {showMaterialEditing && (() => {
                      const usedByMixedFilament = projectFilaments.some((candidate) =>
                        candidate.mixedFilament?.componentIds.includes(filament.projectFilamentId))
                      const inUse = (filamentInUse?.(filament.projectFilamentId) ?? false) || usedByMixedFilament
                      const supportOnly = filamentSupportOnly?.(filament.projectFilamentId) ?? false
                      const removeDisabled = projectFilaments.length <= 1
                      const removeTitle = removeDisabled ? tr('library.materials.remove-needs-one') : tr('library.materials.remove')
                      return (
                        <Tooltip title={removeTitle}>
                          <span>
                            <IconButton
                              size="sm"
                              variant="plain"
                              color="danger"
                              disabled={removeDisabled}
                              onClick={() => {
                                if (inUse || supportOnly || filamentRemovalNeedsReplacement?.(filament.projectFilamentId)) setRemovingMaterialId(filament.projectFilamentId)
                                else onRemoveFilament(filament.projectFilamentId)
                              }}
                              aria-label={tr('library.materials.remove-numbered', { number: filamentIndex + 1 })}
                            >
                              <DeleteRoundedIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      )
                    })()}
                  </Stack>
                )
              })}
              {/* Insertion caret: drawn in the gap the drop would land in (plate-strip pattern).
                  Rendered last with zeroed margins so the Stack's sibling spacing never shifts a
                  row; positioned in the Stack's content coordinates. */}
              <ListReorderCaret setCaretElement={materialDrag.setCaretElement} />
            </Stack>
          </Sheet>
      </>)}
      <RemoveMaterialDialog
        materialId={removingMaterialId}
        filaments={projectFilaments}
        colors={filamentColors}
        onClose={closeRemoveMaterial}
        onRemove={onRemoveFilament}
      />
      {showInlineObjects && hasPlateObjects && (<>
          <StickySectionHeader><Typography level="title-sm">{tr('library.objects.section')}</Typography></StickySectionHeader>
          <Sheet variant="outlined" sx={{ p: 0.5, borderRadius: 'sm' }}>
            <List size="sm" sx={{ '--ListItem-minHeight': '2.25rem' }}>
              {plateObjects.map((object) => {
                const printing = selectedSliceObjectIds.has(object.id)
                const overrideCount = Object.keys(perObjectSettings?.value[String(object.id)] ?? {}).length
                return (
                  <ListItem key={object.id}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ width: '100%', minWidth: 0 }}>
                      <Tooltip title={printing ? (flow === 'print' ? tr('library.objects.will-print') : tr('library.objects.will-slice')) : tr('library.objects.skipped')} variant="soft">
                        <Switch
                          size="sm"
                          checked={printing}
                          onChange={() => onToggleSliceObject(object.id)}
                          slotProps={{ input: { 'aria-label': tr('library.objects.include', { name: object.name }) } }}
                          sx={{ flexShrink: 0 }}
                        />
                      </Tooltip>
                      <Typography level="body-sm" noWrap sx={{ flex: 1, minWidth: 0, opacity: printing ? 1 : 0.5 }}>
                        {object.name}
                      </Typography>
                      <SettingsTuneButton
                        changedCount={overrideCount}
                        title={selectedProcessProfile ? tr('library.objects.per-object-settings') : tr('library.slice.choose-quality-first')}
                        ariaLabel={tr('library.objects.per-object-settings-for', { name: object.name })}
                        disabled={!selectedProcessProfile || !selectedSlicerTargetIdForGuards}
                        onClick={() => openSliceObjectSettings(object.id, object.name)}
                      />
                    </Stack>
                  </ListItem>
                )
              })}
            </List>
          </Sheet>
          {selectedSliceObjectIds.size < plateObjects.length && (
            <Typography level="body-xs" sx={{ color: selectedSliceObjectIds.size === 0 ? 'danger.500' : 'text.tertiary' }}>
              {selectedSliceObjectIds.size === 0
                ? (flow === 'print' ? tr('library.objects.select-one-print') : tr('library.objects.select-one-slice'))
                : flow === 'print'
                  ? tr('library.objects.count-will-print', { selected: selectedSliceObjectIds.size, count: plateObjects.length })
                  : tr('library.objects.count-will-slice', { selected: selectedSliceObjectIds.size, count: plateObjects.length })}
            </Typography>
          )}
      </>)}
      {showInlineObjects && plateGcode && (
        <>
          {/* A single material has nothing to change to; pauses apply regardless. */}
          {plateGcode.filamentOptions.length > 1 && (
            <PlateFilamentChangesSection
              isIgnored={materialNozzleSizes?.isMixed}
              changes={plateGcode.filamentChanges}
              filamentOptions={plateGcode.filamentOptions}
              onChange={plateGcode.onFilamentChangesChange}
            />
          )}
          <PlatePausesSection pauses={plateGcode.pauses} onChange={plateGcode.onPausesChange} />
        </>
      )}
      {materialDialogFilamentId != null && (() => {
        // Deriving here (not stored) keeps the dialog live against the controller: an edit that
        // lands while it is open updates type/preset/color in place, and a filament removed out
        // from under it (editor undo) simply renders nothing.
        const filamentIndex = projectFilaments.findIndex((entry) => entry.projectFilamentId === materialDialogFilamentId)
        const filament = filamentIndex >= 0 ? projectFilaments[filamentIndex] : null
        if (!filament) return null
        const selectedOption = materialOptions.find((option) => option.id === filamentMaterialOptionIds[filament.projectFilamentId]) ?? null
        const typeFilter = filamentMaterialTypeFilters[filament.projectFilamentId] ?? selectedOption?.materialType ?? ''
        return (
          <MaterialEditDialog
            filamentIndex={filamentIndex}
            filamentLabel={filament.label}
            typeFilter={typeFilter}
            typeOptions={resolveMaterialTypeOptions(materialOptions)}
            onTypeFilterChange={(value) => setFilamentMaterialTypeFilters((current) => ({ ...current, [filament.projectFilamentId]: value }))}
            materialOptions={narrowMaterialOptions(materialOptions, typeFilter)}
            selectedOption={selectedOption}
            onMaterialOptionChange={(option) => handleMaterialOptionChange(filament.projectFilamentId, option)}
            color={normalizeSliceFilamentColor(filamentColors[filament.projectFilamentId] ?? filament.color)}
            onColorChange={(color) => setFilamentColors((current) => ({ ...current, [filament.projectFilamentId]: normalizeSliceFilamentColor(color) }))}
            onClose={() => setMaterialDialogFilamentId(null)}
          />
        )
      })()}
      {printerPickerOpen && (
        <PrinterPickerDialog
          open
          entries={printers.map((printer) => ({ printer }))}
          selectedPrinterId={selectedPrinter?.id ?? null}
          onSelect={selectPrinter}
          onClose={() => setPrinterPickerOpen(false)}
          anyOption={{ label: tr('library.slice.any-printer'), description: tr('library.slice.any-printer-description') }}
        />
      )}
      {settingsSearchOpen && (
        <LazyDialogBoundary name="settings search" pendingLabel={tr('library.slice.lazy.opening-settings-search')} failureTitle={tr('library.slice.lazy.failed-settings-search')} onClose={() => setSettingsSearchOpen(false)}>
          <SettingsSearchDialog
            showDeveloperOptions={showDeveloperOptions}
            unavailableKinds={settingsSearchUnavailable}
            onSelect={openSearchResult}
            onClose={() => setSettingsSearchOpen(false)}
          />
        </LazyDialogBoundary>
      )}
      {printerPresetDialogOpen && selectedMachineProfile && (
        // Code-split like every other host of the settings dialogs: it pulls in the whole machine
        // settings catalog. The boundary's own dismiss clears the search key as well: when the chunk
        // fails the dialog behind it never mounts, so its `onClose` never runs and a stale key would
        // pre-filter the next settings dialog opened by hand.
        <LazyDialogBoundary name="printer settings" pendingLabel={tr('library.slice.lazy.opening-printer-settings')} failureTitle={tr('library.slice.lazy.failed-printer-settings')} onClose={() => { setPrinterPresetDialogOpen(false); setSettingsSearchKey(null) }}>
          <MachineSettingsDialog
            open
            onClose={() => { setPrinterPresetDialogOpen(false); setSettingsSearchKey(null) }}
            slicerTargetId={selectedSlicerTargetIdForGuards}
            machineProfileId={selectedMachineProfile.id}
            machineProfileName={selectedMachineProfile.name}
            onPresetSaved={controller.refreshSlicingPresets}
            canEditOriginal={selectedMachineProfile.source === 'custom'}
            // Mirrors the process and filament dialogs: only the EDITOR saves into the project.
            // The prepare-print dialog's edit rides that one slice, so promising "this project"
            // there would be a lie.
            applyScope={mode === 'editor' ? 'project' : 'slice'}
            initialOverrides={machineSettingOverrides}
            initialQuery={settingsSearchKey ?? undefined}
            onApply={(overrides) => {
              // Snapshot the pre-edit machine state for undo/dirty (no-op outside the editor),
              // exactly as the process dialog and the material pickers do.
              settingsEditListenerRef.current?.()
              setMachineSettingOverrides(overrides)
            }}
          />
        </LazyDialogBoundary>
      )}
      {flushVolumes && flushVolumesOpen && (
        <FlushVolumesDialog
          open
          onClose={() => setFlushVolumesOpen(false)}
          context={flushVolumes.context}
          // The SESSION's materials, not the project's: a material added or reordered this session
          // is what the user is looking at, and it is what the save will bake. `isSupport` still
          // comes from the project by slot, a material added this session has no stored flag, and
          // false is right for it.
          filaments={projectFilaments.map((filament, index): FlushGridFilament => ({
            slot: index + 1,
            color: normalizeSliceFilamentColor(filamentColors[filament.projectFilamentId] ?? filament.color),
            label: filament.label,
            isSupport: flushVolumes.context.filamentIsSupport[index] ?? false
          }))}
          extruderLabels={materialToolheadOptions.map((toolhead) => toolhead.label)}
          datasets={flushVolumes.datasets}
          calibration={flushVolumes.calibration}
          value={flushVolumes.value}
          onRepair={flushVolumes.onRepair}
          onApply={(next) => {
            flushVolumes.onChange(next)
            setFlushVolumesOpen(false)
          }}
        />
      )}
      {groupingToolheads && filamentGroupingOpen && (
        <FilamentGroupingDialog
          open
          filaments={groupingFilaments}
          toolheads={groupingToolheads}
          initialAssignments={groupedToolheadIds}
          groupedByHand={filamentGroupingByHand}
          profiles={groupingProfiles}
          flushVolumes={groupingFlushMatrix}
          qualityAvailable={groupingToolheads[0].extruderType !== groupingToolheads[1].extruderType}
          matchAvailable={!filamentTrackSwitchReady && groupingFilaments.some((filament) => Boolean(filament.loadedToolheadId))}
          onClose={() => setFilamentGroupingOpen(false)}
          onApply={(nextAssignments) => {
            settingsEditListenerRef.current?.()
            if (nextAssignments) setFilamentToolheadIds(nextAssignments)
            else handFilamentGroupingToSlicer()
            setFilamentGroupingOpen(false)
          }}
        />
      )}
      {mixedFilamentTarget !== undefined && (
        <MixedFilamentDialog
          key={mixedFilamentTarget ?? 'new'}
          open
          components={mixedComponentOptions}
          editing={editingMixedFilament}
          slicerTargetId={selectedSlicerTargetIdForGuards || null}
          measuredMixesPath={controller.measuredMixesPath}
          paletteKit={showMaterialEditing ? palettePresetOffer : undefined}
          onAddMaterials={onAddFilament}
          onClose={() => setMixedFilamentTarget(undefined)}
          onApply={(choice, replacedMaterialId) => {
            // The engine's mixed-gradient path is gated by this process option. Enabling the
            // visible gradient is the user's explicit choice, so author the matching process
            // setting in the same undo step instead of saving a gradient the slicer ignores.
            const enableGradient = () => {
              if (choice.mixedFilament.gradient) {
                setProcessSettingOverrides((current) => ({ ...current, enable_mixed_color_sublayer: '1' }))
              }
            }
            if (replacedMaterialId === null) {
              onUpsertMixedFilament(choice)
              enableGradient()
            } else {
              // "Use the mix instead of this material": the mix is added and the material removed
              // in one edit. The gradient setting waits for that edit, because a process change
              // made first would cancel it while the process settings are still loading.
              onReplaceWithMixedFilament(choice, replacedMaterialId, enableGradient)
            }
            setMixedFilamentTarget(undefined)
          }}
        />
      )}
      {syncAmsOpen && (
        <SyncAmsDialog
          printerModel={selectedPrinterModel}
          materials={syncMaterials}
          unusedIds={syncUnusedIds}
          options={amsSyncOptions}
          choiceOf={addedChoiceFromOption}
          overrideBlocked={syncWouldOrphanObject}
          onClose={() => setSyncAmsOpen(false)}
          onSync={(entries) => {
            onSyncFilaments(entries)
            setSyncAmsOpen(false)
          }}
        />
      )}
      {hasProjectPresets && (
        <ProjectPresetsDialog
          open={projectPresetsOpen}
          onClose={() => setProjectPresetsOpen(false)}
          presets={embeddedPresets ?? []}
          onRemove={onRemoveEmbeddedPreset!}
        />
      )}
      {addingMaterial && (
        <AddMaterialDialog
          filamentIndex={projectFilaments.length}
          materialOptions={materialOptions}
          onAdd={(choice) => { onAddFilament(choice); setAddingMaterial(false) }}
          onCancel={() => setAddingMaterial(false)}
        />
      )}
      </>)}
    </>
  )
})

/**
 * Material "tune" button + pre-open changed-values badge. Its own component (rather than inline in
 * the material row map) so the per-material resolve hook is legal; the badge counts how far the
 * material's FINAL sliced values (embedded config + session overrides) differ from the external
 * preset: same math as the FilamentSettingsDialog, so badge and dialog always agree.
 */
function FilamentTuneButton(props: {
  filamentIndex: number
  projectFilamentId: number
  selectedOption: SliceMaterialOption | null
  slicerTargetId: string
  sourceFileId: string
  /** Anonymous resolver (public editor); when set the badge resolves without a workspace/server file. */
  resolveConfig?: FilamentConfigResolver
  overrides: Record<string, string | string[]>
  onOpen: () => void
}): JSX.Element {
  const { tr } = useTr()
  const { filamentIndex, projectFilamentId, selectedOption, slicerTargetId, sourceFileId, resolveConfig, overrides, onOpen } = props
  // The tune dialog needs a resolvable filament profile id: the option's own profileId
  // (builtin/custom), or the underlying id for a project-embedded profile (option id =
  // `profile:<profileId>`). A loaded material with no matched preset has neither, so editing is
  // disabled until one is picked.
  const filamentProfileId = selectedOption?.profileId
    ?? (selectedOption?.id.startsWith('profile:') ? selectedOption.id.slice('profile:'.length) : null)
  const changedCount = useFilamentChangedCount({ slicerTargetId, filamentProfileId, sourceFileId, projectFilamentId, overrides, resolveConfig })
  return (
    <SettingsTuneButton
      changedCount={changedCount}
      title={filamentProfileId
        ? (changedCount > 0 ? tr('library.materials.edit-filament-settings-changed', { count: changedCount }) : tr('library.materials.edit-filament-settings'))
        : tr('library.materials.choose-profile-first')}
      ariaLabel={tr('library.materials.edit-filament-settings-for', { number: filamentIndex + 1 })}
      disabled={!filamentProfileId || !slicerTargetId}
      onClick={onOpen}
    />
  )
}

type ProjectFilament = SliceSettingsController['projectFilaments'][number]
type ShownBrokenMix = BrokenMix & { text: string; stopsThisSlice: boolean }

/** What a mix's row says on hover or focus when something is wrong with it. */
function describeBrokenMix(broken: ShownBrokenMix | undefined): string {
  if (!broken) return ''
  // A problem that never stops a slice is said as it is, not as "cannot be printed".
  return broken.stopsSlice === 'never' ? broken.text : tr('library.materials.mixed-broken', { problem: broken.text })
}

function brokenMixColor(broken: ShownBrokenMix | undefined): 'danger' | 'warning' | 'neutral' {
  if (!broken) return 'neutral'
  return broken.stopsThisSlice ? 'danger' : 'warning'
}
type FlushVolumeController = SliceSettingsController['flushVolumes']

interface EditingMixedMaterialInputs {
  targetId: number | null | undefined
  projectFilaments: ProjectFilament[]
  colors: Record<number, string>
  materialTypeFilters: Record<number, string>
}

/** Resolves the virtual slot being edited; new and stale targets both return null. */
function resolveEditingMixedMaterial(
  inputs: EditingMixedMaterialInputs
): MixedMaterialChoice | null {
  if (inputs.targetId == null) {
    return null
  }

  const filament = inputs.projectFilaments.find(
    (candidate) => candidate.projectFilamentId === inputs.targetId
  )

  if (!filament?.mixedFilament) {
    return null
  }

  return {
    projectFilamentId: filament.projectFilamentId,
    color: normalizeSliceFilamentColor(
      inputs.colors[filament.projectFilamentId] ?? filament.color
    ),
    type: inputs.materialTypeFilters[filament.projectFilamentId] ?? filament.label,
    mixedFilament: filament.mixedFilament
  }
}

interface GroupingFilamentInputs {
  projectFilaments: ProjectFilament[]
  materialOptions: SliceMaterialOption[]
  loadedMaterialOptions: SliceMaterialOption[]
  materialOptionIds: Record<number, string>
  colors: Record<number, string>
  settingOverridesById: Record<number, Record<string, string | string[]>>
  filamentSupportOnly: SliceSettingsController['filamentSupportOnly']
  flushVolumes: FlushVolumeController
}

/**
 * Adapts editable project materials to the grouping solver's stable input.
 * Virtual mixtures are intentionally omitted because only their physical
 * components map to toolheads in the authored 3MF.
 */
function buildGroupingFilaments(inputs: GroupingFilamentInputs): GroupingFilament[] {
  const filaments: GroupingFilament[] = []

  inputs.projectFilaments.forEach((filament, index) => {
    if (filament.mixedFilament) {
      return
    }

    const selectedOption = inputs.materialOptions.find(
      (option) => option.id === inputs.materialOptionIds[filament.projectFilamentId]
    ) ?? null

    filaments.push({
      id: filament.projectFilamentId,
      projectFilamentId: filament.projectFilamentId,
      label: tr('editor.material.row-with-label', { number: index + 1, label: selectedOption?.materialType ?? filament.label }),
      color: normalizeSliceFilamentColor(
        inputs.colors[filament.projectFilamentId] ?? filament.color
      ),
      profileId: selectedOption?.profileId ?? null,
      loadedToolheadId: findLoadedToolheadId(selectedOption, inputs.loadedMaterialOptions),
      spoolToolheadId: selectedOption?.toolheadId ?? null,
      supportOnly: inputs.filamentSupportOnly?.(filament.projectFilamentId)
        ?? inputs.flushVolumes?.context.filamentIsSupport[index]
        ?? false,
      overrides: inputs.settingOverridesById[filament.projectFilamentId] ?? {}
    })
  })

  return filaments
}

/**
 * Resolves the nozzle that already carries a selected material. A directly
 * selected tray wins; otherwise matching prefers preset identity and falls
 * back to the visible material type and colour.
 */
function findLoadedToolheadId(
  selectedOption: SliceMaterialOption | null,
  loadedOptions: SliceMaterialOption[]
): string | null {
  if (selectedOption?.toolheadId) {
    return selectedOption.toolheadId
  }

  const matchingLoadedOption = loadedOptions.find((loadedOption) => {
    if (!loadedOption.toolheadId) {
      return false
    }

    const sameProfile = Boolean(
      selectedOption?.profileId
      && loadedOption.profileId === selectedOption.profileId
    )
    const sameMaterialAndColor = Boolean(
      selectedOption
      && selectedOption.materialType === loadedOption.materialType
      && normalizeSliceFilamentColor(selectedOption.color)
        === normalizeSliceFilamentColor(loadedOption.color)
    )

    return sameProfile || sameMaterialAndColor
  })

  return matchingLoadedOption?.toolheadId ?? null
}

/**
 * Describes a dual-toolhead printer in slicer-extruder order. X2D is the only
 * supported model with different extruder types, and its Bowden side is the
 * quality mode's preferred support extruder.
 */
function buildGroupingToolheads(
  materialToolheads: SliceSettingsController['materialToolheadOptions'],
  selectedPrinterModel: string
): [GroupingToolhead, GroupingToolhead] | null {
  if (materialToolheads.length !== 2) {
    return null
  }

  const hasDifferentExtruderTypes = canonicalBambuModelKey(selectedPrinterModel) === 'X2D'
  const mappedToolheads = materialToolheads.map((toolhead, printableBitIndex): GroupingToolhead => {
    const usesBowdenExtruder = hasDifferentExtruderTypes && printableBitIndex === 1

    return {
      id: toolhead.id,
      label: toolhead.label,
      printableBitIndex,
      nozzleFlow: toolhead.nozzleFlow,
      extruderType: usesBowdenExtruder ? 'bowden' : 'direct',
      preferSupport: usesBowdenExtruder
    }
  })

  return [mappedToolheads[0]!, mappedToolheads[1]!]
}

interface GroupingFlushMatrixInputs {
  groupingFilaments: GroupingFilament[]
  projectFilaments: ProjectFilament[]
  colors: Record<number, string>
  flushVolumes: FlushVolumeController
}

/**
 * Builds the pairwise purge cost used by the grouping solver. Stored or
 * suggested per-extruder matrices are averaged; projects without purge context
 * use the same colour formula as the flush-volume editor.
 */
function buildGroupingFlushMatrix(inputs: GroupingFlushMatrixInputs): number[][] | null {
  if (inputs.groupingFilaments.length < 2) {
    return null
  }

  if (!inputs.flushVolumes) {
    return buildColorBasedGroupingFlushMatrix(inputs.groupingFilaments)
  }

  const blocks = inputs.flushVolumes.value?.matrix
    ?? inputs.flushVolumes.context.storedBlocks
    ?? suggestProjectFlushVolumes({
      context: inputs.flushVolumes.context,
      colors: inputs.projectFilaments.map((filament) => normalizeSliceFilamentColor(
        inputs.colors[filament.projectFilamentId] ?? filament.color
      )),
      datasets: inputs.flushVolumes.datasets
    })

  const projectPositions = inputs.groupingFilaments.map((filament) => (
    inputs.projectFilaments.findIndex(
      (candidate) => candidate.projectFilamentId === filament.id
    )
  ))

  return projectPositions.map((fromIndex) => (
    projectPositions.map((toIndex) => averageFlushVolume(blocks, fromIndex, toIndex))
  ))
}

/** Creates a purge-cost matrix when no engine or stored matrix is available. */
function buildColorBasedGroupingFlushMatrix(filaments: GroupingFilament[]): number[][] {
  const colors = filaments.map((filament) => groupingRgb(filament.color))

  return colors.map((fromColor, fromIndex) => (
    colors.map((toColor, toIndex) => {
      if (fromIndex === toIndex) {
        return 0
      }

      return calcFlushVolumeFromColor(fromColor, toColor, 0, null)
    })
  ))
}

/** Averages one transition across the printer's per-extruder purge matrices. */
function averageFlushVolume(
  blocks: number[][][],
  fromIndex: number,
  toIndex: number
): number {
  const values = blocks
    .map((block) => block[fromIndex]?.[toIndex])
    .filter((value): value is number => Number.isFinite(value))

  if (values.length === 0) {
    return 0
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** Parse the panel's normalized six-digit swatch for the formula-only grouping fallback. */
function groupingRgb(color: string): { r: number; g: number; b: number } {
  const normalized = normalizeSliceFilamentColor(color).replace(/^#/, '')
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16)
  }
}

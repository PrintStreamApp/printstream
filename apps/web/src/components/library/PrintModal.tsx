/**
 * Print dialog stack extracted from `pages/LibraryView.tsx`.
 *
 * Owns the multi-printer "Send to printer" flow (`PrintModal`) and its
 * supporting render pieces: the per-printer AMS/external tray mapping editor
 * (`PrinterMapping`), the slot option label with remaining/compatibility
 * decorators (`SlotOptionLabel`), and the small inline glyph components. Pure
 * tray/compatibility derivations live in `../../lib/libraryViewHelpers`; this
 * file only owns the dialog's React surface.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  DialogActions,
  ModalClose,
  Sheet,
  Stack,
  Typography
} from '@mui/joy'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import ContentCutRoundedIcon from '@mui/icons-material/ContentCutRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import ViewInArRoundedIcon from '@mui/icons-material/ViewInArRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  FilamentCompatibilityIssue,
  LibraryFile,
  NozzleDiameterCompatibilityIssue,
  PrintDispatchJob,
  PrintNozzleOffsetCalibrationMode,
  PrintOnOffAutoMode,
  PrintStartOptionSelection,
  PrintTimelapseStorage,
  Printer,
  PrinterStatus,
  StartOrderPrintInput,
  ThreeMfIndex,
  ThreeMfProjectFilament
} from '@printstream/shared'
import {
  PRINTERS_CLEAR_PLATE_PERMISSION,
  fileNozzleLayout,
  findFilamentCompatibilityIssues,
  findPrintNozzleDiameterIssues,
  findRackPrintAdvisories,
  formatNozzleDiameterLabel,
  getPrinterPrintStartOptions,
  getPrinterPrintOptionCapabilities,
  filamentTrackSwitchArrangement,
  filamentTrackSwitchMismatch,
  isPlateTypeCompatible,
  isPrinterModelCompatible,
  mergeAmsMapping,
  platePrintUnits,
  printsOnRightNozzleOnly,
  resolvePrinterNozzleDiameters,
  singleNozzleFileRightNozzleMessage,
  withPrintNozzleIds
} from '@printstream/shared'
import { autoSelectedFilamentIds, computeAutoTrayMapping } from '../../lib/autoTrayMatch'
import { filamentBlacklistConsentSignature, findPrinterFilamentBlacklist, hasBlacklistProhibitions } from '../../lib/filamentBlacklist'
import { findPrinterLowFilamentSlots, printerSlotLabeller } from '../../lib/lowFilament'
import { useSlotFilamentIdentityLookup } from '../../lib/slotFilamentIdentity'
import { apiFetch } from '../../lib/apiClient'
import { useHasPermission } from '../../lib/authQuery'
import { readCurrentWorkspaceScopeKey, workspaceQueryKeys } from '../../lib/workspaceScope'
import {
  useMarkPrinterPlateCleared,
  usePlateClearingStates,
  usePlateClearingSync
} from '../../lib/plateClearing'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { DialogFileTitle } from '../DialogFileTitle'
import { FilamentBlacklistAlert } from '../FilamentBlacklistAlert'
import { FilamentTrackSwitchArrangementAlert } from '../FilamentTrackSwitchArrangementAlert'
import { FilamentTrackSwitchMismatchAlert } from '../FilamentTrackSwitchMismatchAlert'
import { LowFilamentAlert } from '../LowFilamentAlert'
import { PrintStartBlockedAlert } from '../PrintStartBlockedAlert'
import { PrintTrayIssuesAlert } from '../PrintTrayIssuesAlert'
import { findPrintStartBlocks } from '../../lib/printStartBlocks'
import { hasPrintTrayIssues, printTrayIssueEntry } from '../../lib/printTrayIssues'
import { RackPrintAdvisoriesAlert } from '../RackPrintAdvisoriesAlert'
import { RackPrintIssuesNote } from '../RackPrintIssuesNote'
import { LibraryPlateCardPicker } from '../LibraryPlateSelect'
import { PrintObjectsSection } from './PrintObjectsSection'
import { PrintSentDialog } from './PrintSentDialog'
import { PrinterMapping } from './PrinterMapping'
import { PrintStartOptionsFields } from './PrintStartOptionsFields'
import { NozzleMismatchAlert } from './NozzleMismatchAlert'
import { isUnverifiedNozzle, nozzleIssueEntriesWhere, nozzleIssueKey } from '../../lib/nozzleMismatch'
import { confirmTimelapseRisks, timelapseUnavailableReason } from '../../lib/timelapseIssues'
import { usePromptDialog } from '../PromptDialogProvider'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { PluginSlot } from '../../plugin/PluginSlot'
import { usePlateObjectDeselection } from '../../hooks/usePlateObjectDeselection'
import { formatLibraryFileName } from '../../lib/libraryDisplay'
import { filterTrayGroupsForFilament, sanitizeTrayMapping } from '../../lib/printerTrayMapping'
import { slicedNozzlesByFilament } from '../../lib/slicedNozzles'
import {
  applyRecordedPrintStartOptions,
  arePrintStartModesAvailable,
  clampPrintStartMode,
  DEFAULT_PRINT_START_OPTIONS,
  mergePrintStartOptions,
  resolveFirstLayerInspectionDefault,
  resolvePrintStartDefaults
} from '../../lib/printStartOptions'
import {
  AVAILABLE_PRINT_STAGES,
  buildLibraryResourceBasePath,
  buildPrinterTrayGroups,
  mappedTrayLabel,
  buildPrinterTrayMap,
  visibleMappingFilaments,
  formatCompatibilityIssue,
  formatNozzleDiameterIssue,
  formatPlateTypeIssue,
  getSelectedTrayWarningMessages,
  isExternalSpoolMappingValue,
  plateMappingNeedsExternalSpoolChangeAssist,
  printerHasChamber,
  printerHasSelectableTrays,
  printerStatusChipColor,
  printerStatusChipLabel,
  resolvePrinterNozzleCount,
  stopEventPropagation,
  type PlateTypeMismatchIssue
} from '../../lib/libraryViewHelpers'
import { plateHasSliceData, plateTypeDisplayLabel } from '../../lib/slicingPresetMatching'
import { formatList, trText, useTr } from '../../localization/i18n'

interface PrintModalProps {
  file: LibraryFile
  versionId?: string | null
  printers: Printer[]
  onClose: () => void
  onBack?: () => void
  /**
   * Return to the slice settings this output came from, offered as "Slice again" in the printer
   * model mismatch notice. Only a slice-then-print flow can pass it: a file opened straight from
   * the library has no slice settings to go back to, so the notice then only suggests re-slicing.
   */
  onReslice?: () => void
  /**
   * Pre-select this printer when the dialog opens. Used when launching
   * the print flow from a specific printer card. Ignored if the printer
   * is currently busy or offline.
   */
  defaultPrinterId?: string
  lockPrinterSelection?: boolean
  defaultPlate?: number
  /**
   * Print-start options to open with instead of the normal fresh-print defaults:
   * how a re-print restores the settings the original print was started with. Each field is
   * independent: one the job never recorded is absent, and that control falls back to the
   * PrintStream default exactly as a fresh print would. Values are still clamped to what
   * the selected printer supports, so an `auto` from an H2D shows as `on` on a P1S.
   */
  defaultPrintOptions?: Partial<PrintStartOptionSelection> | null
  defaultAmsMapping?: number[] | null
  /**
   * Instance `identify_id`s to open unticked on `defaultPlate`: how a re-print restores the
   * objects the original print left out. Ignored on any other plate.
   */
  defaultSkipInstances?: number[] | null
  projectFilamentOverrides?: ThreeMfProjectFilament[]
  selectionMode?: 'single' | 'multiple'
  submitPrint?: (input: {
    printerId: string
    body: Omit<StartOrderPrintInput, 'printerId'>
  }) => Promise<void>
  onSubmitted?: (printerIds: string[]) => void
  /**
   * Confirm a successful send with `PrintSentDialog` instead of closing straight away.
   *
   * Pass this when dismissing this dialog returns to ANOTHER open dialog rather than to
   * the page: the dispatch toast then sits beside a modal the user is still reading and
   * goes unnoticed, so the send reads as having done nothing. A send that reveals the page
   * leaves the toast as the only signal, which is what every other entry point does.
   */
  showSentConfirmation?: boolean
  /**
   * Shown above everything else in the dialog: what the user has to know before sending, such as
   * the warnings of the slice that just produced this file.
   */
  notice?: ReactNode
  /** Override the dialog heading (default "Send to printer"). */
  title?: string
  /** Override the submit-button label (default "Print on N printers"). */
  submitLabel?: string
}

interface AmsMappingsBySerial {
  /**
   * key = printer.id, value = array indexed by 0-based filament-id (project
   * filament `id - 1`) → dispatch tray mapping value. Standard AMS trays use
   * the global tray index; external spools use the virtual ids `255` / `254`.
   *
   * This is the EXPLICIT layer only: rows the user picked or a caller's
   * `defaultAmsMapping` replay. `-1` (or absent) means "no explicit pick";
   * the effective mapping merges the matcher's auto suggestion underneath
   * (see `effectiveMappings`), and unset rows are omitted from the wire payload.
   */
  [printerId: string]: number[]
}

/**
 * Print dialog with multi-printer dispatch.
 *
 * The plate selector previews each plate's PNG. AMS mapping is keyed
 * by the project filament id, so the resulting `ams_mapping` payload
 * uses the same indices the printer firmware expects.
 */
export function PrintModal({
  file,
  versionId = null,
  printers,
  onClose,
  onBack,
  onReslice,
  defaultPrinterId,
  lockPrinterSelection = false,
  defaultPlate,
  defaultPrintOptions,
  defaultAmsMapping,
  defaultSkipInstances,
  projectFilamentOverrides,
  selectionMode = 'multiple',
  submitPrint,
  onSubmitted,
  showSentConfirmation = false,
  notice,
  title,
  submitLabel
}: PrintModalProps) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const workspaceScopeKey = readCurrentWorkspaceScopeKey()
  const resourceBasePath = buildLibraryResourceBasePath(file.id, versionId)
  const queryClient = useQueryClient()
  usePlateClearingSync()
  const platesQuery = useQuery({
    queryKey: ['library-plates', file.id, versionId ?? 'current'],
    queryFn: ({ signal }) => apiFetch<ThreeMfIndex>(`${resourceBasePath}/plates`, { signal }),
    retry: 2,
    staleTime: 60_000,
    refetchOnMount: 'always'
  })
  const plates = useMemo(() => platesQuery.data?.plates ?? [], [platesQuery.data])
  const projectFilaments = useMemo(
    () => projectFilamentOverrides ?? platesQuery.data?.projectFilaments ?? [],
    [platesQuery.data, projectFilamentOverrides]
  )
  const compatiblePrinterModels = useMemo(
    () => platesQuery.data?.compatiblePrinterModels ?? file.compatiblePrinterModels,
    [file.compatiblePrinterModels, platesQuery.data]
  )

  const statusQuery = useQuery<Record<string, PrinterStatus>>({
    queryKey: workspaceQueryKeys.printerStatus(workspaceScopeKey),
    queryFn: () => Promise.resolve({}),
    initialData: {},
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  })
  const statuses = useMemo(() => statusQuery.data ?? {}, [statusQuery.data])
  const canClearPlate = useHasPermission(PRINTERS_CLEAR_PLATE_PERMISSION)
  const { clearedByPrinterId } = usePlateClearingStates()
  const printerSelectionLocked = Boolean(lockPrinterSelection && defaultPrinterId && printers.some((printer) => printer.id === defaultPrinterId))
  const singlePrinterMode = useMemo(
    () => Boolean(defaultPrinterId && printers.some((printer) => printer.id === defaultPrinterId)),
    [defaultPrinterId, printers]
  )

  /**
   * A printer is "available" for a new job when it's reachable and not
   * already mid-job. We treat unknown stages as available so the user
   * can attempt to dispatch and let the firmware reject if needed.
   */
  const isAvailable = (printerId: string): boolean => {
    const status = statuses[printerId]
    if (!status || !status.online) return false
    return AVAILABLE_PRINT_STAGES.has(status.stage)
  }
  const availablePrinterIds = useMemo(
    () => new Set(Object.entries(statuses)
      .filter(([, status]) => status?.online && AVAILABLE_PRINT_STAGES.has(status.stage))
      .map(([printerId]) => printerId)),
    [statuses]
  )

  // Only pre-select a printer when the dialog was opened from a specific
  // printer card (defaultPrinterId provided). Page-level and library
  // entry points open with no printer selected so the user makes an
  // explicit choice.
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (
      defaultPrinterId
      && printers.some(
        (printer) =>
          printer.id === defaultPrinterId
          && isPrinterModelCompatible(file.compatiblePrinterModels, printer.model)
      )
    ) {
      return [defaultPrinterId]
    }
    return []
  })
  const selectedPrinters = useMemo(
    () => selectedIds
      .map((printerId) => printers.find((printer) => printer.id === printerId))
      .filter((printer): printer is Printer => Boolean(printer)),
    [printers, selectedIds]
  )
  const hasSelectedPrinters = selectedPrinters.length > 0
  const [plateIndex, setPlateIndex] = useState<number>(defaultPlate ?? 1)
  const [bedLevel, setBedLevel] = useState<PrintOnOffAutoMode>('auto')
  const [flowCalibration, setFlowCalibration] = useState<PrintOnOffAutoMode>('auto')
  const [timelapse, setTimelapse] = useState(false)
  const [timelapseStorage, setTimelapseStorage] = useState<PrintTimelapseStorage>('external')
  const [externalFilamentChangeAssist, setExternalFilamentChangeAssist] = useState(false)
  const [nozzleOffsetCalibration, setNozzleOffsetCalibration] = useState<PrintNozzleOffsetCalibrationMode>('auto')
  const [initializedPrintOptionsSelectionKey, setInitializedPrintOptionsSelectionKey] = useState<string | null>(null)
  const [mappings, setMappings] = useState<AmsMappingsBySerial>(() => {
    if (!defaultPrinterId || !defaultAmsMapping || defaultAmsMapping.length === 0) return {}
    return { [defaultPrinterId]: defaultAmsMapping }
  })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  // Set only under `showSentConfirmation`, and only once every selected printer accepted:
  // a partial failure keeps the form up with its per-printer errors, as it always has.
  const [sentPrinterIds, setSentPrinterIds] = useState<string[] | null>(null)
  const [allowIncompatibleFilament, setAllowIncompatibleFilament] = useState(false)
  const [allowPlateTypeMismatch, setAllowPlateTypeMismatch] = useState(false)
  const [allowPrinterModelMismatch, setAllowPrinterModelMismatch] = useState(false)
  const [allowFilamentTrackSwitchMismatch, setAllowFilamentTrackSwitchMismatch] = useState(false)
  const [allowInsufficientFilament, setAllowInsufficientFilament] = useState(false)
  const [allowBlacklistedFilament, setAllowBlacklistedFilament] = useState(false)
  const [showOtherPrinters, setShowOtherPrinters] = useState(false)
  const [previewFileId, setPreviewFileId] = useState<string | null>(null)
  const canOpenThreeDimensionalPreview = (file.kind === '3mf' || file.kind === 'gcode') && plates.length > 0

  const confirmPlateCleared = useMarkPrinterPlateCleared()

  const activePlate = useMemo(
    () => plates.find((plate) => plate.index === plateIndex) ?? plates[0],
    [plates, plateIndex]
  )
  /**
   * Filaments displayed for AMS mapping. Prefer the full project list
   * (Bambu Studio's view), but fall back to the per-plate filaments for
   * older 3MFs that omit `project_settings.config`.
   */
  const filamentEntries = useMemo<ThreeMfProjectFilament[]>(() => {
    if (projectFilaments.length > 0) return projectFilaments
    return (activePlate?.filaments ?? []).map((filament) => ({
      id: filament.id,
      filamentType: filament.filamentType,
      filamentName: filament.filamentName,
      color: filament.color,
      nozzleId: filament.nozzleId ?? null,
      chamberTemperature: filament.chamberTemperature ?? null
    }))
  }, [projectFilaments, activePlate])
  const usedIds = useMemo(
    () => new Set((activePlate?.filaments ?? []).map((filament) => filament.id)),
    [activePlate]
  )
  /**
   * Whether the active plate carries real slice metadata. When false the plate's
   * filament list is only a geometry estimate that misses colour-painted filaments,
   * so the mapping list falls back to the full project palette (see
   * {@link visibleMappingFilaments}).
   */
  const activePlateIsSliced = useMemo(() => plateHasSliceData(activePlate), [activePlate])
  /**
   * Per-COPY deselection (pre-sliced plates only). A unit is one placement on the plate, so a
   * duplicated object offers one row per copy (`platePrintUnits`). The selection rides the
   * dispatch as `skipObjects` + `skipInstances`; the server maps both to instance identify_ids,
   * sends them in the start command, and keeps a mid-print skip fallback armed for firmware that
   * ignores the start-command field. Unsliced files are excluded: they go through the slice flow,
   * which already has per-object selection.
   */
  const plateObjects = useMemo(() => activePlate?.objects ?? [], [activePlate])
  const plateUnits = useMemo(() => platePrintUnits(plateObjects), [plateObjects])
  const showObjectSelection = activePlateIsSliced && plateUnits.length >= 2
  const activePlateIndex = activePlate?.index ?? null
  // A re-print opens with the objects the original print left out, on that print's plate only.
  const objectDeselection = usePlateObjectDeselection({
    units: plateUnits,
    plateKey: `${file.id}|${versionId ?? ''}|${activePlateIndex ?? ''}`,
    seed: defaultSkipInstances && defaultSkipInstances.length > 0
      ? { plateKey: `${file.id}|${versionId ?? ''}|${defaultPlate ?? 1}`, skipInstances: defaultSkipInstances }
      : null
  })
  /**
   * Per-filament gram usage for the active plate. Used by the printer
   * mapping rows to show "this print needs 12g of #1 PLA" so the user
   * can compare against the remaining-spool estimate next to each AMS
   * slot.
   */
  const usedGramsById = useMemo(() => {
    const map = new Map<number, number>()
    for (const filament of activePlate?.filaments ?? []) {
      if (filament.usedGrams != null) map.set(filament.id, filament.usedGrams)
    }
    return map
  }, [activePlate])

  const slicedNozzles = useMemo(
    () => slicedNozzlesByFilament(activePlate?.filaments, activePlate?.nozzleSizes),
    [activePlate]
  )
  const visibleFilaments = useMemo(
    () => visibleMappingFilaments(filamentEntries, usedIds, activePlateIsSliced),
    [filamentEntries, usedIds, activePlateIsSliced]
  )
  /**
   * The mapping filaments with each nozzle resolved for one selected printer: a single-nozzle file
   * on a dual-nozzle printer prints on the right nozzle only (`filament-print-nozzle.ts`), so the
   * picker, the auto suggestion, the completeness check and the low-filament pooling all read
   * these. The compatibility alert keeps the FILE's own bindings, because the right-nozzle rule
   * cannot be overridden and must not appear beside the "allow tray assignments" checkbox.
   */
  const nozzleLayout = useMemo(
    () => fileNozzleLayout({ projectExtruderCount: platesQuery.data?.projectExtruderCount, compatiblePrinterModels }),
    [compatiblePrinterModels, platesQuery.data?.projectExtruderCount]
  )
  const filamentsByPrinter = useMemo(() => {
    const next: Record<string, ThreeMfProjectFilament[]> = {}
    for (const printer of printers) {
      next[printer.id] = withPrintNozzleIds(visibleFilaments, nozzleLayout, printer.model)
    }
    return next
  }, [nozzleLayout, printers, visibleFilaments])
  const printerFilaments = (printerId: string): ThreeMfProjectFilament[] => filamentsByPrinter[printerId] ?? visibleFilaments
  /**
   * Automatic slot suggestions per selected printer (exact type+colour matches,
   * nozzle- and remaining-aware: see `lib/autoTrayMatch.ts`). Layered UNDER the
   * user's explicit picks in `mappings` via the shared `mergeAmsMapping`
   * precedence (explicit slots win, `-1` falls back to the match), so neither a
   * caller-supplied `defaultAmsMapping` replay nor a row the user touched can
   * ever be clobbered by a recomputed suggestion. Recomputes as printer status
   * streams in, which keeps untouched rows tracking what is actually loaded.
   */
  const resolveSlotFilament = useSlotFilamentIdentityLookup()
  const autoMappings = useMemo(() => {
    const next: Record<string, number[]> = {}
    for (const printerId of selectedIds) {
      next[printerId] = computeAutoTrayMapping(printerId, statuses[printerId], filamentsByPrinter[printerId] ?? visibleFilaments, usedGramsById, resolveSlotFilament, slicedNozzles)
    }
    return next
  }, [filamentsByPrinter, resolveSlotFilament, selectedIds, slicedNozzles, statuses, usedGramsById, visibleFilaments])
  const effectiveMappings = useMemo(() => {
    const next: Record<string, number[]> = {}
    for (const printerId of selectedIds) {
      next[printerId] = mergeAmsMapping(mappings[printerId] ?? null, autoMappings[printerId]) ?? []
    }
    return next
  }, [autoMappings, mappings, selectedIds])
  const needsExternalSpoolChangeAssist = useMemo(
    () => selectedPrinters.some((printer) => {
      const printerStatus = statuses[printer.id]
      const capabilities = getPrinterPrintOptionCapabilities(
        printer.model,
        printerStatus
          ? {
              printOptions: printerStatus.printOptions,
              printStartOptions: printerStatus.printStartOptions
            }
          : null
      )

      return capabilities.externalFilamentChangeAssist
        && plateMappingNeedsExternalSpoolChangeAssist(effectiveMappings[printer.id], visibleFilaments)
    }),
    [effectiveMappings, selectedPrinters, statuses, visibleFilaments]
  )
  /** Rows whose effective selection is the matcher's (not an explicit pick): flagged in the mapping UI. */
  const autoSelectedIdsByPrinter = useMemo(() => {
    const next: Record<string, Set<number>> = {}
    for (const printerId of selectedIds) {
      next[printerId] = autoSelectedFilamentIds(visibleFilaments, autoMappings[printerId] ?? [], mappings[printerId] ?? [])
    }
    return next
  }, [autoMappings, mappings, selectedIds, visibleFilaments])
  const setSlot = (printerId: string, filamentId: number, trayValue: number) => {
    setMappings((prev) => {
      const current = prev[printerId] ? [...prev[printerId]] : []
      const externalSpoolCount = statuses[printerId]?.externalSpools.length ?? 0
      const selectedTray = buildPrinterTrayMap(statuses[printerId]).get(trayValue)
      const selectedTrayNozzleId = selectedTray?.nozzleId ?? null
      const targetFilamentIds =
        externalSpoolCount === 1 && isExternalSpoolMappingValue(trayValue)
          ? printerFilaments(printerId)
            .filter(
              (filament) =>
                filament.nozzleId == null
                || (selectedTrayNozzleId != null && filament.nozzleId === selectedTrayNozzleId)
            )
            .map((filament) => filament.id)
          : [filamentId]
      for (const targetFilamentId of targetFilamentIds) {
        const slot = targetFilamentId - 1
        while (current.length <= slot) current.push(-1)
        current[slot] = trayValue
      }
      return { ...prev, [printerId]: current }
    })
  }

  /**
   * IDs of filaments the active plate actually consumes. Every one of
   * these must have an explicit AMS slot chosen for each selected
   * printer before we let the user dispatch.
   */
  const requiredFilamentIds = useMemo(
    () => activePlateIsSliced
      ? (activePlate?.filaments ?? []).map((filament) => filament.id)
      : visibleFilaments.map((filament) => filament.id),
    [activePlateIsSliced, activePlate, visibleFilaments]
  )
  const isMappingComplete = (printerId: string): boolean => {
    if (!printerHasSelectableTrays(statuses[printerId])) return true
    const mapping = effectiveMappings[printerId] ?? []
    const trayGroups = buildPrinterTrayGroups(statuses[printerId])
    const filamentById = new Map(printerFilaments(printerId).map((filament) => [filament.id, filament] as const))
    return requiredFilamentIds.every((id) => {
      const selectedValue = mapping[id - 1] ?? -1
      if (selectedValue < 0) return false
      const filament = filamentById.get(id)
      const allowedTrayValues = new Set(
        filterTrayGroupsForFilament(trayGroups, filament?.nozzleId ?? null)
          .flatMap((group) => group.trays)
          .map((tray) => tray.mappingValue)
      )
      return allowedTrayValues.has(selectedValue)
    })
  }
  const allMappingsComplete = selectedIds.every(isMappingComplete)

  const compatibilityIssuesByPrinter = useMemo(() => {
    const next: Record<string, FilamentCompatibilityIssue[]> = {}
    for (const printerId of selectedIds) {
      const mapping = effectiveMappings[printerId] ?? []
      const trayByValue = buildPrinterTrayMap(statuses[printerId])
      const selectedTrays = new Map<number, { filamentType: string | null; label: string; nozzleId: number | null }>()
      for (const filament of visibleFilaments) {
        const trayValue = mapping[filament.id - 1]
        if (typeof trayValue !== 'number' || trayValue < 0) continue
        const tray = trayByValue.get(trayValue)
        if (!tray) continue
        selectedTrays.set(filament.id, {
          filamentType: tray.filamentType,
          label: mappedTrayLabel(tray),
          nozzleId: tray.nozzleId
        })
      }

      const issues = findFilamentCompatibilityIssues(
        visibleFilaments.map((filament) => ({
          filamentId: filament.id,
          filamentType: filament.filamentType,
          filamentName: filament.filamentName,
          nozzleId: filament.nozzleId ?? null
        })),
        selectedTrays
      )

      if (issues.length > 0) next[printerId] = issues
    }
    return next
  }, [effectiveMappings, selectedIds, statuses, visibleFilaments])
  const compatibilityIssueEntries = useMemo(
    () => selectedIds
      .map((printerId) => [printerId, compatibilityIssuesByPrinter[printerId] ?? []] as const)
      .filter(([, issues]) => issues.length > 0),
    [compatibilityIssuesByPrinter, selectedIds]
  )
  const hardCompatibilityIssueEntries = useMemo(
    () => compatibilityIssueEntries
      .map(([printerId, issues]) => [printerId, issues.filter((issue) => issue.nozzleMismatch)] as const)
      .filter(([, issues]) => issues.length > 0),
    [compatibilityIssueEntries]
  )
  const softCompatibilityIssueEntries = useMemo(
    () => compatibilityIssueEntries
      .map(([printerId, issues]) => [printerId, issues.filter((issue) => issue.typeMismatch && !issue.nozzleMismatch)] as const)
      .filter(([, issues]) => issues.length > 0),
    [compatibilityIssueEntries]
  )
  // A file sliced for a machine WITH a Filament Track Switch groups its filaments across the
  // extruders differently from one sliced without, so it must be printed on the kind of machine it
  // was made for. `file.slicedWithFilamentTrackSwitch` is undefined on an older server, which the
  // shared rule treats as unknown rather than "no switch", so a lagging deployment warns about
  // nothing instead of warning about everything.
  const trackSwitchMismatches = useMemo(
    () => selectedIds.flatMap((printerId) => {
      const mismatch = filamentTrackSwitchMismatch(file.slicedWithFilamentTrackSwitch, statuses[printerId])
      if (!mismatch) return []
      return [{
        printerId,
        printerName: printers.find((entry) => entry.id === printerId)?.name ?? printerId,
        printerHasSwitch: mismatch.printerHasSwitch
      }]
    }),
    [file.slicedWithFilamentTrackSwitch, printers, selectedIds, statuses]
  )
  /**
   * Mapped slots that will run out, per selected printer. Reads `effectiveMappings`, the merge of
   * the user's picks over the matcher's suggestion, so it grades exactly what submit will send,
   * and recomputes as the user re-picks a slot or status streams in.
   */
  const lowFilamentEntries = useMemo(
    () => selectedIds.map((printerId) => ({
      printerId,
      printerName: selectedIds.length > 1
        ? printers.find((entry) => entry.id === printerId)?.name ?? printerId
        : null,
      issues: findPrinterLowFilamentSlots(
        printerId,
        statuses[printerId],
        filamentsByPrinter[printerId] ?? visibleFilaments,
        usedGramsById,
        effectiveMappings[printerId],
        resolveSlotFilament
      ),
      slotLabel: printerSlotLabeller(statuses[printerId])
    })).filter((entry) => entry.issues.length > 0),
    [effectiveMappings, filamentsByPrinter, printers, resolveSlotFilament, selectedIds, statuses, usedGramsById, visibleFilaments]
  )
  /** Advice about the hotends each selected rack printer would print this plate with. */
  const rackAdvisoryEntries = useMemo(
    () => selectedIds.map((printerId) => {
      const printer = printers.find((entry) => entry.id === printerId)
      return {
        printerId,
        printerName: selectedIds.length > 1 ? printer?.name ?? printerId : null,
        advisories: findRackPrintAdvisories({
          status: statuses[printerId],
          printerModel: printer?.model,
          plateFilaments: activePlate?.filaments ?? [],
          amsMapping: effectiveMappings[printerId]
        })
      }
    }),
    [activePlate, effectiveMappings, printers, selectedIds, statuses]
  )
  /** Chosen slots a selected printer does not have, or cannot print from; these stop the print. */
  const trayIssueEntries = useMemo(
    () => selectedIds.flatMap((printerId) => {
      const printer = printers.find((entry) => entry.id === printerId)
      return printer ? [printTrayIssueEntry({
        printer,
        printerName: selectedIds.length > 1 ? printer.name : null,
        status: statuses[printerId],
        plateFilaments: activePlate?.filaments,
        amsMapping: effectiveMappings[printerId]
      })] : []
    }),
    [activePlate, effectiveMappings, printers, selectedIds, statuses]
  )
  /** Chosen printers busy with a filament change or their rack; nothing starts on them until they are done. */
  const startBlocks = findPrintStartBlocks(selectedPrinters, statuses)
  /** The plate's own filament ids, so the alert grades exactly what the dispatch guard grades. */
  const plateFilamentIds = useMemo(
    () => (activePlate?.filaments ?? []).map((filament) => filament.id),
    [activePlate]
  )
  /**
   * Materials Bambu forbids or cautions against on the target hardware, per selected printer.
   * Reads `effectiveMappings` for the same reason the low-filament check does: it must grade the
   * trays submit will actually send, not the matcher's first suggestion.
   */
  const blacklistEntries = useMemo(
    () => selectedIds.flatMap((printerId) => {
      const printer = printers.find((entry) => entry.id === printerId)
      const entry = findPrinterFilamentBlacklist(
        printerId,
        printer?.model ?? 'unknown',
        statuses[printerId],
        effectiveMappings[printerId],
        plateFilamentIds,
        undefined,
        selectedIds.length > 1 ? printer?.name ?? printerId : null,
        resolveSlotFilament
      )
      return entry ? [entry] : []
    }),
    [effectiveMappings, plateFilamentIds, printers, selectedIds, statuses, resolveSlotFilament]
  )
  const hasBlacklistedFilament = hasBlacklistProhibitions(blacklistEntries)
  /**
   * Spools that would be better off behind the other Filament Track Switch inlet. Purely advisory,
   * so it never gates submit; inert until FTS firmware ships, since no printer reports a switch.
   */
  const trackSwitchArrangements = useMemo(
    () => selectedIds.flatMap((printerId) => {
      const arrangement = filamentTrackSwitchArrangement({
        optimalAssignment: activePlate?.optimalAssignment,
        status: statuses[printerId],
        amsMapping: effectiveMappings[printerId]
      })
      if (!arrangement || arrangement.moves.length === 0) return []
      return [{
        printerId,
        printerName: selectedIds.length > 1
          ? printers.find((entry) => entry.id === printerId)?.name ?? printerId
          : null,
        moves: arrangement.moves,
        slotLabel: printerSlotLabeller(statuses[printerId])
      }]
    }),
    [activePlate?.optimalAssignment, effectiveMappings, printers, selectedIds, statuses]
  )
  const hasHardCompatibilityIssues = hardCompatibilityIssueEntries.length > 0
  const hasSoftCompatibilityIssues = softCompatibilityIssueEntries.length > 0
  const highTemperatureFilamentLabels = useMemo(() => {
    const projectFilamentsById = new Map(filamentEntries.map((filament) => [filament.id, filament] as const))
    const labels = new Set<string>()
    for (const filament of activePlate?.filaments ?? []) {
      const projectFilament = projectFilamentsById.get(filament.id)
      const chamberTemperature = projectFilament?.chamberTemperature ?? filament.chamberTemperature ?? null
      if (chamberTemperature == null || chamberTemperature < 40) continue
      const label = projectFilament?.filamentType?.trim() || filament.filamentType?.trim() || null
      if (label) labels.add(label)
    }
    return Array.from(labels)
  }, [activePlate, filamentEntries])
  const compatibilitySignature = useMemo(
    () => JSON.stringify({ hardCompatibilityIssueEntries, softCompatibilityIssueEntries }),
    [hardCompatibilityIssueEntries, softCompatibilityIssueEntries]
  )

  useEffect(() => {
    setAllowIncompatibleFilament(false)
  }, [compatibilitySignature])

  // Same rule for the blacklist consent: accepting "TPU through the AMS" must not silently carry
  // over to a different slot or a different printer the user then picks. Keyed on the CONTENT of
  // the prohibitions rather than their identity, because `blacklistEntries` is a fresh array on
  // every render and an identity dependency would reset the checkbox as fast as it was ticked.
  const blacklistSignature = useMemo(
    () => filamentBlacklistConsentSignature(blacklistEntries),
    [blacklistEntries]
  )

  useEffect(() => {
    setAllowBlacklistedFilament(false)
  }, [blacklistSignature])

  const printersById = useMemo(
    () => new Map(printers.map((printer) => [printer.id, printer] as const)),
    [printers]
  )
  const environmentWarningEntries = useMemo(() => {
    if (highTemperatureFilamentLabels.length === 0 || selectedIds.length === 0) return []
    const filamentList = highTemperatureFilamentLabels.join(', ')
    return selectedIds
      .map((printerId) => {
        const printer = printersById.get(printerId)
        if (!printer) return null
        const message = printerHasChamber(printer.model)
          ? tr('library.print.high-temperature-close-door', { filaments: filamentList })
          : tr('library.print.high-temperature', { filaments: filamentList })
        return {
          printerId,
          printerName: printer.name,
          message
        }
      })
      .filter((entry): entry is { printerId: string; printerName: string; message: string } => entry != null)
  }, [highTemperatureFilamentLabels, printersById, selectedIds, tr])
  const compatiblePrinters = useMemo(
    () => printers.filter((printer) => isPrinterModelCompatible(compatiblePrinterModels, printer.model)),
    [compatiblePrinterModels, printers]
  )
  const busyPrinters = useMemo(
    () => printers.filter((printer) => {
      const status = statuses[printer.id]
      return Boolean(status?.online && !AVAILABLE_PRINT_STAGES.has(status.stage))
    }),
    [printers, statuses]
  )
  const incompatiblePrinters = useMemo(
    () => printers.filter((printer) => !isPrinterModelCompatible(compatiblePrinterModels, printer.model)),
    [compatiblePrinterModels, printers]
  )
  const selectedModelMismatchPrinters = useMemo(
    () => selectedPrinters.filter(
      (printer) => !isPrinterModelCompatible(compatiblePrinterModels, printer.model)
    ),
    [compatiblePrinterModels, selectedPrinters]
  )
  const visiblePrinters = useMemo(
    () => {
      if (printerSelectionLocked) {
        return printers.filter((printer) => printer.id === defaultPrinterId)
      }
      if (singlePrinterMode) {
        return showOtherPrinters
          ? printers
          : printers.filter((printer) => printer.id === defaultPrinterId)
      }

      return showOtherPrinters
        ? printers
        : printers.filter((printer) => {
          if (selectedIds.includes(printer.id)) return true
          if (!isPrinterModelCompatible(compatiblePrinterModels, printer.model)) return false
          const status = statuses[printer.id]
          return !(status?.online && !AVAILABLE_PRINT_STAGES.has(status.stage))
        })
    },
    [compatiblePrinterModels, defaultPrinterId, printerSelectionLocked, printers, selectedIds, showOtherPrinters, singlePrinterMode, statuses]
  )
  const visiblePrintStartOptions = useMemo(() => {
    if (selectedPrinters.length === 0) return null

    return mergePrintStartOptions(
      selectedPrinters.map((printer) => {
        const printerStatus = statuses[printer.id]
        return getPrinterPrintStartOptions(
          printer.model,
          printerStatus
            ? {
                printOptions: printerStatus.printOptions,
                printStartOptions: printerStatus.printStartOptions
              }
            : null
        )
      })
    )
  }, [selectedPrinters, statuses])
  const visiblePrintOptionCapabilities = useMemo(() => ({
    bedLevel: visiblePrintStartOptions?.bedLevel.supported ?? false,
    bedLevelAuto: visiblePrintStartOptions?.bedLevel.autoSupported ?? false,
    flowCalibration: visiblePrintStartOptions?.flowCalibration.supported ?? false,
    flowCalibrationAuto: visiblePrintStartOptions?.flowCalibration.autoSupported ?? false,
    firstLayerInspection: visiblePrintStartOptions?.firstLayerInspection.supported ?? false,
    timelapse: visiblePrintStartOptions?.timelapse.supported ?? false,
    internalTimelapseStorage: visiblePrintStartOptions?.internalTimelapseStorage.supported ?? false,
    externalFilamentChangeAssist: visiblePrintStartOptions?.externalFilamentChangeAssist.supported ?? false,
    nozzleOffsetCalibration: visiblePrintStartOptions?.nozzleOffsetCalibration.supported ?? false
  }), [visiblePrintStartOptions])
  // Fresh prints always use PrintStream's defaults. A re-print restores only the options
  // recorded on that job, then clamps them to what the selected printer supports.
  const resolvedDefaultPrintOptions = useMemo(
    () => resolvePrintStartDefaults(
      applyRecordedPrintStartOptions(DEFAULT_PRINT_START_OPTIONS, defaultPrintOptions),
      visiblePrintStartOptions
    ),
    [defaultPrintOptions, visiblePrintStartOptions]
  )
  const selectedPrinterSelectionKey = useMemo(
    () => selectedIds.slice().sort().join(','),
    [selectedIds]
  )

  useEffect(() => {
    if (!hasSelectedPrinters) {
      setInitializedPrintOptionsSelectionKey(null)
      return
    }
    if (initializedPrintOptionsSelectionKey !== null) return
    setBedLevel(resolvedDefaultPrintOptions.bedLevel)
    setFlowCalibration(resolvedDefaultPrintOptions.flowCalibration)
    setTimelapse(resolvedDefaultPrintOptions.timelapse)
    setTimelapseStorage(resolvedDefaultPrintOptions.timelapseStorage)
    setExternalFilamentChangeAssist(resolvedDefaultPrintOptions.externalFilamentChangeAssist)
    setNozzleOffsetCalibration(resolvedDefaultPrintOptions.nozzleOffsetCalibration)
    setInitializedPrintOptionsSelectionKey(selectedPrinterSelectionKey)
  }, [
    hasSelectedPrinters,
    initializedPrintOptionsSelectionKey,
    resolvedDefaultPrintOptions,
    selectedPrinterSelectionKey
  ])

  // A plate whose recording can mark the surface starts with timelapse off, also where a re-print
  // brought the option back on: Bambu Studio lets the slice overrule the remembered choice the same
  // way. Once per plate, so turning it on again holds, and sending then asks (`submit`).
  const timelapseClearedForPlateRef = useRef<number | null>(null)
  useEffect(() => {
    if (initializedPrintOptionsSelectionKey === null || !activePlate?.timelapseIssues?.includes('surfaceMarks')) return
    if (timelapseClearedForPlateRef.current === activePlate.index) return
    timelapseClearedForPlateRef.current = activePlate.index
    setTimelapse(false)
  }, [activePlate, initializedPrintOptionsSelectionKey])

  // Adding another printer must not reset choices already made in this dialog. Only
  // clamp Auto when the combined selection cannot represent it.
  useEffect(() => {
    setBedLevel((mode) => clampPrintStartMode(mode, visiblePrintStartOptions?.bedLevel))
    setFlowCalibration((mode) => clampPrintStartMode(mode, visiblePrintStartOptions?.flowCalibration))
  }, [bedLevel, flowCalibration, visiblePrintStartOptions])

  const hasValidPrintOptions = arePrintStartModesAvailable(
    { bedLevel, flowCalibration },
    visiblePrintStartOptions
  )

  const selectedTrayWarningEntries = useMemo(() => {
    return selectedIds
      .map((printerId) => {
        const printer = printersById.get(printerId)
        const warnings = getSelectedTrayWarningMessages({
          mapping: effectiveMappings[printerId] ?? [],
          trayByMappingValue: buildPrinterTrayMap(statuses[printerId]),
          filaments: visibleFilaments,
          status: statuses[printerId]
        })
        if (!printer || warnings.length === 0) return null
        return {
          printerId,
          printerName: printer.name,
          warnings
        }
      })
      .filter((entry): entry is { printerId: string; printerName: string; warnings: string[] } => entry != null)
  }, [effectiveMappings, printersById, selectedIds, statuses, visibleFilaments])

  const hardwareIssuesByPrinter = useMemo(() => {
    const next: Record<string, { plateType: PlateTypeMismatchIssue | null; nozzleDiameters: NozzleDiameterCompatibilityIssue[] }> = {}
    for (const printerId of selectedIds) {
      const printer = printersById.get(printerId)
      const selection = {
        plateType: printer?.currentPlateType ?? null
      }
      const plateTypeIssue = activePlate?.plateType
        ? !selection.plateType || !isPlateTypeCompatible(activePlate.plateType, selection.plateType)
          ? {
            requiredPlateType: activePlate.plateType,
            selectedPlateType: selection.plateType ?? null
          }
          : null
        : null
      const nozzleDiameters = findPrintNozzleDiameterIssues({
        status: statuses[printerId],
        savedNozzleDiameters: printer?.currentNozzleDiameters,
        plateFilaments: activePlate?.filaments ?? [],
        plateNozzleSizes: activePlate?.nozzleSizes ?? null,
        amsMapping: effectiveMappings[printerId]
      })
      if (plateTypeIssue || nozzleDiameters.length > 0) {
        next[printerId] = { plateType: plateTypeIssue, nozzleDiameters }
      }
    }
    return next
  }, [activePlate, effectiveMappings, printersById, selectedIds, statuses])
  const plateTypeIssueEntries = useMemo(
    () => selectedIds
      .map((printerId) => [printerId, hardwareIssuesByPrinter[printerId]?.plateType ?? null] as const)
      .filter(([, issue]) => issue != null),
    [hardwareIssuesByPrinter, selectedIds]
  )
  const nozzleDiameterIssueEntries = useMemo(
    () => selectedIds
      .map((printerId) => [printerId, hardwareIssuesByPrinter[printerId]?.nozzleDiameters ?? []] as const)
      .filter(([, issues]) => issues.length > 0),
    [hardwareIssuesByPrinter, selectedIds]
  )
  const hasPlateTypeIssues = plateTypeIssueEntries.length > 0
  // Only a positively conflicting diameter blocks dispatch. An issue with no
  // selected diameter means detection failed and nothing is saved, "unknown",
  // not "incompatible", so it warns without blocking, matching the API guard
  // (`assertPrinterHardwareCompatibility` ignores unknowns the same way).
  const hardNozzleIssueEntries = nozzleIssueEntriesWhere(nozzleDiameterIssueEntries, (issue) => issue.selectedDiameter !== null)
  const unknownNozzleIssueEntries = nozzleIssueEntriesWhere(nozzleDiameterIssueEntries, (issue, printerId) => (
    isUnverifiedNozzle(issue, trayIssueEntries.find((entry) => entry.printerId === printerId)?.issues ?? [])
  ))
  const hasHardNozzleDiameterIssues = hardNozzleIssueEntries.length > 0
  // Said only when nothing is known to be wrong, so a refusal is not diluted by a maybe.
  const hasUnknownNozzleDiameterIssues = !hasHardNozzleDiameterIssues && unknownNozzleIssueEntries.length > 0
  const hardwareSignature = useMemo(
    () => JSON.stringify({ plateTypeIssueEntries, nozzleDiameterIssueEntries }),
    [nozzleDiameterIssueEntries, plateTypeIssueEntries]
  )

  useEffect(() => {
    setAllowPlateTypeMismatch(false)
  }, [hardwareSignature])

  const modelMismatchSignature = selectedModelMismatchPrinters
    .map((printer) => `${printer.id}:${printer.model}`)
    .sort()
    .join(',')

  useEffect(() => {
    setAllowPrinterModelMismatch(false)
  }, [modelMismatchSignature])

  const updateBedLevel = (value: PrintOnOffAutoMode) => {
    setBedLevel(value)
  }

  const updateFlowCalibration = (value: PrintOnOffAutoMode) => {
    setFlowCalibration(value)
  }

  // What the slice says about recording this plate. The option is kept as chosen, so another plate
  // gets it back, and only what is sent follows the file.
  const noTimelapseReason = timelapseUnavailableReason(activePlate?.timelapseIssues)
  const recordsTimelapse = timelapse && noTimelapseReason === null

  const updateTimelapse = (value: boolean) => {
    setTimelapse(value)
  }

  const updateTimelapseStorage = (value: PrintTimelapseStorage) => {
    setTimelapseStorage(value)
  }

  const updateExternalFilamentChangeAssist = (value: boolean) => {
    setExternalFilamentChangeAssist(value)
  }

  const updateNozzleOffsetCalibration = (value: PrintNozzleOffsetCalibrationMode) => {
    setNozzleOffsetCalibration(value)
  }

  useEffect(() => {
    setSelectedIds((current) => {
      const next = current.filter((printerId) => {
        const printer = printers.find((entry) => entry.id === printerId)
        return printer
          ? clearedByPrinterId[printerId] !== false
          : false
      })
      return next.length === current.length ? current : next
    })
  }, [clearedByPrinterId, compatiblePrinterModels, printers])

  useEffect(() => {
    if (!printerSelectionLocked || !defaultPrinterId) return
    const lockedPrinter = printers.find((printer) => printer.id === defaultPrinterId)
    const next = lockedPrinter
      && clearedByPrinterId[defaultPrinterId] !== false
      && availablePrinterIds.has(defaultPrinterId)
      ? [defaultPrinterId]
      : []
    setSelectedIds((current) => current.length === next.length && current.every((value, index) => value === next[index]) ? current : next)
  }, [availablePrinterIds, clearedByPrinterId, compatiblePrinterModels, defaultPrinterId, printerSelectionLocked, printers])

  const togglePrinter = (printer: Printer) => {
    if (printerSelectionLocked) return
    const plateNeedsClear = clearedByPrinterId[printer.id] === false
    if ((!isAvailable(printer.id) || plateNeedsClear) && !selectedIds.includes(printer.id)) return
    setSelectedIds((current) => {
      if (selectionMode === 'single') {
        return current.includes(printer.id) ? [] : [printer.id]
      }
      return current.includes(printer.id)
        ? current.filter((id) => id !== printer.id)
        : [...current, printer.id]
    })
  }

  const submitInFlightRef = useRef(false)

  const submit = async () => {
    if (submitInFlightRef.current) {
      return
    }

    submitInFlightRef.current = true

    try {
      const sendsTimelapse = visiblePrintOptionCapabilities.timelapse && recordsTimelapse
      if (!await confirmTimelapseRisks(sendsTimelapse, activePlate?.timelapseIssues, confirm)) return

      setSubmitting(true)
      setErrors({})
      // Resolved against the units currently on screen, so a key left over from another plate
      // can never reach the dispatch.
      const { skipInstances } = showObjectSelection ? objectDeselection.skipSelection : { skipInstances: [] }
      const next: Record<string, string> = {}
      const submittedPrinterIds: string[] = []
      await Promise.all(
        selectedIds.map(async (printerId) => {
          try {
            const printer = printersById.get(printerId)
            const capabilities = getPrinterPrintOptionCapabilities(
              printer?.model ?? 'unknown',
              statuses[printerId]
                ? {
                    printOptions: statuses[printerId].printOptions,
                    printStartOptions: statuses[printerId].printStartOptions
                  }
                : null
            )
            const printStartOptions = getPrinterPrintStartOptions(
              printer?.model ?? 'unknown',
              statuses[printerId]
                ? {
                    printOptions: statuses[printerId].printOptions,
                    printStartOptions: statuses[printerId].printStartOptions
                  }
                : null
            )
            const normalizedBedLevel = !capabilities.bedLevel
              ? 'off'
              : bedLevel === 'auto' && !capabilities.bedLevelAuto
                ? 'on'
                : bedLevel
            const normalizedFlowCalibration = !capabilities.flowCalibration
              ? 'off'
              : flowCalibration === 'auto' && !capabilities.flowCalibrationAuto
                ? 'on'
                : flowCalibration
            const body = {
              useAms: true,
              bedLevel: normalizedBedLevel,
              vibrationCompensation: false,
              flowCalibration: normalizedFlowCalibration,
              firstLayerInspection: resolveFirstLayerInspectionDefault(printStartOptions),
              timelapse: capabilities.timelapse && recordsTimelapse,
              timelapseStorage:
                capabilities.internalTimelapseStorage ? timelapseStorage : 'external',
              externalFilamentChangeAssist:
                capabilities.externalFilamentChangeAssist
                && plateMappingNeedsExternalSpoolChangeAssist(effectiveMappings[printerId], visibleFilaments)
                && externalFilamentChangeAssist,
              filamentDynamicsCalibration: false,
              nozzleOffsetCalibration:
                capabilities.nozzleOffsetCalibration ? nozzleOffsetCalibration : 'off',
              allowIncompatibleFilament,
              allowPlateTypeMismatch,
              allowPrinterModelMismatch,
              allowFilamentTrackSwitchMismatch,
              allowInsufficientFilament,
              allowBlacklistedFilament,
              currentPlateType: printer?.currentPlateType ?? null,
              currentNozzleDiameters: resolvePrinterNozzleDiameters(
                statuses[printerId],
                printer?.currentNozzleDiameters ?? []
              ),
              plate: activePlate?.index ?? 1,
              amsMapping: sanitizeTrayMapping(effectiveMappings[printerId]),
              // The same deselection applies to every selected printer. Sent even when empty
              // while the checklist is shown: a re-print treats an absent field as "repeat what
              // the original print left out", so re-ticking every object must say so.
              ...(showObjectSelection || skipInstances.length > 0 ? { skipInstances } : {})
            } satisfies Omit<StartOrderPrintInput, 'printerId'>

            if (submitPrint) {
              await submitPrint({ printerId, body })
            } else {
              await apiFetch<{ job: PrintDispatchJob }>(`${resourceBasePath}/print`, {
                method: 'POST',
                body: {
                  printerId,
                  ...body
                }
              })
            }
            submittedPrinterIds.push(printerId)
          } catch (error) {
            next[printerId] = (error as Error).message
          }
        })
      )

      setErrors(next)
      if (submittedPrinterIds.length > 0) {
        onSubmitted?.(submittedPrinterIds)
      }
      if (Object.keys(next).length === 0) {
        void queryClient.invalidateQueries({ queryKey: ['print-dispatch'] })
        // The confirmation IS this dialog's close: `onClose` runs when the user dismisses it,
        // so the caller's teardown still happens exactly once, just one acknowledgement later.
        if (showSentConfirmation) setSentPrinterIds(submittedPrinterIds)
        else onClose()
      }
    } finally {
      submitInFlightRef.current = false
      setSubmitting(false)
    }
  }

  const dismissCurrentStep = onBack ?? onClose

  // Swapped in rather than stacked on top: the print form has served its purpose, and leaving
  // it behind the confirmation would offer a Print button for a send already made.
  if (sentPrinterIds) {
    return (
      <PrintSentDialog
        fileName={formatLibraryFileName(file.name)}
        printerNames={sentPrinterIds
          .map((printerId) => printers.find((printer) => printer.id === printerId)?.name)
          .filter((name): name is string => Boolean(name))}
        onClose={onClose}
      />
    )
  }

  return (
    <>
      <Modal open onClose={() => { if (!submitting) dismissCurrentStep() }}>
        <ScrollableModalDialog sx={{ maxWidth: 640, width: '100%' }}>
          <ModalClose disabled={submitting} />
          <DialogFileTitle title={title ?? tr('library.print.send-to-printer')} fileName={formatLibraryFileName(file.name)} />
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          alignItems={{ xs: 'flex-start', sm: 'center' }}
          sx={{ mb: 1, minWidth: 0 }}
        >
          {(compatiblePrinterModels.length > 0 || activePlate?.plateType || activePlate?.nozzleSizes.length) ? (
            <Stack
              direction="row"
              spacing={0.5}
              useFlexGap
              sx={{
                flexWrap: 'wrap',
                minWidth: 0,
                justifyContent: { xs: 'flex-start', sm: 'flex-end' },
                flexShrink: 0
              }}
            >
              {compatiblePrinterModels.map((model) => (
                <Chip key={model} size="sm" variant="soft" color="neutral" sx={{ flexShrink: 0 }}>
                  {model}
                </Chip>
              ))}
              {(activePlate?.nozzleSizes ?? []).map((size) => (
                <Chip key={size} size="sm" variant="soft" color="neutral" sx={{ flexShrink: 0 }}>
                  {formatNozzleDiameterLabel(size) ?? size}
                </Chip>
              ))}
              {activePlate?.plateType && (
                <Chip size="sm" variant="soft" color="warning" sx={{ flexShrink: 0 }}>
                  {plateTypeDisplayLabel(activePlate.plateType)}
                </Chip>
              )}
            </Stack>
          ) : null}
        </Stack>
        <ScrollableDialogBody sx={{ p: 0, overflowX: 'hidden' }}>
        <Stack spacing={2} sx={{ width: '100%', minWidth: 0 }}>
          {notice}
          {platesQuery.isError ? (
            <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
              <Stack spacing={0.5} alignItems="flex-start">
                <Typography level="body-sm">{tr('library.print.plates-load-failed')}</Typography>
                <Button size="sm" variant="plain" color="danger" onClick={() => void platesQuery.refetch()}>
                  {tr('common.retry')}
                </Button>
              </Stack>
            </Alert>
          ) : null}
          {plates.length > 0 && (
            <>
              <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
                <Typography level="title-sm">{tr('library.slice.section-plate')}</Typography>
                {canOpenThreeDimensionalPreview ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="plain"
                    color="neutral"
                    startDecorator={<ViewInArRoundedIcon />}
                    onClick={() => setPreviewFileId(file.id)}
                    sx={{ flexShrink: 0 }}
                  >
                    {tr('library.slice.preview')}
                  </Button>
                ) : null}
              </Stack>
              <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
                <LibraryPlateCardPicker
                  fileId={file.id}
                  resourceBasePath={resourceBasePath}
                  thumbnailVersion={file.uploadedAt}
                  plates={plates}
                  value={plateIndex}
                  onChange={setPlateIndex}
                  label={null}
                />
              </Sheet>
            </>
          )}

          <Typography level="title-sm">{tr('library.print.printers')}</Typography>
          <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
            <Stack spacing={1}>
              <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
                <Typography level="body-sm" textColor="text.tertiary">
                  {printerSelectionLocked
                    ? tr('library.print.locked-to-printer')
                    : singlePrinterMode ? tr('library.print.select-printer') : tr('library.print.select-printers')}
                </Typography>
                {!printerSelectionLocked && ((singlePrinterMode && printers.length > 1) || (!singlePrinterMode && (incompatiblePrinters.length > 0 || busyPrinters.length > 0))) && (
                  <Typography
                    level="body-sm"
                    textColor="primary.softColor"
                    sx={{ cursor: 'pointer', flexShrink: 0 }}
                    onClick={() => setShowOtherPrinters((current) => !current)}
                  >
                    {showOtherPrinters ? tr('library.print.hide-other-printers') : tr('library.print.show-other-printers')}
                  </Typography>
                )}
              </Stack>
              {printers.length === 0 && (
                <Typography level="body-sm" textColor="text.tertiary">
                  {tr('library.print.no-printers')}
                </Typography>
              )}
              {printers.length > 0 && compatiblePrinterModels.length > 0 && compatiblePrinters.length === 0 && (
                <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                  {tr('library.print.no-compatible-printers', { models: formatList(compatiblePrinterModels) })}
                </Alert>
              )}
              {visiblePrinters.map((printer) => {
                const checked = selectedIds.includes(printer.id)
                const status = statuses[printer.id]
                const available = isAvailable(printer.id)
                const modelCompatible = isPrinterModelCompatible(compatiblePrinterModels, printer.model)
                const plateNeedsClear = clearedByPrinterId[printer.id] === false
                const plateClearActionable = available && plateNeedsClear
                const selectable = available && !plateNeedsClear
                const canToggleSelection = selectable && !printerSelectionLocked
                const canConfirmClear = canClearPlate && plateClearActionable
                const toggle = () => canToggleSelection && togglePrinter(printer)
                return (
                  <Card
                    key={printer.id}
                    variant="outlined"
                    size="sm"
                    onClick={toggle}
                    sx={{
                      opacity: selectable || plateClearActionable ? 1 : 0.6,
                      cursor: canToggleSelection ? 'pointer' : canConfirmClear ? 'default' : 'not-allowed',
                      borderColor: checked ? 'var(--joy-palette-primary-500)' : undefined,
                      boxShadow: checked ? '0 0 0 1px var(--joy-palette-primary-500)' : undefined,
                      transition: 'border-color 120ms, box-shadow 120ms'
                    }}
                  >
                    <CardContent>
                      <Stack direction="row" spacing={1} alignItems="center">
                        <Checkbox
                          checked={checked}
                          disabled={!canToggleSelection}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => togglePrinter(printer)}
                        />
                        <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flex: 1, minWidth: 0 }}>
                          <Typography level="body-sm" noWrap sx={{ minWidth: 0 }}>{printer.name}</Typography>
                          <Chip size="sm" variant="soft" color="neutral" sx={{ flexShrink: 0 }}>{printer.model}</Chip>
                        </Stack>
                        <Chip
                          size="sm"
                          variant="soft"
                          onClick={canConfirmClear
                            ? async (event) => {
                              event.stopPropagation()
                              const confirmed = await confirm({
                                title: tr('library.print.confirm-plate-cleared-title'),
                                description: tr('library.print.confirm-plate-cleared', { printer: printer.name }),
                                confirmLabel: tr('library.print.plate-is-cleared'),
                                color: 'warning'
                              })
                              if (!confirmed) {
                                return
                              }
                              try {
                                await confirmPlateCleared.mutateAsync(printer.id)
                                setSelectedIds((current) => {
                                  return current.includes(printer.id) ? current : [...current, printer.id]
                                })
                              } catch {
                                // Error state is surfaced by the mutation; keep selection unchanged.
                              }
                            }
                            : undefined}
                          color={
                            modelCompatible
                              ? plateNeedsClear
                                ? 'warning'
                                : printerStatusChipColor(status, available)
                              : 'danger'
                          }
                          sx={{
                            flexShrink: 0,
                            cursor: canConfirmClear ? 'pointer' : undefined,
                            pointerEvents: canConfirmClear ? 'auto' : undefined
                          }}
                        >
                          {modelCompatible
                            ? plateNeedsClear
                              ? tr('library.print.chip-clear-plate')
                              : printerStatusChipLabel(status, available)
                            : tr('library.print.chip-model-mismatch')}
                        </Chip>
                      </Stack>

                      {!modelCompatible && compatiblePrinterModels.length > 0 && (
                        <Typography level="body-xs" color="danger" sx={{ mt: 0.5 }}>
                          {tr('library.print.only-compatible-with', { models: formatList(compatiblePrinterModels) })}
                        </Typography>
                      )}

                      <RackPrintIssuesNote status={status} />

                      {checked && filamentEntries.length > 0 && (
                        <Box
                          onClick={stopEventPropagation}
                          onMouseDown={stopEventPropagation}
                          onPointerDown={stopEventPropagation}
                          onTouchStart={stopEventPropagation}
                          sx={{ mt: 1 }}
                        >
                          <PrinterMapping
                            printer={printer}
                            status={status}
                            filaments={printerFilaments(printer.id)}
                            notice={printsOnRightNozzleOnly(nozzleLayout, printer.model)
                              ? trText(singleNozzleFileRightNozzleMessage())
                              : null}
                            usedGramsById={usedGramsById}
                            mapping={effectiveMappings[printer.id] ?? []}
                            issues={compatibilityIssuesByPrinter[printer.id] ?? []}
                            slicedNozzles={slicedNozzles}
                            autoSelectedFilamentIds={autoSelectedIdsByPrinter[printer.id]}
                            onChange={(filamentId, tray) => setSlot(printer.id, filamentId, tray)}
                          />
                        </Box>
                      )}

                      {errors[printer.id] && (
                        <Typography color="danger" level="body-xs" sx={{ mt: 0.5 }}>
                          {errors[printer.id]}
                        </Typography>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
              {environmentWarningEntries.length > 0 && (
                <Stack spacing={0.5}>
                  {environmentWarningEntries.map((warning) => (
                    <Stack
                      key={warning.printerId}
                      direction="row"
                      spacing={1}
                      alignItems="flex-start"
                      sx={{ px: 0, py: 0 }}
                    >
                      <WarningAmberRoundedIcon color="warning" fontSize="small" />
                      <Stack spacing={0.25}>
                        {environmentWarningEntries.length > 1 && (
                          <Typography level="body-xs" textColor="text.tertiary">{warning.printerName}</Typography>
                        )}
                        <Typography level="body-sm" color="warning">{warning.message}</Typography>
                      </Stack>
                    </Stack>
                  ))}
                </Stack>
              )}
              {selectedTrayWarningEntries.length > 0 && (
                <Stack spacing={0.5}>
                  {selectedTrayWarningEntries.map((entry) => (
                    <Stack
                      key={`selected-tray-${entry.printerId}`}
                      direction="row"
                      spacing={1}
                      alignItems="flex-start"
                      sx={{ px: 0, py: 0 }}
                    >
                      <WarningAmberRoundedIcon color="warning" fontSize="small" />
                      <Stack spacing={0.25}>
                        {selectedTrayWarningEntries.length > 1 && (
                          <Typography level="body-xs" textColor="text.tertiary">{entry.printerName}</Typography>
                        )}
                        {entry.warnings.map((warning) => (
                          <Typography key={`${entry.printerId}-${warning}`} level="body-sm" color="warning">{warning}</Typography>
                        ))}
                      </Stack>
                    </Stack>
                  ))}
                </Stack>
              )}
            </Stack>
          </Sheet>

          {showObjectSelection && (
            <PrintObjectsSection
              units={plateUnits}
              deselectedKeys={objectDeselection.deselectedKeys}
              onToggle={objectDeselection.toggle}
            />
          )}

          <Typography level="title-sm">{tr('library.print.print-settings')}</Typography>
          <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
            {!hasSelectedPrinters ? (
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('library.print.select-printer-for-settings')}
              </Typography>
            ) : (
              <PrintStartOptionsFields
                timelapse={timelapse}
                onTimelapseChange={updateTimelapse}
                timelapseUnavailableReason={noTimelapseReason}
                timelapseStorage={timelapseStorage}
                onTimelapseStorageChange={updateTimelapseStorage}
                externalFilamentChangeAssist={externalFilamentChangeAssist}
                onExternalFilamentChangeAssistChange={updateExternalFilamentChangeAssist}
                needsExternalSpoolChangeAssist={needsExternalSpoolChangeAssist}
                bedLevel={bedLevel}
                onBedLevelChange={updateBedLevel}
                flowCalibration={flowCalibration}
                onFlowCalibrationChange={updateFlowCalibration}
                nozzleOffsetCalibration={nozzleOffsetCalibration}
                onNozzleOffsetCalibrationChange={updateNozzleOffsetCalibration}
                capabilities={visiblePrintOptionCapabilities}
              />
            )}
          </Sheet>

          <NozzleMismatchAlert printers={selectedPrinters} statuses={statuses} entries={hardNozzleIssueEntries} />

          {(hasUnknownNozzleDiameterIssues || hasPlateTypeIssues) && (
            <Alert
              color="warning"
              variant="soft"
              startDecorator={<WarningAmberRoundedIcon />}
            >
              <Stack spacing={1} sx={{ width: '100%' }}>
                <Typography level="title-sm">
                  {hasPlateTypeIssues
                    ? tr('library.print.plate-type-mismatch')
                    : tr('library.print.nozzle-not-verified')}
                </Typography>
                <Typography level="body-sm">
                  {hasPlateTypeIssues
                    ? tr('library.print.plate-type-mismatch-detail')
                    : tr('library.print.nozzle-not-verified-detail')}
                </Typography>
                {unknownNozzleIssueEntries.map(([printerId, issues]) => {
                  const printer = printers.find((entry) => entry.id === printerId)
                  const printerName = printer?.name ?? printerId
                  const nozzleCount = printer ? resolvePrinterNozzleCount(printer, statuses[printerId]) : null
                  return (
                    <Stack key={`nozzle-${printerId}`} spacing={0.25}>
                      <Typography level="body-sm" fontWeight="lg">{printerName}</Typography>
                      {issues.map((issue) => (
                        <Typography key={nozzleIssueKey(issue)} level="body-xs">
                          {formatNozzleDiameterIssue(issue, nozzleCount)}
                        </Typography>
                      ))}
                    </Stack>
                  )
                })}
                {plateTypeIssueEntries.map(([printerId, issue]) => {
                  const printerName = printers.find((printer) => printer.id === printerId)?.name ?? printerId
                  return issue ? (
                    <Stack key={`plate-${printerId}`} spacing={0.25}>
                      <Typography level="body-sm" fontWeight="lg">{printerName}</Typography>
                      <Typography level="body-xs">{formatPlateTypeIssue(issue)}</Typography>
                    </Stack>
                  ) : null
                })}
                {hasPlateTypeIssues && (
                  <Checkbox
                    label={tr('library.print.allow-plate-type')}
                    checked={allowPlateTypeMismatch}
                    onChange={(event) => setAllowPlateTypeMismatch(event.target.checked)}
                  />
                )}
              </Stack>
            </Alert>
          )}

          <FilamentTrackSwitchMismatchAlert
            entries={trackSwitchMismatches}
            confirmed={allowFilamentTrackSwitchMismatch}
            onConfirmedChange={setAllowFilamentTrackSwitchMismatch}
          />

          {selectedModelMismatchPrinters.length > 0 ? (
            <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
              <Stack spacing={1}>
                <Typography level="title-sm">{tr('library.print.model-mismatch-title')}</Typography>
                <Typography level="body-sm">
                  {tr('library.print.model-mismatch-detail', {
                    count: selectedModelMismatchPrinters.length,
                    models: formatList(compatiblePrinterModels),
                    printers: selectedModelMismatchPrinters.map((printer) => `${printer.name} (${printer.model})`).join(', ')
                  })}
                </Typography>
                {/* Re-slicing for the selected printer is the real fix; the checkbox below prints the
                    file as it is. */}
                <Typography level="body-sm">{tr('library.print.model-mismatch-reslice')}</Typography>
                {onReslice ? (
                  <Button
                    size="sm"
                    variant="soft"
                    color="warning"
                    startDecorator={<ContentCutRoundedIcon />}
                    onClick={onReslice}
                    disabled={submitting}
                    sx={{ alignSelf: 'flex-start' }}
                  >
                    {tr('printer.history.slice-again')}
                  </Button>
                ) : null}
                <Checkbox
                  label={tr('library.print.allow-model-mismatch')}
                  checked={allowPrinterModelMismatch}
                  onChange={(event) => setAllowPrinterModelMismatch(event.target.checked)}
                />
              </Stack>
            </Alert>
          ) : null}

          <PrintStartBlockedAlert blocks={startBlocks} />
          <PrintTrayIssuesAlert entries={trayIssueEntries} />
          <RackPrintAdvisoriesAlert entries={rackAdvisoryEntries} />

          <LowFilamentAlert
            entries={lowFilamentEntries}
            confirmed={allowInsufficientFilament}
            onConfirmedChange={setAllowInsufficientFilament}
          />

          <FilamentBlacklistAlert
            entries={blacklistEntries}
            confirmed={allowBlacklistedFilament}
            onConfirmedChange={setAllowBlacklistedFilament}
          />

          <FilamentTrackSwitchArrangementAlert entries={trackSwitchArrangements} />

          {(hasHardCompatibilityIssues || hasSoftCompatibilityIssues) && (
            <Alert
              color={hasHardCompatibilityIssues ? 'danger' : 'warning'}
              variant="soft"
              startDecorator={hasHardCompatibilityIssues ? <ErrorOutlineRoundedIcon /> : <WarningAmberRoundedIcon />}
            >
              <Stack spacing={1} sx={{ width: '100%' }}>
                <Typography level="title-sm">
                  {hasHardCompatibilityIssues ? tr('library.print.tray-nozzle-mismatch') : tr('library.print.filament-mismatch')}
                </Typography>
                <Typography level="body-sm">
                  {hasHardCompatibilityIssues
                    ? tr('library.print.tray-nozzle-mismatch-detail')
                    : tr('library.print.filament-mismatch-detail')}
                </Typography>
                {hardCompatibilityIssueEntries.map(([printerId, issues]) => {
                  const printer = printers.find((entry) => entry.id === printerId)
                  const printerName = printer?.name ?? printerId
                  const nozzleCount = printer ? resolvePrinterNozzleCount(printer, statuses[printerId]) : null
                  return (
                    <Stack key={printerId} spacing={0.25}>
                      <Typography level="body-sm" fontWeight="lg">{printerName}</Typography>
                      {issues.map((issue) => (
                        <Typography key={`${printerId}-${issue.filamentId}`} level="body-xs">
                          {formatCompatibilityIssue(issue, nozzleCount)}
                        </Typography>
                      ))}
                    </Stack>
                  )
                })}
                {softCompatibilityIssueEntries.map(([printerId, issues]) => {
                  const printer = printers.find((entry) => entry.id === printerId)
                  const printerName = printer?.name ?? printerId
                  const nozzleCount = printer ? resolvePrinterNozzleCount(printer, statuses[printerId]) : null
                  return (
                    <Stack key={`soft-${printerId}`} spacing={0.25}>
                      <Typography level="body-sm" fontWeight="lg">{printerName}</Typography>
                      {issues.map((issue) => (
                        <Typography key={`soft-${printerId}-${issue.filamentId}`} level="body-xs">
                          {formatCompatibilityIssue(issue, nozzleCount)}
                        </Typography>
                      ))}
                    </Stack>
                  )
                })}
                <Checkbox
                  label={tr('library.print.allow-tray-assignments')}
                  checked={allowIncompatibleFilament}
                  onChange={(event) => setAllowIncompatibleFilament(event.target.checked)}
                />
              </Stack>
            </Alert>
          )}
        </Stack>
        </ScrollableDialogBody>
        <DialogActions sx={{ pt: 1, justifyContent: 'space-between' }}>
          {onBack ? (
            <Button
              variant="plain"
              color="neutral"
              startDecorator={<ArrowBackRoundedIcon />}
              onClick={onBack}
              disabled={submitting}
            >
              {tr('common.back')}
            </Button>
          ) : (
            <Box />
          )}
          <Stack direction="row" spacing={1}>
            <Button variant="plain" onClick={onClose} disabled={submitting}>{tr('common.cancel')}</Button>
            <Button
              loading={submitting}
              disabled={
                !hasValidPrintOptions
                || platesQuery.isPending
                || platesQuery.isError
                || selectedIds.length === 0
                || !allMappingsComplete
                || startBlocks.length > 0
                || hasPrintTrayIssues(trayIssueEntries)
                || hasHardNozzleDiameterIssues
                || (hasPlateTypeIssues && !allowPlateTypeMismatch)
                || (selectedModelMismatchPrinters.length > 0 && !allowPrinterModelMismatch)
                || (trackSwitchMismatches.length > 0 && !allowFilamentTrackSwitchMismatch)
                || (lowFilamentEntries.length > 0 && !allowInsufficientFilament)
                || (hasBlacklistedFilament && !allowBlacklistedFilament)
                || ((hasHardCompatibilityIssues || hasSoftCompatibilityIssues) && !allowIncompatibleFilament)
              }
              onClick={submit}
            >
              {submitLabel ?? tr('library.print.print-on-printers', { count: selectedIds.length })}
            </Button>
          </Stack>
        </DialogActions>
        </ScrollableModalDialog>
      </Modal>
      <PluginSlot
        name="library.overlays"
        context={{
          previewFileId,
          previewPlateIndex: plateIndex,
          onPreviewPrint: (nextPlateIndex: number) => {
            setPlateIndex(nextPlateIndex)
            setPreviewFileId(null)
          },
          onPreviewClose: () => setPreviewFileId(null)
        }}
      />
    </>
  )
}

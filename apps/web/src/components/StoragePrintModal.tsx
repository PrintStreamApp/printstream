/**
 * "Send to printer" dialog for files stored directly on a Bambu printer.
 *
 * Extracted from `PrinterStorageModal` (its sole caller). Owns plate
 * selection, AMS filament-to-tray mapping, print-option preferences, and
 * the readiness/compatibility checks for printing an on-printer file. It is
 * a callback-only surface: the parent owns the print mutation and passes
 * `onSubmit`/`onCancel`, so this dialog stays free of dispatch concerns.
 *
 * The mapping UI is the shared {@link PrinterMapping} (this file used to carry
 * a drifted copy), and the default tray selection is the shared print matcher
 * via `lib/autoTrayMatch.ts`, exact type+colour matches only, nozzle- and
 * remaining-aware, layered UNDER the user's explicit picks with
 * `mergeAmsMapping` so a live status update can never clobber a chosen slot.
 */
import { useEffect, useMemo, useState } from 'react'
import { PrintObjectsSection } from './library/PrintObjectsSection'
import { PrintStartOptionsFields } from './library/PrintStartOptionsFields'
import { plateHasSliceData } from '../lib/slicingPresetMatching'
import {
  Alert,
  Button,
  Checkbox,
  DialogActions,
  FormControl,
  FormLabel,
  ModalClose,
  Option,
  Select,
  Stack,
  Typography
} from '@mui/joy'
import { useQuery } from '@tanstack/react-query'
import {
  findFilamentCompatibilityIssues,
  getPrinterPrintOptionCapabilities,
  getPrinterPrintStartOptions,
  loadedSlotsFromStatus,
  mergeAmsMapping,
  platePrintUnits,
  fileNozzleLayout,
  printsOnRightNozzleOnly,
  resolveFilamentPrintNozzleId,
  singleNozzleFileRightNozzleMessage,
  trayCanSatisfyRequirement,
  withPrintNozzleIds,
  filamentTrackSwitchArrangement,
  filamentTrackSwitchMismatch,
  isPrinterModelCompatible,
  findRackPrintAdvisories,
  type FilamentCompatibilityIssue,
  type PrintNozzleOffsetCalibrationMode,
  type PrintOnOffAutoMode,
  type PrintTimelapseStorage,
  type Printer,
  type PrinterStatus,
  type PrinterTrayMapping,
  type ThreeMfIndex,
  type ThreeMfProjectFilament
} from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { readCurrentWorkspaceScopeKey, workspaceQueryKeys } from '../lib/workspaceScope'
import {
  arePrintStartModesAvailable,
  clampPrintStartMode,
  DEFAULT_PRINT_START_OPTIONS,
  resolvePrintStartDefaults
} from '../lib/printStartOptions'
import { BackAwareModal as Modal } from './BackAwareModal'
import { DialogSection } from './DialogSection'
import { FilamentBlacklistAlert } from './FilamentBlacklistAlert'
import { FilamentTrackSwitchArrangementAlert } from './FilamentTrackSwitchArrangementAlert'
import { FilamentTrackSwitchMismatchAlert } from './FilamentTrackSwitchMismatchAlert'
import { LowFilamentAlert } from './LowFilamentAlert'
import { PrintStartBlockedAlert } from './PrintStartBlockedAlert'
import { PrintTrayIssuesAlert } from './PrintTrayIssuesAlert'
import { findPrintStartBlocks } from '../lib/printStartBlocks'
import { hasPrintTrayIssues, printTrayIssueEntry } from '../lib/printTrayIssues'
import { RackPrintAdvisoriesAlert } from './RackPrintAdvisoriesAlert'
import { RackPrintIssuesNote } from './RackPrintIssuesNote'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { autoSelectedFilamentIds, computeAutoTrayMapping } from '../lib/autoTrayMatch'
import { spoolChoiceWarnings } from '../lib/spoolChoiceWarnings'
import { filamentBlacklistConsentSignature, findPrinterFilamentBlacklist, hasBlacklistProhibitions } from '../lib/filamentBlacklist'
import { findPrinterLowFilamentSlots, printerSlotLabeller } from '../lib/lowFilament'
import { useSlotFilamentIdentityLookup } from '../lib/slotFilamentIdentity'
import {
  buildPrinterTrayGroups,
  mappedTrayLabel,
  buildPrinterTrayMap,
  formatCompatibilityIssue,
  plateMappingNeedsExternalSpoolChangeAssist,
  visibleMappingFilaments,
  type PrinterTrayOption
} from '../lib/libraryViewHelpers'
import { PrinterMapping } from './library/PrinterMapping'
import { filterTrayGroupsForFilament, sanitizeTrayMapping } from '../lib/printerTrayMapping'
import { slicedNozzlesByFilament } from '../lib/slicedNozzles'
import { formatList, trText, useTr } from '../localization/i18n'
import { localizedNozzleLabel } from '../lib/nozzleLabel'
import { usePlateObjectDeselection } from '../hooks/usePlateObjectDeselection'
import { confirmTimelapseRisks, timelapseNeedsMemoryCard, timelapseUnavailableReason } from '../lib/timelapseIssues'
import { usePromptDialog } from './PromptDialogProvider'

/** A translator, as `useTr` returns. */
type Translate = ReturnType<typeof useTr>['tr']

export function StoragePrintModal({
  printer,
  filePath,
  submitting,
  error,
  onSubmit,
  onCancel
}: {
  printer: Printer
  filePath: string
  submitting: boolean
  error: string | null
  onSubmit: (opts: {
    plate: number
    bedLevel: PrintOnOffAutoMode
    vibrationCompensation: boolean
    flowCalibration: PrintOnOffAutoMode
    timelapse: boolean
    timelapseStorage: PrintTimelapseStorage
    externalFilamentChangeAssist: boolean
    nozzleOffsetCalibration: PrintNozzleOffsetCalibrationMode
    amsMapping?: PrinterTrayMapping[]
    allowIncompatibleFilament: boolean
    allowPrinterModelMismatch: boolean
    allowFilamentTrackSwitchMismatch: boolean
    allowInsufficientFilament: boolean
    allowBlacklistedFilament: boolean
    /** Individual placements to exclude, by instance `identify_id`. */
    skipInstances?: number[]
  }) => void
  onCancel: () => void
}) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const printerId = printer.id
  const [plate, setPlate] = useState(1)
  const [bedLevel, setBedLevel] = useState<PrintOnOffAutoMode>('auto')
  const [flowCalibration, setFlowCalibration] = useState<PrintOnOffAutoMode>('auto')
  const [timelapse, setTimelapse] = useState(false)
  const [timelapseStorage, setTimelapseStorage] = useState<PrintTimelapseStorage>('external')
  const [externalFilamentChangeAssist, setExternalFilamentChangeAssist] = useState(false)
  const [nozzleOffsetCalibration, setNozzleOffsetCalibration] = useState<PrintNozzleOffsetCalibrationMode>('auto')
  const [printOptionsInitialized, setPrintOptionsInitialized] = useState(false)
  const [allowIncompatibleFilament, setAllowIncompatibleFilament] = useState(false)
  const [allowPrinterModelMismatch, setAllowPrinterModelMismatch] = useState(false)
  const [allowFilamentTrackSwitchMismatch, setAllowFilamentTrackSwitchMismatch] = useState(false)
  const [allowInsufficientFilament, setAllowInsufficientFilament] = useState(false)
  const [allowBlacklistedFilament, setAllowBlacklistedFilament] = useState(false)
  /**
   * Explicit user tray picks only; `-1`/absent rows fall back to the matcher's
   * suggestion. Merged with `mergeAmsMapping` (the same precedence the queue
   * dispatch uses) so recomputing the suggestion on a status update can never
   * clobber a slot the user chose.
   */
  const [explicitMapping, setExplicitMapping] = useState<number[]>([])
  const fileName = filePath.split('/').pop() || filePath
  const workspaceScopeKey = readCurrentWorkspaceScopeKey()
  const statusQuery = useQuery<Record<string, PrinterStatus>>({
    queryKey: workspaceQueryKeys.printerStatus(workspaceScopeKey),
    queryFn: () => Promise.resolve({}),
    initialData: {},
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  })
  const statuses = useMemo(() => statusQuery.data ?? {}, [statusQuery.data])
  const status = statuses[printerId]
  const printStartOptions = useMemo(
    () => getPrinterPrintStartOptions(
      printer.model,
      status
        ? {
            printOptions: status.printOptions,
            printStartOptions: status.printStartOptions
          }
        : null
    ),
    [printer.model, status]
  )
  const optionCapabilities = useMemo(
    () => getPrinterPrintOptionCapabilities(
      printer.model,
      status
        ? {
            printOptions: status.printOptions,
            printStartOptions: status.printStartOptions
          }
        : null
    ),
    [printer.model, status]
  )
  const resolvedDefaultPrintOptions = useMemo(
    () => resolvePrintStartDefaults(DEFAULT_PRINT_START_OPTIONS, printStartOptions),
    [printStartOptions]
  )
  const platesQuery = useQuery({
    queryKey: ['printer-storage-plates', printerId, filePath],
    queryFn: ({ signal }) =>
      apiFetch<ThreeMfIndex>(
        `/api/printers/${printerId}/storage/plates?path=${encodeURIComponent(filePath)}`,
        { signal }
      ),
    enabled: /\.3mf$/i.test(fileName),
    staleTime: 60_000
  })
  const plates = useMemo(() => platesQuery.data?.plates ?? [], [platesQuery.data])
  const projectFilaments = useMemo(() => platesQuery.data?.projectFilaments ?? [], [platesQuery.data])
  const compatiblePrinterModels = useMemo(() => platesQuery.data?.compatiblePrinterModels ?? [], [platesQuery.data])
  const hasPrinterModelMismatch = !isPrinterModelCompatible(compatiblePrinterModels, printer.model)
  // Same rule and same alert as the library print dialog, a file already on the printer's storage
  // still has to have been sliced for the kind of machine it is about to print on. Undefined (an
  // older server that does not send the flag) reads as unknown, not as "no switch".
  const trackSwitchMismatches = useMemo(() => {
    const mismatch = filamentTrackSwitchMismatch(platesQuery.data?.slicedWithFilamentTrackSwitch, status)
    return mismatch
      ? [{ printerId, printerName: printer.name, printerHasSwitch: mismatch.printerHasSwitch }]
      : []
  }, [platesQuery.data, printer.name, printerId, status])
  const activePlate = useMemo(
    () => plates.find((entry) => entry.index === plate) ?? plates[0],
    [plates, plate]
  )
  /**
   * Per-COPY deselection (sliced plates with a real object list only). A unit is one placement,
   * so a duplicated object offers one row per copy. The selection rides the request as
   * `skipObjects` + `skipInstances`; the server maps both to instance identify_ids, sends them in
   * the start command, and keeps a mid-print skip fallback armed for firmware that ignores the
   * start-command field.
   */
  const slicedNozzles = useMemo(
    () => slicedNozzlesByFilament(activePlate?.filaments, activePlate?.nozzleSizes),
    [activePlate]
  )
  const plateObjects = useMemo(() => activePlate?.objects ?? [], [activePlate])
  const plateUnits = useMemo(() => platePrintUnits(plateObjects), [plateObjects])
  const showObjectSelection = plateHasSliceData(activePlate) && plateUnits.length >= 2
  const activePlateIndex = activePlate?.index ?? null
  const objectDeselection = usePlateObjectDeselection({
    units: plateUnits,
    plateKey: `${filePath}|${activePlateIndex ?? ''}`
  })
  useEffect(() => {
    // The explicit tray picks are per-plate, like the object selection; the auto layer re-derives on its own.
    setExplicitMapping([])
  }, [filePath, activePlateIndex])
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
  const usedGramsById = useMemo(() => {
    const map = new Map<number, number>()
    for (const filament of activePlate?.filaments ?? []) {
      if (filament.usedGrams != null) map.set(filament.id, filament.usedGrams)
    }
    return map
  }, [activePlate])
  const visibleFilaments = useMemo(
    () => visibleMappingFilaments(filamentEntries, usedIds, true),
    [filamentEntries, usedIds]
  )
  /**
   * The mapping filaments with each nozzle resolved for this printer: a single-nozzle file on a
   * dual-nozzle printer prints on the right nozzle only (`filament-print-nozzle.ts`). The picker,
   * auto suggestion, completeness check and low-filament pooling read these; the compatibility
   * alert keeps the file's own bindings, because that rule has no override.
   */
  const nozzleLayout = useMemo(
    () => fileNozzleLayout({ projectExtruderCount: platesQuery.data?.projectExtruderCount, compatiblePrinterModels }),
    [compatiblePrinterModels, platesQuery.data?.projectExtruderCount]
  )
  const rightNozzleOnly = printsOnRightNozzleOnly(nozzleLayout, printer.model)
  const printFilaments = useMemo(
    () => withPrintNozzleIds(visibleFilaments, nozzleLayout, printer.model),
    [nozzleLayout, printer.model, visibleFilaments]
  )
  const trayGroups = useMemo(() => buildPrinterTrayGroups(status), [status])
  const trayByMappingValue = useMemo(() => buildPrinterTrayMap(status), [status])
  const resolveSlotFilament = useSlotFilamentIdentityLookup()
  const autoMapping = useMemo(
    () => computeAutoTrayMapping(printerId, status, printFilaments, usedGramsById, resolveSlotFilament, slicedNozzles),
    [printFilaments, printerId, resolveSlotFilament, status, usedGramsById, slicedNozzles]
  )
  const effectiveMapping = useMemo(
    () => mergeAmsMapping(explicitMapping, autoMapping) ?? [],
    [autoMapping, explicitMapping]
  )
  const needsExternalSpoolChangeAssist = useMemo(
    () => plateMappingNeedsExternalSpoolChangeAssist(effectiveMapping, visibleFilaments),
    [effectiveMapping, visibleFilaments]
  )
  const autoSelectedIds = useMemo(
    () => autoSelectedFilamentIds(visibleFilaments, autoMapping, explicitMapping),
    [autoMapping, explicitMapping, visibleFilaments]
  )

  const mappingCapable = trayGroups.length > 0 && visibleFilaments.length > 0
  const mappedCompatibilityIssues = useMemo(
    () => getStorageMappedCompatibilityIssues(visibleFilaments, trayByMappingValue, effectiveMapping),
    [effectiveMapping, trayByMappingValue, visibleFilaments]
  )
  const automaticCompatibilityIssues = useMemo(
    () => getStorageAutomaticCompatibilityIssues(activePlate, status, (nozzleId) => resolveFilamentPrintNozzleId(nozzleId, nozzleLayout, printer.model)),
    [activePlate, nozzleLayout, printer.model, status]
  )
  const hardCompatibilityIssues = useMemo(
    () => mappedCompatibilityIssues.filter((issue) => issue.nozzleMismatch),
    [mappedCompatibilityIssues]
  )
  const softCompatibilityIssues = useMemo(
    () => mappedCompatibilityIssues.filter((issue) => issue.typeMismatch && !issue.nozzleMismatch),
    [mappedCompatibilityIssues]
  )
  /**
   * Mapped slots that will run out. Grades `effectiveMapping`, the merge of the user's picks over
   * the matcher's suggestion, so it describes exactly what Start would send. One printer here, so
   * the entry needs no name to tell it apart.
   */
  /** Advice about the hotends this rack printer would print the file with. */
  const rackAdvisoryEntries = useMemo(
    () => [{
      printerId,
      advisories: findRackPrintAdvisories({ status, printerModel: printer.model, plateFilaments: printFilaments, amsMapping: effectiveMapping })
    }],
    [effectiveMapping, printFilaments, printer.model, printerId, status]
  )
  /** Chosen printers busy with a filament change or their rack; nothing starts on them until they are done. */
  const startBlocks = findPrintStartBlocks([printer], { [printer.id]: status })
  /** Chosen slots the printer does not have, or cannot print from; these stop the print. */
  const trayIssueEntries = useMemo(
    () => [printTrayIssueEntry({ printer, status, plateFilaments: activePlate?.filaments, amsMapping: effectiveMapping })],
    [activePlate, effectiveMapping, printer, status]
  )
  const lowFilamentEntries = useMemo(
    () => [{
      printerId,
      printerName: null,
      issues: findPrinterLowFilamentSlots(
        printerId,
        status,
        printFilaments,
        usedGramsById,
        effectiveMapping,
        resolveSlotFilament
      ),
      slotLabel: printerSlotLabeller(status)
    }].filter((entry) => entry.issues.length > 0),
    [effectiveMapping, printFilaments, printerId, resolveSlotFilament, status, usedGramsById]
  )
  /**
   * Spools that would be better off behind the other Filament Track Switch inlet. Advisory only,
   * so it never gates Start; inert until FTS firmware ships.
   */
  const trackSwitchArrangements = useMemo(() => {
    const arrangement = filamentTrackSwitchArrangement({
      optimalAssignment: activePlate?.optimalAssignment,
      status,
      amsMapping: effectiveMapping
    })
    if (!arrangement || arrangement.moves.length === 0) return []
    return [{
      printerId,
      printerName: null,
      moves: arrangement.moves,
      slotLabel: printerSlotLabeller(status)
    }]
  }, [activePlate?.optimalAssignment, effectiveMapping, printerId, status])
  /** Materials Bambu forbids or cautions against on this machine, for the trays Start would send. */
  const blacklistEntries = useMemo(() => {
    const entry = findPrinterFilamentBlacklist(
      printerId,
      printer.model,
      status,
      effectiveMapping,
      (activePlate?.filaments ?? []).map((filament) => filament.id),
      undefined, undefined, resolveSlotFilament
    )
    return entry ? [entry] : []
  }, [activePlate, effectiveMapping, printer.model, printerId, status, resolveSlotFilament])
  const hasBlacklistedFilament = hasBlacklistProhibitions(blacklistEntries)
  // Drop the consent when what it consents to changes; see the same effect in `library/PrintModal`.
  const blacklistSignature = useMemo(
    () => filamentBlacklistConsentSignature(blacklistEntries),
    [blacklistEntries]
  )

  useEffect(() => {
    setAllowBlacklistedFilament(false)
  }, [blacklistSignature])
  // What the slice says about recording this plate; only what is sent follows it (see `PrintModal`).
  const noTimelapseReason = timelapseUnavailableReason(activePlate?.timelapseIssues)
  const recordsTimelapse = timelapse && noTimelapseReason === null
  const timelapseNeedsCard = recordsTimelapse
    && timelapseNeedsMemoryCard(timelapseStorage, printStartOptions.internalTimelapseStorage.supported)
  const selectedTrayWarnings = useMemo(
    () => getStorageSelectedTrayWarnings(tr, { mapping: effectiveMapping, trayByMappingValue, visibleFilaments, timelapseNeedsCard, status }),
    [effectiveMapping, status, timelapseNeedsCard, tr, trayByMappingValue, visibleFilaments]
  )
  const allMappingsComplete = useMemo(() => {
    if (!mappingCapable) return true
    return printFilaments.every((filament) => {
      const selectedValue = effectiveMapping[filament.id - 1] ?? -1
      if (selectedValue < 0) return false
      const allowedValues = new Set(
        filterTrayGroupsForFilament(trayGroups, filament.nozzleId ?? null)
          .flatMap((group) => group.trays)
          .map((tray) => tray.mappingValue)
      )
      return allowedValues.has(selectedValue)
    })
  }, [effectiveMapping, mappingCapable, printFilaments, trayGroups])
  const issueSignature = useMemo(
    () => JSON.stringify({ mappedCompatibilityIssues, automaticCompatibilityIssues }),
    [automaticCompatibilityIssues, mappedCompatibilityIssues]
  )
  const hasPrintSettings =
    optionCapabilities.timelapse
    || optionCapabilities.bedLevel
    || optionCapabilities.flowCalibration
    || optionCapabilities.internalTimelapseStorage
    || (optionCapabilities.externalFilamentChangeAssist && needsExternalSpoolChangeAssist)
    || optionCapabilities.nozzleOffsetCalibration
  const showCompatibilitySection =
    platesQuery.isLoading
    || selectedTrayWarnings.length > 0
    || (mappingCapable && hardCompatibilityIssues.length > 0)
    || (mappingCapable && softCompatibilityIssues.length > 0)
    || (!mappingCapable && automaticCompatibilityIssues.length > 0)
    || startBlocks.length > 0
    || hasPrintTrayIssues(trayIssueEntries)
    || hasPrinterModelMismatch
    || error != null

  useEffect(() => {
    setAllowIncompatibleFilament(false)
  }, [filePath, issueSignature])

  useEffect(() => {
    setAllowPrinterModelMismatch(false)
  }, [filePath, hasPrinterModelMismatch])

  useEffect(() => {
    if (printOptionsInitialized) return
    setBedLevel(resolvedDefaultPrintOptions.bedLevel)
    setFlowCalibration(resolvedDefaultPrintOptions.flowCalibration)
    setTimelapse(resolvedDefaultPrintOptions.timelapse)
    setTimelapseStorage(resolvedDefaultPrintOptions.timelapseStorage)
    setExternalFilamentChangeAssist(resolvedDefaultPrintOptions.externalFilamentChangeAssist)
    setNozzleOffsetCalibration(resolvedDefaultPrintOptions.nozzleOffsetCalibration)
    setPrintOptionsInitialized(true)
  }, [printOptionsInitialized, resolvedDefaultPrintOptions])

  // Firmware detail can arrive after the model fallback initialized these controls. Keep the
  // selection representable if that more precise capability report removes an Auto choice.
  useEffect(() => {
    setBedLevel((mode) => clampPrintStartMode(mode, printStartOptions.bedLevel))
    setFlowCalibration((mode) => clampPrintStartMode(mode, printStartOptions.flowCalibration))
  }, [bedLevel, flowCalibration, printStartOptions])

  const hasValidPrintOptions = arePrintStartModesAvailable({ bedLevel, flowCalibration }, printStartOptions)

  const updateBedLevel = (value: PrintOnOffAutoMode) => {
    setBedLevel(value)
  }

  const updateFlowCalibration = (value: PrintOnOffAutoMode) => {
    setFlowCalibration(value)
  }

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

  return (
    <Modal open onClose={() => { if (!submitting) onCancel() }}>
      <ScrollableModalDialog sx={{ width: { xs: '96vw', sm: 560 }, maxWidth: '100%' }}>
        <ModalClose disabled={submitting} />
        <Typography level="h4">{tr('library.print.send-to-printer')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary" sx={{ mb: 1 }} noWrap>
          {fileName}
        </Typography>
        <ScrollableDialogBody>
        <Stack spacing={2}>
          {plates.length > 1 && (
            <DialogSection title={tr('library.slice.section-plate')}>
              <FormControl>
                <FormLabel>{tr('library.slice.section-plate')}</FormLabel>
                <Select value={plate} onChange={(_event, value) => value && setPlate(value)}>
                  {plates.map((entry) => (
                    <Option key={entry.index} value={entry.index}>
                      {entry.name?.trim() || tr('library.slice.plate-numbered', { number: entry.index })}
                    </Option>
                  ))}
                </Select>
              </FormControl>
            </DialogSection>
          )}
          {mappingCapable && (
            <DialogSection title={tr('library.print.filament-mapping')}>
              <RackPrintIssuesNote status={status} />
              <PrinterMapping
                printer={printer}
                status={status}
                filaments={printFilaments}
                notice={rightNozzleOnly ? trText(singleNozzleFileRightNozzleMessage()) : null}
                usedGramsById={usedGramsById}
                mapping={effectiveMapping}
                issues={mappedCompatibilityIssues}
                slicedNozzles={slicedNozzles}
                autoSelectedFilamentIds={autoSelectedIds}
                onChange={(filamentId, tray) => {
                  setExplicitMapping((current) => {
                    const updated = [...current]
                    while (updated.length <= filamentId - 1) updated.push(-1)
                    updated[filamentId - 1] = tray
                    return updated
                  })
                }}
              />
            </DialogSection>
          )}
          {showObjectSelection && (
            <PrintObjectsSection
              units={plateUnits}
              deselectedKeys={objectDeselection.deselectedKeys}
              onToggle={objectDeselection.toggle}
            />
          )}
          {hasPrintSettings && (
            <DialogSection title={tr('library.print.print-settings')}>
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
                capabilities={optionCapabilities}
              />
            </DialogSection>
          )}
          {showCompatibilitySection && (
            <DialogSection title={tr('library.print.readiness')}>
              <Stack spacing={1.25}>
                {platesQuery.isLoading && (
                  <Typography level="body-xs" textColor="text.tertiary">
                    {tr('library.print.reading-metadata')}
                  </Typography>
                )}
                {selectedTrayWarnings.length > 0 && (
                  <Alert color="warning" variant="soft">
                    <Stack spacing={0.5}>
                      {selectedTrayWarnings.map((warning) => (
                        <Typography key={warning} level="body-xs">{warning}</Typography>
                      ))}
                    </Stack>
                  </Alert>
                )}
                {hasPrinterModelMismatch && (
                  <Alert color="warning" variant="soft">
                    <Stack spacing={1}>
                      <Typography level="title-sm">{tr('library.print.model-mismatch-title')}</Typography>
                      <Typography level="body-sm">
                        {tr('library.print.model-mismatch-single', { models: formatList(compatiblePrinterModels), printer: printer.name, model: printer.model })}
                      </Typography>
                      <Checkbox
                        label={tr('library.print.allow-this-model')}
                        checked={allowPrinterModelMismatch}
                        onChange={(event) => setAllowPrinterModelMismatch(event.target.checked)}
                      />
                    </Stack>
                  </Alert>
                )}
                <FilamentTrackSwitchMismatchAlert
                  entries={trackSwitchMismatches}
                  confirmed={allowFilamentTrackSwitchMismatch}
                  onConfirmedChange={setAllowFilamentTrackSwitchMismatch}
                />
                <FilamentBlacklistAlert
                  entries={blacklistEntries}
                  confirmed={allowBlacklistedFilament}
                  onConfirmedChange={setAllowBlacklistedFilament}
                />
                <FilamentTrackSwitchArrangementAlert entries={trackSwitchArrangements} />
                <PrintStartBlockedAlert blocks={startBlocks} />
                <PrintTrayIssuesAlert entries={trayIssueEntries} />
                <RackPrintAdvisoriesAlert entries={rackAdvisoryEntries} />
                <LowFilamentAlert
                  entries={lowFilamentEntries}
                  confirmed={allowInsufficientFilament}
                  onConfirmedChange={setAllowInsufficientFilament}
                />
                {mappingCapable && hardCompatibilityIssues.length > 0 && (
                  <Alert color="danger" variant="soft">
                    <Stack spacing={1}>
                      <Typography level="title-sm">{tr('library.print.tray-nozzle-mismatch')}</Typography>
                      <Typography level="body-sm">
                        {tr('library.print.tray-nozzle-mismatch-detail')}
                      </Typography>
                      {hardCompatibilityIssues.map((issue) => (
                        <Typography key={issue.filamentId} level="body-xs">
                          {formatCompatibilityIssue(issue, status?.nozzles.length ?? null)}
                        </Typography>
                      ))}
                      <Checkbox
                        label={tr('library.print.allow-tray-assignments')}
                        checked={allowIncompatibleFilament}
                        onChange={(event) => setAllowIncompatibleFilament(event.target.checked)}
                      />
                    </Stack>
                  </Alert>
                )}
                {mappingCapable && softCompatibilityIssues.length > 0 && (
                  <Alert color="warning" variant="soft">
                    <Stack spacing={1}>
                      <Typography level="title-sm">{tr('library.print.filament-mismatch')}</Typography>
                      {softCompatibilityIssues.map((issue) => (
                        <Typography key={issue.filamentId} level="body-xs">
                          {formatCompatibilityIssue(issue, status?.nozzles.length ?? null)}
                        </Typography>
                      ))}
                      {/* The nozzle-mismatch alert above renders the same confirm
                          checkbox; never show two bound to one state. */}
                      {hardCompatibilityIssues.length === 0 && (
                        <Checkbox
                          label={tr('library.print.allow-tray-assignments')}
                          checked={allowIncompatibleFilament}
                          onChange={(event) => setAllowIncompatibleFilament(event.target.checked)}
                        />
                      )}
                    </Stack>
                  </Alert>
                )}
                {!mappingCapable && automaticCompatibilityIssues.length > 0 && (
                  <Alert color="warning" variant="soft">
                    <Stack spacing={1}>
                      <Typography level="title-sm">{tr('library.print.loaded-incompatible')}</Typography>
                      {automaticCompatibilityIssues.map((issue) => (
                        <Typography key={issue.filamentId} level="body-xs">
                          {formatStorageAutomaticCompatibilityIssue(tr, issue, status?.nozzles.length ?? null)}
                        </Typography>
                      ))}
                      <Checkbox
                        label={tr('library.print.allow-loaded-filament')}
                        checked={allowIncompatibleFilament}
                        onChange={(event) => setAllowIncompatibleFilament(event.target.checked)}
                      />
                    </Stack>
                  </Alert>
                )}
                {error && (
                  <Typography level="body-sm" color="danger">{error}</Typography>
                )}
              </Stack>
            </DialogSection>
          )}
        </Stack>
        </ScrollableDialogBody>
        <DialogActions sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onCancel} disabled={submitting}>{tr('common.cancel')}</Button>
          <Button
            onClick={async () => {
              const sendsTimelapse = recordsTimelapse && optionCapabilities.timelapse
              if (!await confirmTimelapseRisks(sendsTimelapse, activePlate?.timelapseIssues, confirm)) return
              // Resolved against the units on screen so a key left over from another plate can
              // never reach the request.
              const { skipInstances } = showObjectSelection ? objectDeselection.skipSelection : { skipInstances: [] }
              onSubmit({
                // Submit the actually-selected plate's index: the picker can resolve to a
                // plate whose number differs from the 1-based default (e.g. a single-plate
                // sliced "Plate 2" output), and the skip selection is mapped against this plate.
                plate: activePlate?.index ?? plate,
                bedLevel,
                vibrationCompensation: false,
                flowCalibration,
                timelapse: recordsTimelapse,
                timelapseStorage,
                externalFilamentChangeAssist:
                  optionCapabilities.externalFilamentChangeAssist
                  && needsExternalSpoolChangeAssist
                  && externalFilamentChangeAssist,
                nozzleOffsetCalibration,
                amsMapping: sanitizeTrayMapping(effectiveMapping) as PrinterTrayMapping[] | undefined,
                allowIncompatibleFilament,
                allowPrinterModelMismatch,
                allowFilamentTrackSwitchMismatch,
                allowInsufficientFilament,
                allowBlacklistedFilament,
                ...(skipInstances.length > 0 ? { skipInstances } : {})
              })
            }}
            loading={submitting}
            disabled={
              !hasValidPrintOptions
              || (mappingCapable && !allMappingsComplete)
              || startBlocks.length > 0
              || hasPrintTrayIssues(trayIssueEntries)
              || (hardCompatibilityIssues.length > 0 && !allowIncompatibleFilament)
              || (softCompatibilityIssues.length > 0 && !allowIncompatibleFilament)
              || (!mappingCapable && automaticCompatibilityIssues.length > 0 && !allowIncompatibleFilament)
              || (hasPrinterModelMismatch && !allowPrinterModelMismatch)
              || (trackSwitchMismatches.length > 0 && !allowFilamentTrackSwitchMismatch)
              || (lowFilamentEntries.length > 0 && !allowInsufficientFilament)
              || (hasBlacklistedFilament && !allowBlacklistedFilament)
            }
          >
            {tr('library.print.start-print')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

interface StorageCompatibilityIssue {
  filamentId: number
  filamentType: string | null
  filamentName: string | null
  nozzleId: number | null
}

/**
 * "Can any loaded slot satisfy each required filament?" for files whose trays
 * can't be mapped in this dialog (no selectable trays reported). Nozzle-aware
 * via the shared slot flattening; `resolveNozzleId` turns the file's binding into
 * the nozzle it prints on for this printer (`resolveFilamentPrintNozzleId`), the
 * same resolution the API's automatic guard applies.
 */
function getStorageAutomaticCompatibilityIssues(
  plate: ThreeMfIndex['plates'][number] | undefined,
  status: PrinterStatus | undefined,
  resolveNozzleId: (fileNozzleId: number | null) => number | null
): StorageCompatibilityIssue[] {
  if (!plate || !status) return []
  const slots = loadedSlotsFromStatus(status)
  return plate.filaments
    .map((filament) => ({
      filamentId: filament.id,
      filamentType: filament.filamentType,
      filamentName: filament.filamentName,
      nozzleId: resolveNozzleId(filament.nozzleId)
    }))
    .filter((requirement) => !slots.some((slot) => trayCanSatisfyRequirement(requirement, {
      filamentType: slot.filamentType,
      nozzleId: slot.nozzleId
    })))
}

function getStorageMappedCompatibilityIssues(
  filaments: ThreeMfProjectFilament[],
  trayByMappingValue: Map<number, PrinterTrayOption>,
  mapping: number[]
): FilamentCompatibilityIssue[] {
  const selectedTrays = new Map<number, { filamentType: string | null; label: string; nozzleId: number | null }>()
  for (const filament of filaments) {
    const mappingValue = mapping[filament.id - 1]
    if (typeof mappingValue !== 'number' || mappingValue < 0) continue
    const tray = trayByMappingValue.get(mappingValue)
    if (!tray) continue
    selectedTrays.set(filament.id, {
      filamentType: tray.filamentType,
      label: mappedTrayLabel(tray),
      nozzleId: tray.nozzleId
    })
  }

  return findFilamentCompatibilityIssues(
    filaments.map((filament) => ({
      filamentId: filament.id,
      filamentType: filament.filamentType,
      filamentName: filament.filamentName,
      nozzleId: filament.nozzleId ?? null
    })),
    selectedTrays
  )
}

function getStorageSelectedTrayWarnings(tr: Translate, input: {
  mapping: number[]
  trayByMappingValue: Map<number, PrinterTrayOption>
  visibleFilaments: ThreeMfProjectFilament[]
  /** Whether the print records a timelapse onto the memory card. */
  timelapseNeedsCard: boolean
  status: PrinterStatus | undefined
}): string[] {
  const warnings = spoolChoiceWarnings({ ...input, filaments: input.visibleFilaments })
  if (input.timelapseNeedsCard && input.status?.sdCardPresent === false) {
    warnings.push(tr('library.print.timelapse-no-sd'))
  }

  return warnings
}

function formatStorageAutomaticCompatibilityIssue(tr: Translate, issue: StorageCompatibilityIssue, nozzleCount?: number | null): string {
  const subject = tr('library.print.issue-subject', { id: issue.filamentId, filament: issue.filamentName ?? issue.filamentType ?? tr('library.print.issue-subject-fallback') })
  const nozzle = localizedNozzleLabel(issue.nozzleId, 'long', nozzleCount)
  return nozzle
    ? tr('library.print.no-loaded-tray-nozzle', { subject, nozzle })
    : tr('library.print.no-loaded-tray', { subject })
}

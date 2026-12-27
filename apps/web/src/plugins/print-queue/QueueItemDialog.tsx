/**
 * Rich create/edit dialog for a queued print. Mirrors the Print dialog's control:
 * a visual plate picker, print settings, and material mapping that adapts to the
 * target, a specific printer reuses the Print dialog's AMS tray mapper
 * ({@link PrinterMapping}), while "any printer" maps generally via the filament
 * library / custom entry ({@link QueueMaterialEditor}). Used both to add new items
 * and to edit a queued one before it dispatches.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import {
  Button,
  Checkbox,
  DialogActions,
  DialogTitle,
  FormControl,
  FormLabel,
  Input,
  ModalClose,
  Stack,
  Typography
} from '@mui/joy'
import { BackAwareModal } from '../../components/BackAwareModal'
import { usePlateObjectDeselection } from '../../hooks/usePlateObjectDeselection'
import { useQuery } from '@tanstack/react-query'
import {
  getPrinterPrintStartOptions,
  isPrinterModelCompatible,
  platePrintUnits,
  queuePrintOptionsSchema,
  queueRequiredFilamentFromPlate,
  fileNozzleLayout,
  printsOnRightNozzleOnly,
  singleNozzleFileRightNozzleMessage,
  withPrintNozzleIds,
  type PrinterModel,
  type PrinterPrintStartOptions,
  type PrinterStatus,
  type Printer,
  type QueueItem,
  type QueueOrderLink,
  type QueuePrintOptions,
  type QueueRequiredFilament,
  type QueueTarget,
  type ThreeMfIndex,
  type ThreeMfProjectFilament,
  plainFilamentType
} from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { autoSelectedFilamentIds, computeAutoTrayMapping } from '../../lib/autoTrayMatch'
import { slicedNozzlesByFilament } from '../../lib/slicedNozzles'
import { useSlotFilamentIdentityLookup } from '../../lib/slotFilamentIdentity'
import { ScrollableDialogBody, ScrollableModalDialog } from '../../components/ScrollableDialog'
import { DialogSection } from '../../components/DialogSection'
import { LibraryPlateCardPicker } from '../../components/LibraryPlateSelect'
import { PrintObjectsSection } from '../../components/library/PrintObjectsSection'
import { PrintStartOptionsFields } from '../../components/library/PrintStartOptionsFields'
import { plateHasSliceData } from '../../lib/slicingPresetMatching'
import {
  buildLibraryResourceBasePath,
  plateMappingNeedsExternalSpoolChangeAssist,
  visibleMappingFilaments
} from '../../lib/libraryViewHelpers'
import {
  arePrintStartModesAvailable,
  mergePrintStartOptions,
  resolvePrintStartDefaults
} from '../../lib/printStartOptions'
import { readCurrentWorkspaceScopeKey, workspaceQueryKeys } from '../../lib/workspaceScope'
import { toast } from '../../lib/toast'
import { confirmTimelapseRisks, timelapseUnavailableReason } from '../../lib/timelapseIssues'
import { usePromptDialog } from '../../components/PromptDialogProvider'
import { trText, useTr } from '../../localization/i18n'
import { useAddQueueItem, useUpdateQueueItem } from './api'
import { QueueMaterialEditor } from './QueueMaterialEditor'
import { QueueSpecificMaterials } from './QueueSpecificMaterials'
import { TargetSelect } from './targets'

/**
 * Trim a queue AMS mapping to its meaningful length, preserving the `-1` "auto" sentinel for
 * material-mode filaments (unlike `sanitizeTrayMapping`, which collapses `-1` to tray 0). Returns
 * undefined when nothing is explicitly slot-mapped, so a fully material/auto item carries no
 * explicit mapping and the dispatcher resolves every slot by material match.
 */
function sanitizeQueueMapping(mapping: number[]): number[] | undefined {
  let lastSet = -1
  for (let index = 0; index < mapping.length; index += 1) if ((mapping[index] ?? -1) >= 0) lastSet = index
  if (lastSet === -1) return undefined
  return mapping.slice(0, lastSet + 1).map((value) => (value == null || value < 0 ? -1 : value))
}

interface SelectedFile {
  id: string
  name: string
}

interface QueueItemDialogProps {
  open: boolean
  onClose: () => void
  /**
   * When provided, the dialog shows a "Back" action that returns to the step it was
   * opened from (e.g. the slice settings in the slice-to-queue flow), which stays
   * mounted underneath. Without it, only Cancel is offered.
   */
  onBack?: () => void
  /** Shown above everything else, such as the warnings of the slice that just made the file. */
  notice?: ReactNode
  /** Create with a known file (library menu); omit for the searchable Queue-tab add. */
  fixedFile?: SelectedFile
  /** Preselect this plate (e.g. an order item's plate). */
  defaultPlate?: number
  /** When queuing an order item, link the created item to its order print (fixes quantity to 1). */
  orderLink?: QueueOrderLink
  /** Edit an existing queued item. */
  item?: QueueItem
}

function decodeTarget(value: string): QueueTarget {
  if (value.startsWith('printer:')) return { kind: 'printer', printerId: value.slice('printer:'.length), model: null }
  if (value.startsWith('model:')) return { kind: 'model', printerId: null, model: value.slice('model:'.length) }
  return { kind: 'any', printerId: null, model: null }
}

function encodeTarget(target: QueueItem['target']): string {
  if (target.kind === 'printer' && target.printerId) return `printer:${target.printerId}`
  if (target.kind === 'model' && target.model) return `model:${target.model}`
  return 'any'
}

function toProjectFilament(filament: ThreeMfIndex['plates'][number]['filaments'][number]): ThreeMfProjectFilament {
  return {
    id: filament.id,
    filamentType: filament.filamentType && plainFilamentType(filament.filamentType),
    filamentName: filament.filamentName,
    color: filament.color,
    nozzleId: filament.nozzleId ?? null,
    chamberTemperature: filament.chamberTemperature ?? null
  }
}

export function QueueItemDialog({ open, onClose, onBack, notice, fixedFile, defaultPlate, orderLink, item }: QueueItemDialogProps) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const isEdit = Boolean(item)
  const initialFile: SelectedFile | null = item
    ? (item.libraryFileId ? { id: item.libraryFileId, name: item.fileName } : null)
    : fixedFile ?? null

  // The file is always known up front (the Queue picker / library menu provide it,
  // or it comes from the item being edited), so there is no in-dialog file search.
  const selectedFile = initialFile
  const [plateIndex, setPlateIndex] = useState(item?.plateIndex ?? defaultPlate ?? 1)
  const [quantity, setQuantity] = useState(item?.quantity ?? 1)
  const [pinned, setPinned] = useState(item?.pinned ?? false)
  const [targetValue, setTargetValue] = useState(item ? encodeTarget(item.target) : 'any')
  const [options, setOptions] = useState<QueuePrintOptions>(item?.options ?? queuePrintOptionsSchema.parse({}))
  // Overrides default to null = "follow the file/printer"; set once the user edits.
  const [mappingOverride, setMappingOverride] = useState<number[] | null>(item?.amsMapping ?? null)
  const [materialsOverride, setMaterialsOverride] = useState<QueueRequiredFilament[] | null>(item?.requiredFilaments ?? null)

  const addItem = useAddQueueItem()
  const updateItem = useUpdateQueueItem()
  const target = decodeTarget(targetValue)

  const printersQuery = useQuery<{ printers: Printer[] }>({
    queryKey: ['printers'],
    queryFn: ({ signal }) => apiFetch<{ printers: Printer[] }>('/api/printers', { signal }),
    enabled: open
  })
  const printers = useMemo(() => printersQuery.data?.printers ?? [], [printersQuery.data])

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

  const isThreeMf = selectedFile ? /\.3mf$/i.test(selectedFile.name) : false
  // A job prints the version it was queued with, so its plates are read from there once the file moved on.
  const versionId = item?.libraryFileVersionId ?? null
  const resourceBasePath = selectedFile ? buildLibraryResourceBasePath(selectedFile.id, versionId) : null
  const platesQuery = useQuery<ThreeMfIndex>({
    queryKey: ['library-plates', selectedFile?.id ?? 'none', versionId ?? 'current'],
    queryFn: ({ signal }) => apiFetch<ThreeMfIndex>(`${resourceBasePath}/plates`, { signal }),
    enabled: open && Boolean(selectedFile) && isThreeMf,
    staleTime: 60_000
  })
  const plates = useMemo(() => platesQuery.data?.plates ?? [], [platesQuery.data])
  const activePlate = useMemo(() => plates.find((plate) => plate.index === plateIndex) ?? plates[0], [plates, plateIndex])

  // A sliced single-plate output keeps its source plate number (e.g. only "Plate 2"
  // exists), so the default index of 1 would not exist in the file: snap to the first
  // real plate once they load, otherwise the create rejects with "Plate N does not exist".
  useEffect(() => {
    const first = plates[0]
    if (first && !plates.some((plate) => plate.index === plateIndex)) setPlateIndex(first.index)
  }, [plates, plateIndex])

  // Sliced gcode is machine-specific, so only offer printers/models the file is
  // compatible with (empty = no constraint, e.g. a plain .gcode).
  const compatibleModels = useMemo(
    () => item?.compatibleModels ?? platesQuery.data?.compatiblePrinterModels ?? [],
    [item, platesQuery.data]
  )
  const compatiblePrinters = useMemo(
    () => printers.filter((printer) => isPrinterModelCompatible(compatibleModels as PrinterModel[], printer.model as PrinterModel)),
    [printers, compatibleModels]
  )

  // The file's own required filaments on the active plate (the shared builder keeps
  // usedGrams + nozzleId flowing: hand-built copies silently dropped them).
  const fileFilaments = useMemo<QueueRequiredFilament[]>(
    () => (activePlate?.filaments ?? []).map(queueRequiredFilamentFromPlate),
    [activePlate]
  )
  const projectFilaments = useMemo(() => (activePlate?.filaments ?? []).map(toProjectFilament), [activePlate])
  const usedIds = useMemo(() => new Set((activePlate?.filaments ?? []).map((filament) => filament.id)), [activePlate])
  const visibleFilaments = useMemo(() => visibleMappingFilaments(projectFilaments, usedIds, true), [projectFilaments, usedIds])
  const usedGramsById = useMemo(
    () => new Map((activePlate?.filaments ?? []).flatMap((filament) => (filament.usedGrams != null ? [[filament.id, filament.usedGrams] as const] : []))),
    [activePlate]
  )

  const effectiveMaterials = materialsOverride ?? fileFilaments

  const plateObjects = useMemo(() => activePlate?.objects ?? [], [activePlate])
  const plateUnits = useMemo(() => platePrintUnits(plateObjects), [plateObjects])
  const showObjectSelection = plateHasSliceData(activePlate) && plateUnits.length >= 2
  /**
   * Per-COPY deselection (sliced plates with a real object list only), seeded from the item's
   * stored options on the item's own plate. Items queued before instance granularity named whole
   * models (`skipObjects`), and reopening one must still show every copy of those unticked.
   * Passed through to dispatch, where the server maps both id spaces to instance identify_ids.
   */
  const objectDeselection = usePlateObjectDeselection({
    units: plateUnits,
    plateKey: String(activePlate?.index ?? plateIndex),
    seed: item
      ? { plateKey: String(item.plateIndex), skipObjects: item.options.skipObjects, skipInstances: item.options.skipInstances }
      : null
  })

  // A single-nozzle file prints on the right nozzle only of a dual-nozzle printer
  // (`filament-print-nozzle.ts`), so the target printer's auto match and slot picker resolve it.
  const nozzleLayout = useMemo(
    () => fileNozzleLayout({ projectExtruderCount: platesQuery.data?.projectExtruderCount, compatiblePrinterModels: compatibleModels }),
    [compatibleModels, platesQuery.data?.projectExtruderCount]
  )

  // Default AMS mapping for a specific-printer target (overridden once the user edits a slot).
  // Exact matches only, nozzle/refill/remaining-aware, the same suggestion the print dialogs show.
  const resolveSlotFilament = useSlotFilamentIdentityLookup()
  const slicedNozzles = useMemo(
    () => slicedNozzlesByFilament(activePlate?.filaments, activePlate?.nozzleSizes),
    [activePlate]
  )
  const computedMapping = useMemo(() => {
    if (target.kind !== 'printer' || !target.printerId) return []
    const status = statuses[target.printerId]
    if (!status) return []
    const printerModel = printers.find((printer) => printer.id === target.printerId)?.model
    return computeAutoTrayMapping(
      target.printerId,
      status,
      withPrintNozzleIds(visibleFilaments, nozzleLayout, printerModel),
      usedGramsById,
      resolveSlotFilament,
      slicedNozzles
    )
  }, [target.kind, target.printerId, statuses, usedGramsById, visibleFilaments, resolveSlotFilament, slicedNozzles, nozzleLayout, printers])
  const effectiveMapping = mappingOverride ?? computedMapping
  const needsExternalSpoolChangeAssist = useMemo(
    () => plateMappingNeedsExternalSpoolChangeAssist(effectiveMapping, visibleFilaments),
    [effectiveMapping, visibleFilaments]
  )
  // With no explicit override every filled row is the matcher's suggestion; an override's
  // rows are the user's (its -1 entries mean "resolve by material at dispatch", not auto).
  const autoSelectedIds = useMemo(
    () => (mappingOverride == null ? autoSelectedFilamentIds(visibleFilaments, computedMapping, []) : undefined),
    [computedMapping, mappingOverride, visibleFilaments]
  )

  const changePlate = (next: number) => {
    setPlateIndex(next)
    // The new plate has its own filaments and objects; drop overrides so they re-seed from it.
    setMappingOverride(null)
    setMaterialsOverride(null)
  }
  const changeTarget = (next: string) => {
    setTargetValue(next)
    setMappingOverride(null)
  }

  const targetPrinter = target.kind === 'printer' && target.printerId ? printers.find((printer) => printer.id === target.printerId) : undefined

  // Gate the Print settings to what the target actually supports, exactly like the Print
  // dialog: a specific printer uses its own (live) capabilities; "any"/model uses the union
  // over the file's compatible models. Null = no model info (plain gcode) → show the full set.
  const targetPrintStartOptions = useMemo(() => {
    const entries: PrinterPrintStartOptions[] = []
    if (target.kind === 'printer' && targetPrinter) {
      const status = statuses[targetPrinter.id]
      entries.push(getPrinterPrintStartOptions(
        targetPrinter.model as PrinterModel,
        status ? { printOptions: status.printOptions, printStartOptions: status.printStartOptions } : null
      ))
    } else {
      const models = (target.kind === 'model' && target.model ? [target.model] : compatibleModels) as PrinterModel[]
      for (const model of models) entries.push(getPrinterPrintStartOptions(model, null))
    }
    return entries.length > 0 ? mergePrintStartOptions(entries) : null
  }, [target.kind, target.model, targetPrinter, statuses, compatibleModels])

  const optionCapabilities = useMemo(() => {
    if (!targetPrintStartOptions) return null
    return {
      timelapse: targetPrintStartOptions.timelapse.supported,
      bedLevel: targetPrintStartOptions.bedLevel.supported,
      bedLevelAuto: targetPrintStartOptions.bedLevel.autoSupported,
      flowCalibration: targetPrintStartOptions.flowCalibration.supported,
      flowCalibrationAuto: targetPrintStartOptions.flowCalibration.autoSupported,
      nozzleOffsetCalibration: targetPrintStartOptions.nozzleOffsetCalibration.supported,
      internalTimelapseStorage: targetPrintStartOptions.internalTimelapseStorage.supported,
      externalFilamentChangeAssist: targetPrintStartOptions.externalFilamentChangeAssist.supported
    }
  }, [targetPrintStartOptions])

  // Queue defaults start at Auto before the file's model metadata has loaded. If the eventual
  // target only supports On/Off, move the stored selection to On before rendering or submitting;
  // otherwise Joy Select has no matching option and misleadingly displays an empty field.
  useEffect(() => {
    if (!targetPrintStartOptions) return
    setOptions((current) => {
      const resolved = resolvePrintStartDefaults(current, targetPrintStartOptions)
      if (resolved.bedLevel === current.bedLevel && resolved.flowCalibration === current.flowCalibration) {
        return current
      }
      return {
        ...current,
        bedLevel: resolved.bedLevel,
        flowCalibration: resolved.flowCalibration
      }
    })
  }, [targetPrintStartOptions])

  const hasValidPrintOptions = arePrintStartModesAvailable(options, targetPrintStartOptions)

  // What the slice says about recording this plate. Nobody is there to ask when the queue starts the
  // print, so it is settled here: the option is kept as chosen and only what is saved follows the file.
  const noTimelapseReason = timelapseUnavailableReason(activePlate?.timelapseIssues)
  const recordsTimelapse = options.timelapse && noTimelapseReason === null

  const submit = async () => {
    if (!selectedFile || !hasValidPrintOptions) return
    const savesTimelapse = recordsTimelapse && optionCapabilities?.timelapse !== false
    if (!await confirmTimelapseRisks(savesTimelapse, activePlate?.timelapseIssues, confirm)) return
    const isSpecific = target.kind === 'printer'
    // Preserve -1 (material-mode) entries so the dispatcher resolves those slots by material match.
    const amsMapping = isSpecific ? sanitizeQueueMapping(effectiveMapping) : undefined
    // Submit the actually-selected plate's index (the picker can resolve to a plate whose
    // number differs from the 1-based default, e.g. a single-plate sliced "Plate 2" output).
    const plate = activePlate?.index ?? plateIndex
    // Re-resolved through the active plate's units so a selection stored against another plate
    // can never be persisted.
    const { skipInstances } = showObjectSelection ? objectDeselection.skipSelection : { skipInstances: [] }
    const submittedOptions: QueuePrintOptions = {
      ...options,
      timelapse: recordsTimelapse,
      externalFilamentChangeAssist:
        Boolean(optionCapabilities?.externalFilamentChangeAssist)
        && needsExternalSpoolChangeAssist
        && options.externalFilamentChangeAssist,
      // A legacy whole-object selection is REWRITTEN as instances on the first save, since the
      // picker resolved it to concrete copies above; keeping both would double-describe the same
      // exclusion in two id spaces.
      skipObjects: undefined,
      skipInstances: skipInstances.length > 0 ? skipInstances : undefined
    }
    try {
      if (isEdit && item) {
        await updateItem.mutateAsync({
          id: item.id,
          input: {
            plate,
            quantity,
            pinned,
            target,
            options: submittedOptions,
            amsMapping: isSpecific ? amsMapping ?? null : null,
            ...(materialsOverride ? { requiredFilaments: materialsOverride } : {})
          }
        })
        toast.success(tr('queue.dialog.updated'))
      } else {
        await addItem.mutateAsync({
          libraryFileId: selectedFile.id,
          plate,
          // An order-linked item is one order print → always a single copy.
          quantity: orderLink ? 1 : quantity,
          pinned: orderLink ? false : pinned,
          target,
          options: submittedOptions,
          ...(isSpecific && amsMapping ? { amsMapping } : {}),
          ...(materialsOverride ? { requiredFilaments: materialsOverride } : {}),
          ...(orderLink ? { orderLink } : {}),
          label: null
        })
        toast.success(tr('queue.dialog.added', { name: selectedFile.name }))
      }
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr('queue.dialog.save-failed'))
    }
  }

  const busy = addItem.isPending || updateItem.isPending

  return (
    <BackAwareModal open={open} onClose={onClose}>
      <ScrollableModalDialog sx={{ maxWidth: 560, width: '100%' }}>
        <ModalClose />
        <DialogTitle>{isEdit ? tr('queue.dialog.edit-title') : tr('queue.add-to-queue')}</DialogTitle>
        <ScrollableDialogBody>
          <Stack spacing={2} sx={{ pt: 1 }}>
              {notice}
              <FormControl>
                <FormLabel>{tr('queue.dialog.file')}</FormLabel>
                <Typography level="body-sm" noWrap>{selectedFile?.name ?? '–'}</Typography>
                {versionId ? <Typography level="body-xs" textColor="text.tertiary">{tr('queue.earlier-version')}</Typography> : null}
              </FormControl>

              {isThreeMf && plates.length > 0 ? (
                <DialogSection title={tr('library.plate.label')}>
                  <LibraryPlateCardPicker
                    fileId={selectedFile!.id}
                    resourceBasePath={resourceBasePath ?? undefined}
                    thumbnailVersion={undefined}
                    plates={plates}
                    value={plateIndex}
                    onChange={changePlate}
                    label={null}
                  />
                </DialogSection>
              ) : null}

              <Stack direction="row" spacing={2}>
                {/* An order-linked item maps to one order print, so copies are fixed at 1. */}
                {!orderLink && (
                  <FormControl sx={{ width: 120 }}>
                    <FormLabel>{tr('queue.dialog.copies')}</FormLabel>
                    <Input
                      type="number"
                      slotProps={{ input: { min: 1, max: 999 } }}
                      value={quantity}
                      onChange={(event) => setQuantity(Math.min(999, Math.max(1, Number(event.target.value) || 1)))}
                    />
                  </FormControl>
                )}
                <FormControl sx={{ flex: 1 }}>
                  <FormLabel>{tr('queue.dialog.target-printer')}</FormLabel>
                  <TargetSelect printers={compatiblePrinters} value={targetValue} onChange={changeTarget} />
                </FormControl>
              </Stack>

              {!orderLink ? (
                <Checkbox
                  checked={pinned}
                  onChange={(event) => setPinned(event.target.checked)}
                  label={tr('queue.dialog.keep-after-printing')}
                  size="sm"
                />
              ) : null}

              {fileFilaments.length > 0 ? (
                <DialogSection title={tr('library.materials.section')}>
                  {target.kind === 'printer' ? (
                    targetPrinter ? (
                      <QueueSpecificMaterials
                        printer={targetPrinter}
                        status={statuses[targetPrinter.id]}
                        filaments={withPrintNozzleIds(visibleFilaments, nozzleLayout, targetPrinter.model)}
                        notice={printsOnRightNozzleOnly(nozzleLayout, targetPrinter.model) ? trText(singleNozzleFileRightNozzleMessage()) : null}
                        fileFilaments={fileFilaments}
                        slicedNozzles={slicedNozzles}
                        usedGramsById={usedGramsById}
                        mapping={effectiveMapping}
                        materials={effectiveMaterials}
                        autoSelectedFilamentIds={autoSelectedIds}
                        onMappingChange={setMappingOverride}
                        onMaterialsChange={setMaterialsOverride}
                      />
                    ) : (
                      <Typography level="body-xs" textColor="text.tertiary">{tr('queue.dialog.choose-printer-for-slots')}</Typography>
                    )
                  ) : (
                    <QueueMaterialEditor fileFilaments={fileFilaments} value={effectiveMaterials} usedGramsById={usedGramsById} onChange={setMaterialsOverride} />
                  )}
                </DialogSection>
              ) : null}

              {showObjectSelection && (
                <PrintObjectsSection
                  units={plateUnits}
                  deselectedKeys={objectDeselection.deselectedKeys}
                  onToggle={objectDeselection.toggle}
                />
              )}

              <DialogSection title={tr('library.print.print-settings')}>
                <PrintStartOptionsFields
                  timelapse={options.timelapse}
                  onTimelapseChange={(value) => setOptions({ ...options, timelapse: value })}
                  timelapseUnavailableReason={noTimelapseReason}
                  timelapseStorage={options.timelapseStorage}
                  onTimelapseStorageChange={(value) => setOptions({ ...options, timelapseStorage: value })}
                  externalFilamentChangeAssist={options.externalFilamentChangeAssist}
                  onExternalFilamentChangeAssistChange={(value) => setOptions({ ...options, externalFilamentChangeAssist: value })}
                  needsExternalSpoolChangeAssist={needsExternalSpoolChangeAssist}
                  bedLevel={options.bedLevel}
                  onBedLevelChange={(value) => setOptions({ ...options, bedLevel: value })}
                  flowCalibration={options.flowCalibration}
                  onFlowCalibrationChange={(value) => setOptions({ ...options, flowCalibration: value })}
                  nozzleOffsetCalibration={options.nozzleOffsetCalibration}
                  onNozzleOffsetCalibrationChange={(value) => setOptions({ ...options, nozzleOffsetCalibration: value })}
                  capabilities={optionCapabilities}
                />
              </DialogSection>
          </Stack>
        </ScrollableDialogBody>
        <DialogActions sx={{ justifyContent: onBack ? 'space-between' : undefined }}>
          {onBack && (
            <Button
              variant="plain"
              color="neutral"
              startDecorator={<ArrowBackRoundedIcon />}
              onClick={onBack}
              disabled={busy}
            >
              {tr('common.back')}
            </Button>
          )}
          <Stack direction="row" spacing={1}>
            <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.cancel')}</Button>
            <Button variant="solid" loading={busy} disabled={!selectedFile || !hasValidPrintOptions} onClick={submit}>
              {isEdit ? tr('common.save') : tr('queue.add-to-queue')}
            </Button>
          </Stack>
        </DialogActions>
      </ScrollableModalDialog>
    </BackAwareModal>
  )
}

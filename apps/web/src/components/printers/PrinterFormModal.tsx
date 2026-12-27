import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Box, Button, Checkbox, Chip, FormControl, FormHelperText, FormLabel, Input, ListDivider, ModalClose, ModalDialog, Option, Select, Stack, Typography } from '@mui/joy'
import AddIcon from '@mui/icons-material/Add'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import SaveRoundedIcon from '@mui/icons-material/SaveRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ScrollableDialogBody, ScrollableModalDialog } from '../../components/ScrollableDialog'
import { StaticPluginSlot } from '../../plugin/StaticPluginSlot'
import { LicensedPrinterBillingNotice } from './LicensedPrinterBillingNotice'
import { type BridgeSummary, type PrinterConnectionValidation, extractErrorMessage, formatNozzleDiameterLabel, getDetectedPrinterNozzleDiameters, mayRequireExternalStorageForActiveSkipObjects, isDirectPrintableFileName, resolvePrinterNozzleDiameters, type DiscoveredPrinter, type LibraryFile, type PrinterNozzleDiameterSelection, type Printer, type PrinterModel, type PrinterStatsResponse, type PrinterStatus } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { toast } from '../../lib/toast'
import { BackAwareModal as Modal } from '../../components/BackAwareModal'
import { ConnectivityGuideButton } from '../../components/ConnectivityGuideButton'
import { DialogSection } from '../../components/DialogSection'
import { buildPrinterConnectionValidationFeedback } from '../../lib/printerConnectionValidation'
import { useRuntimePolicy } from '../../lib/runtimePolicy'
import { uploadLibraryFileInChunks, type ChunkedLibraryUploadPhase } from '../../lib/chunkedLibraryUpload'
import { NOZZLE_DIAMETER_OPTIONS, installedPlateTypeChoices, formatLocalUploadPhase, printerNozzles, formatDualNozzleHardware, formatNozzleHardwareSummary } from '../../lib/printersViewHelpers'
import { DUAL_NOZZLE_PRINTER_MODELS, publicDemoPrinterMutationNotice, DEMO_TEMP_UPLOAD_MAX_BYTES } from '../../lib/printerViewConstants'
import { ProgressBar } from '../ProgressBar'
import { useTr } from '../../localization/i18n'
import { plateTypeDisplayLabel, plateTypeRejectedWarning } from '../../lib/slicingPresetMatching'
import { fileInputAccept } from '../../lib/fileInputAccept'

/**
 * Printer add/edit form modal and its supporting types/constants.
 * Includes LocalFilePrintGate, the hidden-file-input launcher used by
 * the printer card's "Print from local file" action.
 */

export interface PrinterFormValues {
  name: string
  host: string
  serial: string
  accessCode: string
  model: PrinterModel
  bridgeId: string
  currentPlateType: string | null
  currentNozzleDiameters: PrinterNozzleDiameterSelection[]
  /**
   * Manual lifetime-stats adjustments (usage from outside PrintStream's
   * tracking). Only present in edit mode when the user changed them;
   * omitted fields leave the stored adjustment untouched.
   */
  manualPrints?: number
  manualPrintHours?: number
}

interface PrinterFormModalProps {
  mode: 'add' | 'edit'
  demoMode?: boolean
  submitting: boolean
  deleting?: boolean
  error: string | null
  initialValues?: PrinterFormValues
  /** Required in `edit` mode: loads the printer's stored manual stats adjustments. */
  printerId?: string
  status?: PrinterStatus
  bridges?: BridgeSummary[]
  /** Discovered LAN printers, used in `add` mode to pre-fill the form. */
  discovered?: DiscoveredPrinter[]
  onCancel: () => void
  onSubmit: (input: PrinterFormValues) => void
  onDelete?: () => void
}

/** Two-per-row form grid that collapses back to one column on phones. */
function FieldPairRow({ children }: { children: React.ReactNode }) {
  return (
    <Box
      sx={{
        display: 'grid',
        gap: 1.25,
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' },
        alignItems: 'start'
      }}
    >
      {children}
    </Box>
  )
}

/** Prefill for the manual-stats inputs: hide zero (no adjustment) behind the placeholder. */
function formatManualStatPrefill(value: number | undefined): string {
  if (!value) return ''
  return String(Math.round(value * 100) / 100)
}

const PRINTER_MODEL_GROUPS: Array<{ label: string; models: PrinterModel[] }> = [
  { label: 'A-series', models: ['A1', 'A1mini', 'A2L'] },
  { label: 'P-series', models: ['P1P', 'P1S', 'P2S', 'P3C'] },
  { label: 'H-series', models: ['H2C', 'H2D', 'H2DPRO', 'H2S', 'H3C'] },
  { label: 'X-series', models: ['X1', 'X1C', 'X1E', 'X2D'] }
]
const OTHER_PRINTER_MODELS: PrinterModel[] = ['unknown']

/**
 * "Print from local file" launcher for a specific printer. Mounts a
 * hidden file input that fires immediately on mount, uploads the picked
 * file as a hidden bridge-backed library row, and hands the resulting
 * `LibraryFile` row back to the caller so it can open the regular
 * `PrintModal`. Cancellation (the native picker's Cancel) closes the
 * gate without uploading.
 */

export function LocalFilePrintGate({
  demoMode = false,
  printer,
  onUploaded,
  onCancel
}: {
  demoMode?: boolean
  /** The destination printer determines which bridge stores the file. */
  printer: Printer
  onUploaded: (file: LibraryFile) => void
  onCancel: () => void
}) {
  const { tr } = useTr()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ phase: ChunkedLibraryUploadPhase; uploadedBytes: number; totalBytes: number } | null>(null)
  // Use a ref (not state) so React 18 strict-mode double-mount in dev
  // does not re-fire the click after the user has already picked a file.
  const openedRef = useRef(false)

  useEffect(() => {
    if (openedRef.current) return
    openedRef.current = true
    inputRef.current?.click()
  }, [demoMode, onCancel])

  const handleFile = async (file: File) => {
    setUploading(true)
    try {
      if (!printer.bridgeId) {
        throw new Error(tr('printer.form.local-file-needs-bridge'))
      }
      setUploadProgress({ phase: 'uploading-to-server', uploadedBytes: 0, totalBytes: file.size })
      const body = await uploadLibraryFileInChunks(file, {
        hidden: true,
        bridgeId: printer.bridgeId,
        onProgress: setUploadProgress
      })
      onUploaded(body.file)
    } catch (error) {
      toast.error((error as Error).message)
      onCancel()
    } finally {
      setUploading(false)
      setUploadProgress(null)
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={fileInputAccept(['.gcode', '.gcode.3mf'])}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) {
            onCancel()
            return
          }
          if (!isDirectPrintableFileName(file.name)) {
            toast.error(tr('printer.form.local-file-wrong-type'))
            onCancel()
            return
          }
          if (demoMode && file.size > DEMO_TEMP_UPLOAD_MAX_BYTES) {
            toast.error(tr('printer.form.demo-upload-limit'))
            onCancel()
            return
          }
          void handleFile(file)
        }}
      />
      {uploading && (
        <Modal open onClose={() => undefined}>
          <ModalDialog sx={{ maxWidth: 360 }}>
            <Typography level="title-md">{tr('printer.form.uploading-to', { name: printer.name })}</Typography>
            <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
              {uploadProgress ? formatLocalUploadPhase(uploadProgress.phase) : tr('printer.form.preparing-upload')}
            </Typography>
            <ProgressBar
              value={uploadProgress ? (uploadProgress.uploadedBytes / Math.max(uploadProgress.totalBytes, 1)) * 100 : null}
              sx={{
                mt: 1,
                '--LinearProgress-thickness': '8px',
                '&::before': {
                  left: '2px',
                  inlineSize: 'max(calc(var(--LinearProgress-percent) * 1% - 4px), 0px)'
                }
              }}
            />
            {uploadProgress && (
              <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 1 }}>
                {Math.floor((uploadProgress.uploadedBytes / Math.max(uploadProgress.totalBytes, 1)) * 100)}%
              </Typography>
            )}
            <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 1 }}>
              {tr('printer.form.upload-not-saved')}
            </Typography>
          </ModalDialog>
        </Modal>
      )}
    </>
  )
}

export function PrinterFormModal({
  mode,
  demoMode = false,
  submitting,
  deleting = false,
  error,
  initialValues,
  printerId,
  status,
  bridges = [],
  discovered = [],
  onCancel,
  onSubmit,
  onDelete
}: PrinterFormModalProps) {
  const { tr } = useTr()
  const [name, setName] = useState(initialValues?.name ?? '')
  const [host, setHost] = useState(initialValues?.host ?? '')
  const [serial, setSerial] = useState(initialValues?.serial ?? '')
  const [accessCode, setAccessCode] = useState(initialValues?.accessCode ?? '')
  const [model, setModel] = useState<PrinterModel>(initialValues?.model ?? 'P1S')
  const [bridgeId, setBridgeId] = useState<string>(initialValues?.bridgeId ?? bridges[0]?.id ?? '')
  const [currentPlateType, setCurrentPlateType] = useState(initialValues?.currentPlateType ?? null)
  const [currentNozzleDiameters, setCurrentNozzleDiameters] = useState<PrinterNozzleDiameterSelection[]>(initialValues?.currentNozzleDiameters ?? [])
  const [autoDetectNozzleHardware, setAutoDetectNozzleHardware] = useState(mode === 'add' && (initialValues?.currentNozzleDiameters.length ?? 0) === 0)
  const [connectionValidation, setConnectionValidation] = useState<PrinterConnectionValidation | null>(null)
  const [connectionValidationError, setConnectionValidationError] = useState<string | null>(null)
  // Manual lifetime-stats adjustments live on the printer's stats row, not the
  // printer record, so edit mode loads them separately. `null` input state means
  // "untouched": the field shows the stored value and is omitted from the patch.
  const [manualPrintsInput, setManualPrintsInput] = useState<string | null>(null)
  const [manualPrintHoursInput, setManualPrintHoursInput] = useState<string | null>(null)
  const manualStatsQuery = useQuery({
    queryKey: ['printer-stats', printerId],
    queryFn: ({ signal }) => apiFetch<PrinterStatsResponse>(`/api/printers/${printerId}/stats`, { signal }),
    enabled: mode === 'edit' && printerId != null
  })
  const storedManualStats = manualStatsQuery.data?.stats
  const manualPrintsValue = manualPrintsInput ?? formatManualStatPrefill(storedManualStats?.manualPrints)
  const manualPrintHoursValue = manualPrintHoursInput ?? formatManualStatPrefill(storedManualStats?.manualPrintHours)
  // Managed-bridge installs own a single bundled bridge, so picking a
  // "connection location" is meaningless: auto-select it and hide the control.
  // Fall back to the picker if more than one bridge somehow exists.
  const { managedBridge } = useRuntimePolicy()
  const hideBridgePicker = managedBridge && bridges.length === 1

  const validateConnection = useMutation({
    mutationFn: (input: { host: string; serial: string; accessCode: string; bridgeId: string }) =>
      apiFetch<PrinterConnectionValidation>('/api/printers/validate', {
        method: 'POST',
        body: input
      }),
    onError: (mutationError) => {
      setConnectionValidation(null)
      setConnectionValidationError(extractErrorMessage(mutationError))
    }
  })

  const title = mode === 'add' ? tr('printer.form.add-title') : tr('printer.form.edit-title')
  const submitLabel = mode === 'add' ? tr('common.add') : tr('common.save')
  const connectionValidationFeedback = buildPrinterConnectionValidationFeedback(connectionValidation)
  const canTestConnection = Boolean(host.trim() && serial.trim() && accessCode.trim() && bridgeId) && bridges.length > 0
  const runConnectionTest = () => {
    setConnectionValidationError(null)
    setConnectionValidation(null)
    validateConnection.mutate(
      { host: host.trim(), serial: serial.trim().toUpperCase(), accessCode: accessCode.trim(), bridgeId },
      { onSuccess: (result) => setConnectionValidation(result) }
    )
  }
  const submitPending = submitting || validateConnection.isPending
  const isDualNozzleModel = DUAL_NOZZLE_PRINTER_MODELS.includes(model)
  const editableExtruderIds = isDualNozzleModel ? [0, 1] : [0]
  const detectedNozzleDiameters = getDetectedPrinterNozzleDiameters(status)
  const detectedNozzleDiameterMap = new Map(detectedNozzleDiameters.map((entry) => [entry.extruderId, entry.diameter]))
  const detectedNozzleMap = new Map(printerNozzles(status).map((entry) => [entry.extruderId, entry]))
  const sharedDetectedNozzle = detectedNozzleMap.get(0) ?? detectedNozzleMap.get(1) ?? null
  const sharedDetectedNozzleDiameter = sharedDetectedNozzle?.diameter ?? null
  const sharedSelectedNozzleDiameter = sharedDetectedNozzleDiameter
    ?? currentNozzleDiameters.find((entry) => entry.extruderId === 0)?.diameter
    ?? currentNozzleDiameters[0]?.diameter
    ?? null
  const detectedDualNozzles = isDualNozzleModel ? formatDualNozzleHardware(printerNozzles(status)) : []
  const discoveredPrinterGroups = useMemo(() => {
    const bridgeNamesById = new Map(bridges.map((bridge) => [bridge.id, bridge.name] as const))
    const groups: Array<{ key: string; label: string; entries: DiscoveredPrinter[] }> = []
    const groupsByKey = new Map<string, { key: string; label: string; entries: DiscoveredPrinter[] }>()

    for (const entry of discovered) {
      const key = entry.bridgeId ?? '__unknown__'
      const existing = groupsByKey.get(key)
      if (existing) {
        existing.entries.push(entry)
        continue
      }

      const nextGroup = {
        key,
        label: entry.bridgeId ? (bridgeNamesById.get(entry.bridgeId) ?? tr('printer.form.unknown-bridge')) : tr('printer.form.unknown-bridge'),
        entries: [entry]
      }
      groupsByKey.set(key, nextGroup)
      groups.push(nextGroup)
    }

    return groups
  }, [bridges, discovered, tr])

  useEffect(() => {
    if (!bridgeId && bridges[0]?.id) {
      setBridgeId(bridges[0].id)
    }
  }, [bridgeId, bridges])

  const updateNozzleDiameter = (extruderId: number, diameter: string | null) => {
    setCurrentNozzleDiameters((current) => {
      const next = [...current]
      const index = next.findIndex((entry) => entry.extruderId === extruderId)
      const updated = { extruderId, diameter }
      if (index >= 0) next[index] = updated
      else next.push(updated)
      return next.sort((left, right) => left.extruderId - right.extruderId)
    })
  }

  const updateSharedNozzleDiameter = (diameter: string | null) => {
    setCurrentNozzleDiameters(editableExtruderIds.map((extruderId) => ({ extruderId, diameter })))
  }

  const clearConnectionValidation = () => {
    if (mode !== 'add') return
    setConnectionValidation(null)
    setConnectionValidationError(null)
  }

  const applyDiscovered = (entry: DiscoveredPrinter) => {
    clearConnectionValidation()
    setName(entry.name ?? `Bambu ${entry.serial.slice(-6)}`)
    setHost(entry.host)
    setSerial(entry.serial)
    setModel(entry.model)
    setBridgeId(entry.bridgeId ?? '')
  }

  const handleSubmit = async () => {
    const trimmedHost = host.trim()
    const trimmedSerial = serial.trim().toUpperCase()
    const trimmedAccessCode = accessCode.trim()
    const resolvedNozzleDiameters = mode === 'add' && autoDetectNozzleHardware
      ? []
      : resolvePrinterNozzleDiameters(status, currentNozzleDiameters)
    const normalizedNozzleDiameters = isDualNozzleModel
      ? (() => {
          const sharedDiameter = resolvedNozzleDiameters.find((entry) => entry.extruderId === 0)?.diameter
            ?? resolvedNozzleDiameters[0]?.diameter
            ?? null
          return sharedDiameter == null
            ? []
            : editableExtruderIds.map((extruderId) => ({ extruderId, diameter: sharedDiameter }))
        })()
      : resolvedNozzleDiameters
    if (!bridgeId) {
      toast.error(tr('printer.form.choose-bridge-before-saving'))
      return
    }

    if (mode === 'add') {
      setConnectionValidationError(null)
      try {
        const validation = await validateConnection.mutateAsync({
          host: trimmedHost,
          serial: trimmedSerial,
          accessCode: trimmedAccessCode,
          bridgeId
        })
        setConnectionValidation(validation)
        if (!validation.ok) {
          return
        }
      } catch {
        return
      }
    }

    // Only send manual-stats fields the user actually edited so an unloaded or
    // untouched adjustment is never rewritten.
    const manualStatsPatch: Pick<PrinterFormValues, 'manualPrints' | 'manualPrintHours'> = {}
    if (mode === 'edit') {
      if (manualPrintsInput != null) {
        const parsedManualPrints = manualPrintsInput.trim() === '' ? 0 : Number(manualPrintsInput)
        if (!Number.isInteger(parsedManualPrints) || parsedManualPrints < 0) {
          toast.error(tr('printer.form.manual-prints-whole-number'))
          return
        }
        manualStatsPatch.manualPrints = parsedManualPrints
      }
      if (manualPrintHoursInput != null) {
        const parsedManualHours = manualPrintHoursInput.trim() === '' ? 0 : Number(manualPrintHoursInput)
        if (!Number.isFinite(parsedManualHours) || parsedManualHours < 0) {
          toast.error(tr('printer.form.manual-hours-not-negative'))
          return
        }
        manualStatsPatch.manualPrintHours = parsedManualHours
      }
    }

    const input: PrinterFormValues = {
      name,
      host: trimmedHost,
      serial: trimmedSerial,
      accessCode: trimmedAccessCode,
      model,
      bridgeId,
      currentPlateType,
      currentNozzleDiameters: normalizedNozzleDiameters,
      ...manualStatsPatch
    }

    onSubmit(input)
  }

  const handleFormSubmit = (event: React.FormEvent<HTMLDivElement>) => {
    event.preventDefault()
    void handleSubmit()
  }

  return (
    <Modal open onClose={() => { if (!submitPending) onCancel() }}>
      <ScrollableModalDialog
        component="form"
        onSubmit={handleFormSubmit}
        sx={{ width: { xs: '96vw', sm: 640 }, maxWidth: '100%' }}
      >
        <ModalClose disabled={submitPending} />
        <Typography level="h4">{title}</Typography>
        <ScrollableDialogBody sx={{ mt: 1 }}>
          <Stack spacing={2}>
            {/* What the add will cost or whether it will be refused, said before the
                form is filled in. Two sources that never both apply: the licence on a
                self-hosted install (core), and the workspace plan on the cloud (a
                private module filling the slot, which renders nothing when absent). */}
            {mode === 'add' && <LicensedPrinterBillingNotice />}
            {mode === 'add' && <StaticPluginSlot name="printers.addDialog.notice" />}
            {mode === 'add' && discovered.length > 0 && (
              <DialogSection
                title={tr('printer.form.discovery-title')}
                description={tr('printer.form.discovery-description')}
              >
                <Stack spacing={1}>
                  {discoveredPrinterGroups.map((group) => (
                    <Stack key={group.key} spacing={0.5}>
                      <Typography
                        level="body-xs"
                        textColor="text.tertiary"
                        sx={{ px: 0.25, textTransform: 'uppercase', letterSpacing: '0.08em' }}
                      >
                        {group.label}
                      </Typography>
                      <Stack spacing={0.5}>
                        {group.entries.map((entry) => (
                          <Button
                            key={entry.serial}
                            variant="outlined"
                            color="neutral"
                            size="sm"
                            onClick={() => applyDiscovered(entry)}
                            sx={{ justifyContent: 'flex-start', textAlign: 'left' }}
                          >
                            <Stack direction="row" spacing={1} alignItems="center" sx={{ width: '100%', minWidth: 0 }}>
                              <Typography level="body-sm" sx={{ fontWeight: 'md', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {entry.name ?? `Bambu ${entry.serial.slice(-6)}`}
                              </Typography>
                              <Chip size="sm" variant="soft">{entry.model}</Chip>
                              <Typography level="body-xs" sx={{ opacity: 0.7 }}>{entry.host}</Typography>
                            </Stack>
                          </Button>
                        ))}
                      </Stack>
                    </Stack>
                  ))}
                </Stack>
              </DialogSection>
            )}
            {demoMode ? (
              <Alert color="neutral" variant="outlined" startDecorator={<InfoOutlinedIcon />}>
                <Typography level="body-sm">
                  {publicDemoPrinterMutationNotice()}
                </Typography>
              </Alert>
            ) : null}
            {!demoMode && bridges.length === 0 ? (
              <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                <Typography level="body-sm">
                  {tr('printer.form.connect-bridge-first')}
                </Typography>
              </Alert>
            ) : null}

            <DialogSection title={tr('printer.form.printer-section')}>
              <FieldPairRow>
                <FormControl>
                  <FormLabel>{tr('printer.form.name')}</FormLabel>
                  <Input value={name} onChange={(event) => setName(event.target.value)} />
                </FormControl>
                <FormControl>
                  <FormLabel>{tr('printer.form.model')}</FormLabel>
                  <Select value={model} onChange={(_event, value) => value && setModel(value)}>
                    {PRINTER_MODEL_GROUPS.flatMap((group, groupIndex) => {
                      const nodes = [
                        <Option key={`group-${group.label}`} value={group.models[0]} disabled sx={{ fontWeight: 'lg', opacity: 1 }}>
                          {group.label}
                        </Option>,
                        ...group.models.map((entry) => (
                          <Option key={entry} value={entry}>{entry}</Option>
                        ))
                      ]
                      if (groupIndex < PRINTER_MODEL_GROUPS.length - 1 || OTHER_PRINTER_MODELS.length > 0) {
                        nodes.push(<ListDivider key={`divider-${group.label}`} inset="gutter" />)
                      }
                      return nodes
                    })}
                    {OTHER_PRINTER_MODELS.length > 0 && (
                      <>
                        <Option value={OTHER_PRINTER_MODELS[0]} disabled sx={{ fontWeight: 'lg', opacity: 1 }}>
                          {tr('printer.form.other-models')}
                        </Option>
                        {OTHER_PRINTER_MODELS.map((entry) => (
                          <Option key={entry} value={entry}>{entry}</Option>
                        ))}
                      </>
                    )}
                  </Select>
                </FormControl>
              </FieldPairRow>
            </DialogSection>

            <DialogSection
              title={tr('printer.form.connection-section')}
              description={tr('printer.form.connection-description')}
            >
              <Stack spacing={1.25}>
                <FieldPairRow>
                  <FormControl>
                    <FormLabel>{tr('printer.form.host')}</FormLabel>
                    <Input value={host} onChange={(event) => {
                      clearConnectionValidation()
                      setHost(event.target.value)
                    }} />
                  </FormControl>
                  <FormControl>
                    <FormLabel>{tr('printer.form.serial')}</FormLabel>
                    <Input value={serial} onChange={(event) => {
                      clearConnectionValidation()
                      setSerial(event.target.value)
                    }} />
                  </FormControl>
                </FieldPairRow>
                <FieldPairRow>
                  <FormControl>
                    <FormLabel>{tr('printer.form.access-code')}</FormLabel>
                    <Input
                      value={accessCode}
                      placeholder={mode === 'edit' ? tr('printer.form.access-code-keep-placeholder') : undefined}
                      onChange={(event) => {
                        clearConnectionValidation()
                        setAccessCode(event.target.value)
                      }}
                    />
                    <FormHelperText>
                      {mode === 'edit'
                        ? tr('printer.form.access-code-hidden-help')
                        : tr('printer.form.access-code-help')}
                    </FormHelperText>
                  </FormControl>
                  {!hideBridgePicker && (
                    <FormControl required>
                      <FormLabel>{tr('printer.form.connection-location')}</FormLabel>
                      <Select
                        value={bridgeId || null}
                        onChange={(_event, value) => {
                          clearConnectionValidation()
                          setBridgeId(value ?? '')
                        }}
                        placeholder={bridges.length > 0 ? tr('printer.form.select-bridge') : tr('printer.form.no-connected-bridges')}
                      >
                        {bridges.map((bridge) => (
                          <Option key={bridge.id} value={bridge.id}>{bridge.name}</Option>
                        ))}
                      </Select>
                      <FormHelperText>
                        {tr('printer.form.bridge-help')}
                      </FormHelperText>
                    </FormControl>
                  )}
                </FieldPairRow>
                {mayRequireExternalStorageForActiveSkipObjects(model) ? (
                  <Alert color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon />}>
                    <Typography level="body-sm">
                      {tr('printer.form.skip-objects-storage-note')}
                    </Typography>
                  </Alert>
                ) : null}
                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                  <Button
                    type="button"
                    variant="outlined"
                    color="neutral"
                    loading={validateConnection.isPending}
                    disabled={demoMode || !canTestConnection}
                    onClick={runConnectionTest}
                  >
                    {tr('printer.form.test-connection')}
                  </Button>
                  <ConnectivityGuideButton variant="plain" />
                </Stack>
                {connectionValidationFeedback && (
                  <Alert color={connectionValidationFeedback.color} variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                    <Stack spacing={0.25}>
                      <Typography level="body-sm" fontWeight="lg">
                        {connectionValidationFeedback.color === 'danger' ? tr('printer.form.connection-check-failed') : tr('printer.form.connection-needs-attention')}
                      </Typography>
                      {connectionValidationFeedback.messages.map((message) => (
                        <Typography key={message} level="body-sm">{message}</Typography>
                      ))}
                    </Stack>
                  </Alert>
                )}
                {connectionValidation?.ok && (
                  <Alert color="success" variant="soft" startDecorator={<CheckCircleRoundedIcon />}>
                    <Typography level="body-sm">
                      {connectionValidation.developerModeEnabled
                        ? tr('printer.form.connection-ok-developer-mode')
                        : tr('printer.form.connection-ok')}
                    </Typography>
                  </Alert>
                )}
                {connectionValidationError && <Typography color="danger" level="body-sm">{connectionValidationError}</Typography>}
              </Stack>
            </DialogSection>

            <DialogSection
              title={tr('printer.form.hardware-section')}
              description={tr('printer.form.hardware-description')}
            >
              <Stack spacing={1.25} sx={{ minWidth: 0 }}>
                {mode === 'add' && (
                  <Stack spacing={0.75}>
                    <Stack direction="row" spacing={1} alignItems="flex-start">
                      <Checkbox
                        checked={autoDetectNozzleHardware}
                        onChange={(event) => setAutoDetectNozzleHardware(event.target.checked)}
                        sx={{ mt: 0.125 }}
                      />
                      <Box sx={{ minWidth: 0 }}>
                        <Typography level="body-sm">{tr('printer.form.use-detected-nozzles')}</Typography>
                        <Typography level="body-xs" textColor="text.tertiary">
                          {tr('printer.form.use-detected-nozzles-help')}
                        </Typography>
                      </Box>
                    </Stack>
                  </Stack>
                )}
                {detectedNozzleDiameters.length > 0 && (
                  <Typography level="body-xs" textColor="primary.softColor">
                    {tr('printer.form.nozzles-reported-live')}
                  </Typography>
                )}
                <FieldPairRow>
                  <FormControl>
                    <FormLabel>{tr('printer.form.plate-type')}</FormLabel>
                    <Select
                      value={currentPlateType}
                      placeholder={tr('printer.form.leave-unset')}
                      onChange={(_event, value) => setCurrentPlateType(value && value !== '__unset__' ? value : null)}
                    >
                      <Option value="__unset__">{tr('printer.form.clear-selection')}</Option>
                      {installedPlateTypeChoices(model, currentPlateType).map((entry) => (
                        <Option key={entry} value={entry}>{plateTypeDisplayLabel(entry)}</Option>
                      ))}
                    </Select>
                    {plateTypeRejectedWarning(currentPlateType, model) && (
                      <Typography level="body-xs" color="warning" sx={{ mt: 0.5 }}>
                        {plateTypeRejectedWarning(currentPlateType, model)}
                      </Typography>
                    )}
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                      {tr('printer.form.plate-type-help')}
                    </Typography>
                  </FormControl>
                  {isDualNozzleModel ? (
                    <FormControl>
                      <FormLabel>{tr('printer.form.nozzle-size')}</FormLabel>
                      <Select
                        value={sharedSelectedNozzleDiameter ?? '__unset__'}
                        disabled={autoDetectNozzleHardware || sharedDetectedNozzleDiameter != null}
                        onChange={(_event, value) => updateSharedNozzleDiameter(value && value !== '__unset__' ? value : null)}
                      >
                        <Option value="__unset__">{tr('printer.form.not-set')}</Option>
                        {NOZZLE_DIAMETER_OPTIONS.map((entry) => (
                          <Option key={`shared-${entry}`} value={entry}>{formatNozzleDiameterLabel(entry) ?? entry}</Option>
                        ))}
                      </Select>
                      <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                        {tr('printer.form.nozzle-size-dual-help')}
                      </Typography>
                      {detectedDualNozzles.map((summary) => (
                        <Typography key={summary} level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                          {tr('printer.form.detected-live', { summary })}
                        </Typography>
                      ))}
                    </FormControl>
                  ) : editableExtruderIds.map((extruderId) => {
                    const detectedNozzle = detectedNozzleMap.get(extruderId)
                    const selectedDiameter = detectedNozzleDiameterMap.get(extruderId)
                      ?? currentNozzleDiameters.find((entry) => entry.extruderId === extruderId)?.diameter
                      ?? null
                    const hardwareSummary = detectedNozzle ? formatNozzleHardwareSummary(detectedNozzle) : null
                    return (
                      <FormControl key={extruderId}>
                        <FormLabel>{tr('printer.form.nozzle-size')}</FormLabel>
                        <Select
                          value={selectedDiameter ?? '__unset__'}
                          disabled={autoDetectNozzleHardware || detectedNozzleDiameterMap.has(extruderId)}
                          onChange={(_event, value) => updateNozzleDiameter(extruderId, value && value !== '__unset__' ? value : null)}
                        >
                          <Option value="__unset__">{tr('printer.form.not-set')}</Option>
                          {NOZZLE_DIAMETER_OPTIONS.map((entry) => (
                            <Option key={`${extruderId}-${entry}`} value={entry}>{formatNozzleDiameterLabel(entry) ?? entry}</Option>
                          ))}
                        </Select>
                        {hardwareSummary && (
                          <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                            {tr('printer.form.detected-live', { summary: hardwareSummary })}
                          </Typography>
                        )}
                      </FormControl>
                    )
                  })}
                </FieldPairRow>
              </Stack>
            </DialogSection>

            {mode === 'edit' && (
              <DialogSection
                title={tr('printer.form.lifetime-stats-section')}
                description={tr('printer.form.lifetime-stats-description')}
              >
                <Stack spacing={1.25}>
                  <FieldPairRow>
                    <FormControl>
                      <FormLabel>{tr('printer.form.manual-prints')}</FormLabel>
                      <Input
                        type="number"
                        value={manualPrintsValue}
                        placeholder="0"
                        disabled={storedManualStats == null}
                        slotProps={{ input: { min: 0, step: 1 } }}
                        onChange={(event) => setManualPrintsInput(event.target.value)}
                      />
                    </FormControl>
                    <FormControl>
                      <FormLabel>{tr('printer.form.manual-print-hours')}</FormLabel>
                      <Input
                        type="number"
                        value={manualPrintHoursValue}
                        placeholder="0"
                        disabled={storedManualStats == null}
                        slotProps={{ input: { min: 0, step: 0.1 } }}
                        onChange={(event) => setManualPrintHoursInput(event.target.value)}
                      />
                    </FormControl>
                  </FieldPairRow>
                  {manualStatsQuery.error ? (
                    <Typography color="danger" level="body-sm">
                      {tr('printer.form.manual-stats-load-failed', { error: extractErrorMessage(manualStatsQuery.error) })}
                    </Typography>
                  ) : null}
                </Stack>
              </DialogSection>
            )}
          </Stack>
        </ScrollableDialogBody>
        {error && <Typography color="danger" level="body-sm">{error}</Typography>}
        <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center" sx={{ flexWrap: 'wrap', rowGap: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            {mode === 'edit' && onDelete && (
              <Button type="button" variant="soft" color="danger" loading={deleting} disabled={submitPending} startDecorator={<DeleteRoundedIcon />} onClick={onDelete}>
                {tr('common.remove')}
              </Button>
            )}
          </Box>
          <Stack direction="row" spacing={1} justifyContent="flex-end" alignItems="center" sx={{ ml: 'auto' }}>
            <Button type="button" variant="plain" onClick={onCancel} disabled={submitPending}>{tr('common.cancel')}</Button>
            <Button
              type="submit"
              loading={submitPending}
              disabled={demoMode || bridges.length === 0 || deleting}
              startDecorator={mode === 'add' ? <AddIcon /> : <SaveRoundedIcon />}
            >
              {submitLabel}
            </Button>
          </Stack>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}

/**
 * External spool edit modal extracted from `pages/PrintersView.tsx`. Edits the
 * manual external spool (Bambu preset/color/type), supports reset, and exposes
 * load/unload filament actions, persisting through the printer command
 * endpoint.
 */
import { HelperText } from '../HelperText'
import { useSlotFilamentIdentityLookup } from '../../lib/slotFilamentIdentity'
import { useCallback, useMemo, useState } from 'react'
import {
  AutocompleteOption,
  Button,
  ButtonGroup,
  FormControl,
  FormLabel,
  Input,
  ListItemContent,
  ModalClose,
  Stack,
  Typography
} from '@mui/joy'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import SaveRoundedIcon from '@mui/icons-material/SaveRounded'
import { useMutation } from '@tanstack/react-query'
import {
  getExternalSpoolLoadAvailability,
  getExternalSpoolUnloadAvailability,
  type ExternalSpool,
  printerExternalSpoolLabelText,
  supportsFilamentWeightEdit,
  slotMaterialAllowsPreset,
  slotMaterialCompatibilityError,
  type SlotMaterialIdentity,
  type PrinterStatus
} from '@printstream/shared'
import { ScrollableModalDialog, ScrollableDialogBody } from '../ScrollableDialog'
import { PrinterMaterialSettings } from '../PrinterMaterialSettings'
import { SlotMaterialFields } from '../SlotMaterialFields'
import { externalSpoolChangeCommand } from '../../lib/amsSlotCommands'
import { slotMaterialDraft, automaticSlotMaterial, inventorySlotMaterial, slotMaterialFormChanged } from '../../lib/slotMaterialDraft'
import { useDiscardChangesPrompt } from '../../hooks/useDiscardChangesPrompt'
import { apiFetch } from '../../lib/apiClient'
import { toast } from '../../lib/toast'
import { DialogSection } from '../DialogSection'
import { DeferredKeyboardAutocomplete } from '../DeferredKeyboardAutocomplete'
import { PluginSlot } from '../../plugin/PluginSlot'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { ColorSwatchPicker } from '../ColorSwatchPicker'
import { FilamentChangeProgressPanel } from './FilamentChangeProgressPanel'
import { useFilamentChangeControls } from './useFilamentChangeControls'
import { SpoolWeightSection } from './SpoolWeightSection'
import { bambuMaterialFromPresetName, bambuMaterialFromType } from '../../data/bambuColors'
import { BAMBU_FILAMENT_PRESETS, BAMBU_FILAMENT_PRESET_GROUPS, filamentTypeDefaults } from '../../data/filamentSetupCatalog'
import { COMMON_FILAMENT_COLOR_SWATCHES, filamentColorSwatchesForDisplay, resolveFilamentColorSwatches, trayColorToSend } from '../../lib/filamentColor'
import { externalSpoolLabel, normalizeHex } from '../../lib/printersViewHelpers'
import { usePendingFilamentActionLabel, withDisabledActionReason } from './printerActionHelpers'
import { trText, useTr } from '../../localization/i18n'

export function ExternalSpoolEditModal({
  printerId,
  printerModel,
  status,
  spool,
  spoolCount,
  defaultNozzleTemp,
  onClose
}: {
  printerId: string
  /** Stored model string; decides whether the printer keeps a spool weight to edit. */
  printerModel?: string
  status: PrinterStatus | undefined
  spool: ExternalSpool
  spoolCount: number
  defaultNozzleTemp: number
  onClose: () => void
}) {
  const { tr } = useTr()
  // A rack names its holders by hotend however many it reports; the count decides everywhere else.
  const label = status ? trText(printerExternalSpoolLabelText(status, spool.amsId)) : externalSpoolLabel(spool.amsId, spoolCount)
  const lookupIdentity = useSlotFilamentIdentityLookup()
  const trackedIdentity = lookupIdentity(printerId, spool.amsId, null)
  const initialBambuPreset = BAMBU_FILAMENT_PRESETS.find((entry) => entry.id === spool.trayInfoIdx)
  const [type, setType] = useState<string>(spool.filamentType ?? initialBambuPreset?.type ?? 'PLA')
  const [materialDraft, setMaterialIdentity] = useState<SlotMaterialIdentity | null>(null)
  const materialIdentity = materialDraft ?? slotMaterialDraft({ ...spool, spool: trackedIdentity })
  const [manualIdentity, setManualIdentity] = useState<boolean | null>(null)
  const [color, setColorValue] = useState<string>(spool.color ?? '#000000')
  /** Colour and its optional display name are independent; picker edits preserve the entered name. */
  const setColor = (next: string) => {
    setColorValue(next)
    setMaterialIdentity(materialIdentity)
    setManualIdentity(true)
  }
  const [trayInfoIdx, setTrayInfoIdx] = useState<string>(spool.trayInfoIdx ?? '')
  const compatibilityProblem = slotMaterialCompatibilityError(materialIdentity.filamentType, type, trayInfoIdx)
  const compatibilityError = compatibilityProblem ? trText(compatibilityProblem) : null
  const [original] = useState({ type, trayInfoIdx, color })
  const [weightUnsent, setWeightUnsent] = useState(false)
  const confirmDiscard = useDiscardChangesPrompt()
  const [error, setError] = useState<string | null>(null)
  const [pendingFilamentActionLabel, setPendingFilamentActionLabel] = usePendingFilamentActionLabel(status)
  const filamentChangeControls = useFilamentChangeControls(printerId)

  const tempsForCurrentType = () => {
    const fromBambu = BAMBU_FILAMENT_PRESETS.find((entry) => entry.id === trayInfoIdx)
    const preset = (fromBambu?.tempMin != null && fromBambu?.tempMax != null)
      ? { tempMin: fromBambu.tempMin, tempMax: fromBambu.tempMax }
      : filamentTypeDefaults(type)
    if (!preset) throw new Error(tr('filament.preset.choose-compatible-before-saving'))
    return { tempMin: preset.tempMin, tempMax: preset.tempMax }
  }

  const send = useMutation({
    mutationFn: () => {
      if (compatibilityError) throw new Error(compatibilityError)
      const trayColor = trayColorToSend(color, spool)
      const { tempMin, tempMax } = tempsForCurrentType()
      return apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: {
          type: 'setExternalSpool',
          amsId: spool.amsId,
          trayInfoIdx,
          trayColor,
          trayType: type,
          materialIdentity: (manualIdentity ?? Boolean(spool.materialIdentity || !trackedIdentity?.spoolId)) ? materialIdentity : null,
          nozzleTempMin: tempMin,
          nozzleTempMax: tempMax
        }
      })
    },
    onSuccess: () => onClose(),
    onError: (err: Error) => setError(err.message)
  })

  const resetSpool = useMutation({
    mutationFn: () =>
      apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: { type: 'resetExternalSpool', amsId: spool.amsId }
      }),
    onSuccess: () => {
      toast.success(tr('filament.external-spool.reset-done'))
      onClose()
    },
    onError: (err: Error) => setError(err.message)
  })

  const loadSpool = useMutation({
    mutationFn: () =>
      apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: externalSpoolChangeCommand('load', spool, status)
      }),
    onSuccess: () => {
      setError(null)
      setPendingFilamentActionLabel(tr('filament.action.loading'))
      toast.success(tr('filament.external-spool.load-requested'))
    },
    onError: (err: Error) => setError(err.message)
  })

  const unloadSpool = useMutation({
    mutationFn: () =>
      apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: externalSpoolChangeCommand('unload', spool, status)
      }),
    onSuccess: () => {
      setError(null)
      setPendingFilamentActionLabel(tr('filament.action.unloading'))
      toast.success(tr('filament.external-spool.unload-requested'))
    },
    onError: (err: Error) => setError(err.message)
  })

  // A picked library spool counts even when it looks the same: saving is what files it with the slot.
  const materialChanged = manualIdentity === false || slotMaterialFormChanged(
    { ...original, identity: slotMaterialDraft({ ...spool, spool: trackedIdentity }) },
    { type, trayInfoIdx, color, identity: materialIdentity }
  )

  /** True when nothing would be lost, or the user agrees to lose it. */
  const mayDiscard = async () => {
    if (materialChanged) return confirmDiscard()
    return !weightUnsent || confirmDiscard(tr('ams.slot.weight.unsent'))
  }

  /** Every way out of the dialog. It stays open while a save is on its way to the printer. */
  const requestClose = async () => {
    if (!send.isPending && await mayDiscard()) onClose()
  }

  /** Saving closes the dialog, and does not include the weight, which has its own button. */
  const requestSave = async () => {
    if (!weightUnsent || await confirmDiscard(tr('ams.slot.weight.unsent'))) send.mutate()
  }

  const requestReset = async () => {
    if (await mayDiscard()) resetSpool.mutate()
  }

  const applyBambuPreset = (next: string) => {
    setTrayInfoIdx(next)
    const preset = BAMBU_FILAMENT_PRESETS.find((entry) => entry.id === next)
    if (!preset) return
    setType(preset.type)
  }

  // Lets the filament-manager plugin's "Pick from library" populate the form.
  const applyFilamentFromLibrary = useCallback((values: { brand?: string | null; colorName?: string | null; materialSubtype?: string | null; filamentType?: string | null; colorHex?: string | null; trayInfoIdx?: string | null }) => {
    setManualIdentity(false)
    setMaterialIdentity({ brand: values.brand ?? null, filamentType: values.filamentType ?? 'PLA', materialSubtype: values.materialSubtype ?? null, colorName: values.colorName ?? null })
    const hardware = values.trayInfoIdx ? inventorySlotMaterial(values.filamentType ?? '', values.trayInfoIdx) : automaticSlotMaterial({ brand: values.brand ?? null, filamentType: values.filamentType ?? '', materialSubtype: values.materialSubtype ?? null })
    setTrayInfoIdx(hardware?.presetId ?? '')
    setType(hardware?.type ?? '')
    if (values.colorHex) setColorValue(values.colorHex)
  }, [])

  const currentCustomPresetId = trayInfoIdx && !BAMBU_FILAMENT_PRESETS.some((preset) => preset.id === trayInfoIdx)
    ? trayInfoIdx
    : null

  type PresetOption = { id: string; label: string; brand: string }
  const presetOptions = useMemo<PresetOption[]>(() => [
    { id: '', label: tr('filament.preset.custom-none'), brand: tr('filament.preset.custom-group') },
    ...(currentCustomPresetId
      ? [{ id: currentCustomPresetId, label: tr('filament.preset.current-custom'), brand: tr('filament.preset.custom-group') } as PresetOption]
      : []),
    ...BAMBU_FILAMENT_PRESET_GROUPS.flatMap((group) =>
      group.presets.filter((preset) => slotMaterialAllowsPreset(materialIdentity.filamentType, preset.type)).map((preset) => ({ id: preset.id, label: preset.name, brand: group.brand }))
    )
  ], [currentCustomPresetId, materialIdentity.filamentType, tr])
  const selectedPresetOption = useMemo(
    () => presetOptions.find((option) => option.id === trayInfoIdx) ?? presetOptions[0],
    [presetOptions, trayInfoIdx]
  )

  const selectedBambuPreset = BAMBU_FILAMENT_PRESETS.find((preset) => preset.id === trayInfoIdx)
  const selectedPresetBrand = selectedBambuPreset?.brand ?? null
  const loadSpoolAvailability = getExternalSpoolLoadAvailability(status, spool.amsId)
  const unloadSpoolAvailability = getExternalSpoolUnloadAvailability(status, spool.amsId)
  const swatchMaterial = selectedBambuPreset
    ? bambuMaterialFromPresetName(selectedBambuPreset.name)
    : bambuMaterialFromType(type)
  const { swatches: suggestedColorSwatches, usesCommonFallback } = resolveFilamentColorSwatches(swatchMaterial, { presetBrand: selectedPresetBrand })
  const colorSwatches = selectedBambuPreset
    ? suggestedColorSwatches
    : COMMON_FILAMENT_COLOR_SWATCHES
  const colorSwatchTitle = selectedBambuPreset && selectedPresetBrand === 'Bambu' && !usesCommonFallback
    ? tr('filament.swatches.bambu-material', { material: swatchMaterial ?? selectedBambuPreset.type })
    : tr('filament.swatches.common')
  const normalizedColor = normalizeHex(color).toUpperCase()

  return (
    <Modal open onClose={() => void requestClose()}>
      <ScrollableModalDialog sx={{ maxWidth: 420, width: '100%', gap: 0 }}>
        <ModalClose disabled={send.isPending} />
        <Typography level="h4">{label}</Typography>
        <ScrollableDialogBody>
        <HelperText>
          {tr('filament.external-spool.explainer')}
        </HelperText>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <DialogSection title={tr('filament.section.filament')}>
            <Stack spacing={1.25}>
              <PluginSlot
                name="externalSpool.editor"
                context={{
                  kind: 'external',
                  printerId,
                  amsId: spool.amsId,
                  currentValues: { ...materialIdentity, colorHex: color, trayInfoIdx },
                  onApplyFilament: applyFilamentFromLibrary
                }}
              />
              <SlotMaterialFields value={materialIdentity} onChange={(next) => {
                setMaterialIdentity(next)
                setManualIdentity(true)
                if (next.filamentType !== materialIdentity.filamentType || next.brand !== materialIdentity.brand || next.materialSubtype !== materialIdentity.materialSubtype) {
                  const hardware = automaticSlotMaterial(next)
                  setType(hardware?.type ?? '')
                  setTrayInfoIdx(hardware?.presetId ?? '')
                }
              }} />
              <Stack spacing={0.5}>
                <FormLabel>{tr('filament.colour')}</FormLabel>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Input
                    type="color"
                    value={normalizeHex(color)}
                    onChange={(event) => setColor(event.target.value)}
                    slotProps={{ input: { 'aria-label': tr('filament.colour') } }}
                    sx={{ width: 56, p: 0.5 }}
                  />
                  <Input
                    value={color}
                    onChange={(event) => setColor(event.target.value)}
                    placeholder="#RRGGBB"
                      slotProps={{ input: { 'aria-label': tr('filament.colour-hex') } }}
                    sx={{ flex: 1 }}
                  />
                </Stack>
              </Stack>
              {colorSwatches.length > 0 && (
                <ColorSwatchPicker
                  title={colorSwatchTitle}
                  swatches={filamentColorSwatchesForDisplay(colorSwatches)}
                  selectedHex={normalizedColor}
                  onPick={(hex) => setColor(hex)}
                />
              )}
              <PrinterMaterialSettings error={compatibilityError}>
                <FormControl>
                  <FormLabel>{tr('printer.material.preset')}</FormLabel>

                  <DeferredKeyboardAutocomplete
                    options={presetOptions}
                    value={selectedPresetOption}
                    onChange={(_event, value) => {
                      if (value) applyBambuPreset(value.id)
                    }}
                    getOptionLabel={(option) => option.label}
                    isOptionEqualToValue={(option, value) => option.id === value.id}
                    groupBy={(option) => option.brand}
                    disableClearable
                    selectOnFocus
                    handleHomeEndKeys
                    openOnFocus
                    slotProps={{ listbox: { sx: { maxHeight: 360 } } }}
                    renderOption={(props, option) => (
                      <AutocompleteOption {...props} key={option.id}>
                        <ListItemContent>{option.label}</ListItemContent>
                      </AutocompleteOption>
                    )}
                  />
                  {compatibilityError && <Typography level="body-xs" color="danger">{compatibilityError}</Typography>}
                </FormControl>
              </PrinterMaterialSettings>

            </Stack>
          </DialogSection>

          {printerModel && spool.filamentType && supportsFilamentWeightEdit(printerModel) && (
            <SpoolWeightSection
              printerId={printerId}
              printerModel={printerModel}
              status={status}
              amsId={spool.amsId}
              slotId={0}
              remainPercent={spool.remainPercent}
              totalWeightGrams={spool.totalWeightGrams}
              onUnsentChange={setWeightUnsent}
            />
          )}

          <DialogSection
            title={tr('filament.section.actions')}
            description={tr('filament.external-spool.heater-target', { temperature: defaultNozzleTemp })}
          >
            <Stack spacing={1.25}>
              <ButtonGroup
                size="sm"
                variant="soft"
                color="neutral"
                sx={{
                  width: '100%',
                  '& > *': {
                    flex: 1,
                    minWidth: 0
                  }
                }}
              >
                {withDisabledActionReason(
                  <Button
                    loading={loadSpool.isPending}
                    disabled={unloadSpool.isPending || !loadSpoolAvailability.allowed}
                    onClick={() => loadSpool.mutate()}
                  >
                    {tr('filament.action.load')}
                  </Button>,
                  unloadSpool.isPending || loadSpool.isPending ? null : loadSpoolAvailability.reason,
                  { fill: true }
                )}
                {withDisabledActionReason(
                  <Button
                    loading={unloadSpool.isPending}
                    disabled={loadSpool.isPending || !unloadSpoolAvailability.allowed}
                    onClick={() => unloadSpool.mutate()}
                  >
                    {tr('filament.action.unload')}
                  </Button>,
                  loadSpool.isPending || unloadSpool.isPending ? null : unloadSpoolAvailability.reason,
                  { fill: true }
                )}
              </ButtonGroup>
              <FilamentChangeProgressPanel status={status} printerModel={printerModel} pendingActionLabel={pendingFilamentActionLabel} {...filamentChangeControls} />
            </Stack>
          </DialogSection>

          {error && <Typography color="danger" level="body-sm">{error}</Typography>}
          <Stack direction="row" spacing={1} justifyContent="space-between" sx={{ pt: 1 }}>
            <Button
              variant="soft"
              color="danger"
              startDecorator={<RestartAltRoundedIcon />}
              loading={resetSpool.isPending}
              disabled={send.isPending}
              onClick={() => void requestReset()}
            >
              {tr('filament.action.reset-slot')}
            </Button>
            <Stack direction="row" spacing={1}>
              <Button variant="plain" disabled={send.isPending} onClick={() => void requestClose()}>{tr('common.cancel')}</Button>
              <Button disabled={Boolean(compatibilityError)} loading={send.isPending} startDecorator={<SaveRoundedIcon />} onClick={() => void requestSave()}>{tr('common.save')}</Button>
            </Stack>
          </Stack>
        </Stack>
        </ScrollableDialogBody>
      </ScrollableModalDialog>
    </Modal>
  )
}

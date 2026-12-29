/**
 * Create / edit form for a filament spool. Used from the Filament view's "Add
 * spool" button and each row's Edit action. Submits to the create or update
 * endpoint via the shared mutations; closes on success.
 *
 * Brand / Material / Product line / Vendor are chevron-style free-text autocompletes:
 * the workspace's own previously-used values are grouped under "Used before"
 * above curated suggestions, so past entries are one click away. The colour uses
 * the same preset swatch grid as the AMS slot editor and is combination-aware,
 * a known brand + material (e.g. Bambu PLA Basic) shows that family's palette,
 * otherwise the common colours.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  DialogActions,
  DialogTitle,
  FormControl,
  FormLabel,
  Input,
  ModalClose,
  Stack,
  Textarea,
  Typography
} from '@mui/joy'
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown'
import { useQuery } from '@tanstack/react-query'
import { extractErrorMessage, normalizeFilamentFamily, type FilamentSpool, type SlicingCapabilities, type SpoolCreateInput } from '@printstream/shared'
import { FieldHelperText } from '../../components/HelperText'
import { BackAwareModal as Modal } from '../../components/BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../../components/ScrollableDialog'
import { ColorSwatchPicker } from '../../components/ColorSwatchPicker'
import { DeferredKeyboardAutocomplete } from '../../components/DeferredKeyboardAutocomplete'
import { apiFetch } from '../../lib/apiClient'
import { COMMON_FILAMENT_COLOR_SWATCHES, commonFilamentColorName, filamentColorDisplayName, filamentColorSwatchesForDisplay, resolveFilamentColorSwatches } from '../../lib/filamentColor'
import { slicingPresetsQueryOptions } from '../../lib/slicingPresetsQuery'
import { formatSlicingPresetDisplayName } from '../../lib/slicingPresetSelection'
import { bambuColorName, bambuMaterialFromPresetName, bambuMaterialFromType } from '../../data/bambuColors'
import { useSpoolMutations, useSpoolsQuery } from './api'
import { FILAMENT_BRAND_SUGGESTIONS, FILAMENT_MATERIAL_SUGGESTIONS, FILAMENT_PRODUCT_LINE_SUGGESTIONS } from './constants'
import { tr, useTr } from '../../localization/i18n'
import { currencyFractionDigits, currencySymbol } from '../../lib/money'
import { useWorkspaceCurrency } from '../../lib/workspaceCurrency'

type FormState = {
  brand: string
  filamentType: string
  materialSubtype: string
  colorHex: string
  netWeightGrams: string
  remainingGrams: string
  vendor: string
  /** The price as typed, in major units of the workspace currency (25.99). */
  price: string
  notes: string
  slicingPresetName: string
  productCode: string
  colorName: string
  diameterMm: string
  spoolCoreGrams: string
  nozzleTempMin: string
  nozzleTempMax: string
}

type FieldOption = { label: string; group: string }

/**
 * A stored price (`costCents`, hundredths of a major unit in every currency) as the field's text,
 * with the currency's own decimals ("25.99", "2600" for JPY). Keeps two decimals when fewer would
 * drop part of the stored amount, so opening and saving a spool never changes its price.
 */
function priceInputText(costCents: number, currency: string): string {
  const digits = Math.min(currencyFractionDigits(currency), 2)
  const exact = costCents % 10 ** (2 - digits) === 0
  return (costCents / 100).toFixed(exact ? digits : 2)
}

/** The form's starting values; `currency` is the workspace currency the price is shown in. */
function initialState(spool: FilamentSpool | null, initialValues: Partial<SpoolCreateInput> | null | undefined, currency: string): FormState {
  const netWeightGrams = spool?.netWeightGrams ?? initialValues?.netWeightGrams ?? 1000
  return {
    brand: spool?.brand ?? initialValues?.brand ?? '',
    filamentType: spool?.filamentType ?? initialValues?.filamentType ?? '',
    materialSubtype: spool?.materialSubtype ?? initialValues?.materialSubtype ?? '',
    colorHex: spool?.colorHex ?? initialValues?.colorHex ?? '#888888',
    colorName: spool?.colorName ?? initialValues?.colorName ?? '',
    diameterMm: String(spool?.diameterMm ?? initialValues?.diameterMm ?? 1.75),
    spoolCoreGrams: String(spool?.spoolCoreGrams ?? initialValues?.spoolCoreGrams ?? ''),
    nozzleTempMin: String(spool?.nozzleTempMin ?? initialValues?.nozzleTempMin ?? ''),
    nozzleTempMax: String(spool?.nozzleTempMax ?? initialValues?.nozzleTempMax ?? ''),
    netWeightGrams: String(netWeightGrams),
    remainingGrams: spool ? String(Math.round(spool.remainingGrams)) : String(initialValues?.remainingGrams ?? netWeightGrams),
    vendor: spool?.vendor ?? initialValues?.vendor ?? '',
    price: spool?.costCents != null ? priceInputText(spool.costCents, currency) : '',
    notes: spool?.notes ?? initialValues?.notes ?? '',
    slicingPresetName: spool?.slicingPresetName ?? initialValues?.slicingPresetName ?? '',
    productCode: spool?.productCode ?? initialValues?.productCode ?? ''
  }
}

/** Distinct, trimmed, case-insensitively de-duped and sorted (keeps first casing). */
function distinct(values: Array<string | null | undefined>): string[] {
  const byKey = new Map<string, string>()
  for (const value of values) {
    const trimmed = (value ?? '').trim()
    if (trimmed && !byKey.has(trimmed.toLowerCase())) byKey.set(trimmed.toLowerCase(), trimmed)
  }
  return [...byKey.values()].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }))
}

/** Build grouped options: the user's past values first, then unused suggestions. */
function buildOptions(used: string[], suggestions: readonly string[]): FieldOption[] {
  const usedValues = distinct(used)
  const usedKeys = new Set(usedValues.map((value) => value.toLowerCase()))
  const suggestionValues = distinct([...suggestions]).filter((value) => !usedKeys.has(value.toLowerCase()))
  return [
    ...usedValues.map((label) => ({ label, group: tr('spools.form.group-used-before') })),
    ...suggestionValues.map((label) => ({ label, group: tr('spools.form.group-suggestions') }))
  ]
}

/**
 * A chevron-style free-text autocomplete: the dropdown opens from the chevron,
 * shows the grouped options, and any typed value is kept.
 */
function FieldAutocomplete({
  options,
  value,
  onChange,
  placeholder
}: {
  options: FieldOption[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <DeferredKeyboardAutocomplete
      freeSolo
      forcePopupIcon
      popupIcon={<ArrowDropDownIcon />}
      openOnFocus
      selectOnFocus
      handleHomeEndKeys
      options={options}
      groupBy={(option) => option.group}
      getOptionLabel={(option) => (typeof option === 'string' ? option : option.label)}
      inputValue={value}
      onInputChange={(_event, next) => onChange(next)}
      onChange={(_event, next) => { if (next != null) onChange(typeof next === 'string' ? next : next.label) }}
      placeholder={placeholder}
      slotProps={{ listbox: { sx: { maxHeight: 300 } } }}
    />
  )
}

export function SpoolFormDialog({
  open,
  spool,
  initialValues,
  onSaved,
  onClose
}: {
  open: boolean
  spool: FilamentSpool | null
  initialValues?: Partial<SpoolCreateInput> | null
  /** Optional continuation for picker flows that need the created/updated row. */
  onSaved?: (spool: FilamentSpool) => void | Promise<void>
  onClose: () => void
}) {
  const { tr } = useTr()
  const { create, update } = useSpoolMutations()
  const spoolsQuery = useSpoolsQuery()
  const currency = useWorkspaceCurrency()
  // Read through a ref when re-seeding, so settings arriving or changing while the dialog is open
  // never wipe what the person has typed.
  const currencyRef = useRef(currency)
  currencyRef.current = currency
  const [form, setForm] = useState<FormState>(() => initialState(spool, initialValues, currency))
  const [error, setError] = useState<string | null>(null)

  // Re-seed the form whenever the dialog opens for a different spool.
  useEffect(() => {
    if (open) {
      setForm(initialState(spool, initialValues, currencyRef.current))
      setError(null)
    }
  }, [open, spool, initialValues])

  const set = <K extends keyof FormState>(key: K) => (value: string) => setForm((prev) => ({ ...prev, [key]: value }))

  const spools = useMemo(() => spoolsQuery.data ?? [], [spoolsQuery.data])
  const brandOptions = useMemo(() => buildOptions(spools.map((s) => s.brand ?? ''), FILAMENT_BRAND_SUGGESTIONS), [spools])
  const materialOptions = useMemo(() => buildOptions(spools.map((s) => s.filamentType), FILAMENT_MATERIAL_SUGGESTIONS), [spools])
  const productLineOptions = useMemo(() => buildOptions(spools.map((s) => s.materialSubtype ?? ''), FILAMENT_PRODUCT_LINE_SUGGESTIONS), [spools])
  const vendorOptions = useMemo(() => buildOptions(spools.map((s) => s.vendor ?? ''), []), [spools])

  // Slicing-preset picker options: filament profiles from the slicer catalogue,
  // deduped by display name (machine variants collapse to one entry: the pin is
  // matched by display name at slice time, so it stays portable across printers)
  // and narrowed to the spool's material family once one is typed.
  const capabilitiesQuery = useQuery({
    queryKey: ['slicing-capabilities'],
    queryFn: ({ signal }) => apiFetch<SlicingCapabilities>('/api/slicing/capabilities', { signal }),
    enabled: open
  })
  const profilesTargetId = capabilitiesQuery.data?.configured && capabilitiesQuery.data.healthy
    ? capabilitiesQuery.data.defaultTargetId ?? capabilitiesQuery.data.targets[0]?.id ?? null
    : null
  const profilesQuery = useQuery({
    ...slicingPresetsQueryOptions(profilesTargetId ?? 'none'),
    enabled: open && profilesTargetId != null
  })
  const presetOptions = useMemo(() => {
    const family = normalizeFilamentFamily(form.filamentType)
    const names = new Map<string, string>()
    for (const profile of profilesQuery.data?.profiles ?? []) {
      if (profile.kind !== 'filament') continue
      if (family && normalizeFilamentFamily(profile.filamentType ?? null) !== family) continue
      const display = formatSlicingPresetDisplayName(profile)
      if (!names.has(display.toLowerCase())) names.set(display.toLowerCase(), display)
    }
    return [...names.values()]
      .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }))
      .map((label) => ({ label, group: family ? tr('spools.form.group-type-presets', { type: form.filamentType.trim().toUpperCase() }) : tr('spools.form.group-presets') }))
  }, [form.filamentType, profilesQuery.data?.profiles, tr])

  const validColorHex = /^#[0-9A-Fa-f]{6}$/.test(form.colorHex) ? form.colorHex : '#888888'
  const normalizedColorHex = validColorHex.toUpperCase()

  // Combination-aware swatches: a known Bambu brand + material shows that
  // family's palette (e.g. Bambu PLA Basic); otherwise the common colours.
  const isBambuBrand = /\bbambu\b/i.test(form.brand)
  const bambuMaterialKey = isBambuBrand
    ? (bambuMaterialFromPresetName(form.materialSubtype || form.filamentType)
        ?? bambuMaterialFromType(form.materialSubtype || form.filamentType))
    : null
  const { swatches: colorSwatches, usesCommonFallback } = bambuMaterialKey
    ? resolveFilamentColorSwatches(bambuMaterialKey, { presetBrand: 'Bambu' })
    : { swatches: COMMON_FILAMENT_COLOR_SWATCHES, usesCommonFallback: true }
  const colorSwatchTitle = usesCommonFallback || !bambuMaterialKey
    ? tr('spools.form.common-colours')
    : tr('spools.form.bambu-colours', { material: bambuMaterialKey })
  const knownColorName = (bambuMaterialKey ? bambuColorName(normalizedColorHex, bambuMaterialKey) : null)
    ?? commonFilamentColorName(normalizedColorHex)
  const displayedColorName = form.colorName || knownColorName
  const setColor = (value: string) => setForm((previous) => ({ ...previous, colorHex: value, colorName: '' }))

  const submit = async () => {
    setError(null)
    const filamentType = form.filamentType.trim()
    if (!filamentType) {
      setError(tr('spools.form.error-material-required'))
      return
    }
    const net = Number(form.netWeightGrams) || 1000
    const cost = form.price.trim() ? Math.round(Number(form.price) * 100) : null
    const payload: SpoolCreateInput = {
      filamentType,
      brand: form.brand.trim() || null,
      materialSubtype: form.materialSubtype.trim() || null,
      colorHex: /^#[0-9A-Fa-f]{6}$/.test(form.colorHex) ? form.colorHex : null,
      colorName: form.colorName.trim() || knownColorName || null,
      diameterMm: Number(form.diameterMm) || 1.75,
      spoolCoreGrams: form.spoolCoreGrams.trim() ? Math.max(0, Math.round(Number(form.spoolCoreGrams))) : null,
      nozzleTempMin: form.nozzleTempMin.trim() ? Math.round(Number(form.nozzleTempMin)) : null,
      nozzleTempMax: form.nozzleTempMax.trim() ? Math.round(Number(form.nozzleTempMax)) : null,
      netWeightGrams: net,
      remainingGrams: form.remainingGrams.trim() ? Math.max(0, Number(form.remainingGrams)) : net,
      vendor: form.vendor.trim() || null,
      // An empty field sends null, which clears the price. The server records the workspace
      // currency with it, so the form sends none.
      costCents: cost != null && !Number.isNaN(cost) ? cost : null,
      notes: form.notes.trim() || null,
      slicingPresetName: form.slicingPresetName.trim() || null,
      productCode: form.productCode.trim() || null
    }
    try {
      const saved = spool
        ? await update.mutateAsync({ id: spool.id, input: payload })
        : await create.mutateAsync(payload)
      await onSaved?.(saved)
      onClose()
    } catch (caught) {
      setError(extractErrorMessage(caught, tr('spools.form.error-save-failed')))
    }
  }

  const saving = create.isPending || update.isPending

  return (
    <Modal open={open} onClose={() => { if (!saving) onClose() }}>
      <ScrollableModalDialog variant="outlined" sx={{ width: { xs: '100%', sm: 520 }, maxWidth: '100%' }}>
        <ModalClose disabled={saving} />
        <DialogTitle>{spool ? tr('spools.form.title-edit') : tr('spools.form.title-add')}</DialogTitle>
        <ScrollableDialogBody>
          <Stack spacing={1.25}>
            {error && <Alert color="danger" variant="soft">{error}</Alert>}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.field.brand')}</FormLabel>
                <FieldAutocomplete options={brandOptions} value={form.brand} onChange={set('brand')} placeholder="Bambu, Polymaker…" />
              </FormControl>
              <FormControl sx={{ flex: 1, minWidth: 0 }} required>
                <FormLabel>{tr('spools.field.material-type')}</FormLabel>
                <FieldAutocomplete options={materialOptions} value={form.filamentType} onChange={set('filamentType')} placeholder="PLA" />
              </FormControl>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.product-line')}</FormLabel>
                <FieldAutocomplete options={productLineOptions} value={form.materialSubtype} onChange={set('materialSubtype')} placeholder="PolyLite PETG, PLA Metal" />
              </FormControl>
              <FormControl>
                <FormLabel>{tr('spools.field.colour')}</FormLabel>
                <Input
                  type="color"
                  value={validColorHex}
                  onChange={(e) => setColor(e.target.value)}
                  sx={{ width: 64, p: 0.5 }}
                />
              </FormControl>
            </Stack>
            <Stack spacing={0.5}>
              <ColorSwatchPicker
                title={colorSwatchTitle}
                swatches={filamentColorSwatchesForDisplay(colorSwatches)}
                selectedHex={normalizedColorHex}
                onPick={setColor}
              />
              {displayedColorName && (
                <Typography level="body-xs" textColor="text.tertiary">{tr('spools.form.known-colour', { name: filamentColorDisplayName(displayedColorName) })}</Typography>
              )}
            </Stack>
            <FormControl>
              <FormLabel>{tr('spools.form.slicing-preset')}</FormLabel>
              <FieldAutocomplete
                options={presetOptions}
                value={form.slicingPresetName}
                onChange={set('slicingPresetName')}
                placeholder={tr('spools.form.slicing-preset-placeholder')}
              />
              <FieldHelperText>
                {tr('spools.form.slicing-preset-help')}
              </FieldHelperText>
            </FormControl>
            {(spool?.productCode != null || initialValues?.productCode != null) && (
              <FormControl>
                <FormLabel>{tr('spools.form.product-code')}</FormLabel>
                <Input value={form.productCode} onChange={(event) => set('productCode')(event.target.value)} />
              </FormControl>
            )}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.net-weight')}</FormLabel>
                <Input type="number" value={form.netWeightGrams} onChange={(e) => set('netWeightGrams')(e.target.value)} />
              </FormControl>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.remaining')}</FormLabel>
                <Input type="number" value={form.remainingGrams} onChange={(e) => set('remainingGrams')(e.target.value)} />
              </FormControl>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.diameter')}</FormLabel>
                <Input type="number" value={form.diameterMm} onChange={(event) => set('diameterMm')(event.target.value)} />
              </FormControl>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.core-weight')}</FormLabel>
                <Input type="number" value={form.spoolCoreGrams} onChange={(event) => set('spoolCoreGrams')(event.target.value)} />
              </FormControl>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.nozzle-temp-min')}</FormLabel>
                <Input type="number" value={form.nozzleTempMin} onChange={(event) => set('nozzleTempMin')(event.target.value)} />
              </FormControl>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.nozzle-temp-max')}</FormLabel>
                <Input type="number" value={form.nozzleTempMax} onChange={(event) => set('nozzleTempMax')(event.target.value)} />
              </FormControl>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.vendor')}</FormLabel>
                <FieldAutocomplete options={vendorOptions} value={form.vendor} onChange={set('vendor')} placeholder={tr('spools.form.vendor-placeholder')} />
              </FormControl>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('spools.form.cost')}</FormLabel>
                <Input
                  type="number"
                  startDecorator={currencySymbol(currency)}
                  value={form.price}
                  onChange={(e) => set('price')(e.target.value)}
                  slotProps={{ input: { min: 0, step: 10 ** -Math.min(currencyFractionDigits(currency), 2) } }}
                />
              </FormControl>
            </Stack>
            <FormControl>
              <FormLabel>{tr('spools.form.notes')}</FormLabel>
              <Textarea minRows={2} value={form.notes} onChange={(e) => set('notes')(e.target.value)} />
            </FormControl>
          </Stack>
        </ScrollableDialogBody>
        <DialogActions>
          <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end', width: '100%' }}>
            <Button variant="plain" color="neutral" onClick={onClose} disabled={saving}>{tr('common.cancel')}</Button>
            <Button color="primary" loading={saving} onClick={() => void submit()}>{spool ? tr('common.save') : tr('spools.form.title-add')}</Button>
          </Box>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

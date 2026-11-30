/**
 * Filament tab: a directory-style spool inventory with catalog-backed barcode
 * scanning, search, filters, grouping, sort, and list/icon views. Remaining filament shows both
 * graphically (bar) and numerically. The directory controls + grouped/paginated
 * rendering are the shared spool primitives ({@link useSpoolDirectory},
 * {@link SpoolDirectoryToolbar}, {@link SpoolResults}), the same ones the
 * AMS-slot spool picker uses, so the two stay in sync.
 *
 * Desktop adds a multi-select mode ({@link useSpoolSelection}) with a bulk action
 * bar for unloading and recycling several spools at once.
 */
import { useTagAssignment } from '../../hooks/useTagAssignment'
import LabelIcon from '@mui/icons-material/LabelOutlined'
import { useCallback, useMemo, useState } from 'react'
import { Alert, Box, Button, Chip, Stack } from '@mui/joy'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import QrCodeScannerRoundedIcon from '@mui/icons-material/QrCodeScannerRounded'
import EjectRoundedIcon from '@mui/icons-material/EjectRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import type { FilamentBarcodeProduct, FilamentSpool, SpoolCreateInput } from '@printstream/shared'
import { extractErrorMessage } from '@printstream/shared'
import { EmptyState } from '../../components/EmptyState'
import { BulkSelectionActions } from '../../components/BulkSelectionActions'
import { usePromptDialog } from '../../components/PromptDialogProvider'
import { FilamentSpoolIcon } from '../../components/FilamentSpoolIcon'
import { useSpoolsQuery, useSpoolMutations } from './api'
import { SpoolList } from './SpoolList'
import { SpoolGrid } from './SpoolGrid'
import { SpoolFormDialog } from './SpoolFormDialog'
import { SpoolBarcodeDialog } from './SpoolBarcodeDialog'
import { SpoolAdjustDialog } from './SpoolAdjustDialog'
import { SpoolDirectoryToolbar } from './SpoolDirectoryToolbar'
import { SpoolResults } from './SpoolResults'
import { useSpoolDirectory } from './useSpoolDirectory'
import { useSpoolSelection } from './useSpoolSelection'
import { useTr } from '../../localization/i18n'
import { formatMoney } from '../../lib/money'
import { useWorkspaceCurrency } from '../../lib/workspaceCurrency'
import { FittedPageHeader } from '../../components/FittedPageHeader'

export function FilamentView() {
  const { tr } = useTr()
  const currency = useWorkspaceCurrency()
  const { openTags, tagDialog } = useTagAssignment('spool')
  const spoolsQuery = useSpoolsQuery()
  const { recycle, unassign } = useSpoolMutations()
  const { confirm } = usePromptDialog()

  const [editing, setEditing] = useState<FilamentSpool | null>(null)
  const [creating, setCreating] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scannedValues, setScannedValues] = useState<Partial<SpoolCreateInput> | null>(null)
  const [adjusting, setAdjusting] = useState<FilamentSpool | null>(null)

  const spools = useMemo(() => spoolsQuery.data ?? [], [spoolsQuery.data])
  const directory = useSpoolDirectory(spools)
  const selection = useSpoolSelection(directory.visible)
  const summary = useMemo(() => {
    const active = spools.filter((spool) => spool.archivedAt == null)
    const remainingKg = active.reduce((sum, spool) => sum + spool.remainingGrams, 0) / 1000
    const valueCents = active.reduce((sum, spool) => (
      spool.costCents != null && spool.netWeightGrams > 0
        ? sum + spool.costCents * (spool.remainingGrams / spool.netWeightGrams)
        : sum
    ), 0)
    return { count: active.length, remainingKg, valueCents }
  }, [spools])

  const { selectedSpools, setSelectionMode, setAllSelected } = selection
  const loadedSelected = useMemo(() => selectedSpools.filter((spool) => spool.loadedPrinterId), [selectedSpools])
  const allVisibleSelected = directory.visible.length > 0 && selectedSpools.length === directory.visible.length
  const someVisibleSelected = selectedSpools.length > 0 && !allVisibleSelected

  const handleRecycle = async (spool: FilamentSpool) => {
    const ok = await confirm({
      title: tr('spools.recycle.title'),
      description: tr('spools.recycle.description'),
      confirmLabel: tr('spools.recycle.confirm'),
      color: 'danger'
    })
    if (ok) recycle.mutate(spool.id)
  }

  const handleBulkRecycle = async () => {
    const targets = selectedSpools
    if (targets.length === 0) return
    const ok = await confirm({
      title: tr('spools.recycle.bulk-title', { count: targets.length }),
      description: tr('spools.recycle.bulk-description'),
      confirmLabel: tr('spools.recycle.confirm'),
      color: 'danger'
    })
    if (!ok) return
    await Promise.allSettled(targets.map((spool) => recycle.mutateAsync(spool.id)))
    setSelectionMode(false)
  }

  const handleBulkUnload = async () => {
    if (loadedSelected.length === 0) return
    await Promise.allSettled(loadedSelected.map((spool) => unassign.mutateAsync(spool.id)))
  }

  const renderRows = (items: FilamentSpool[]) => {
    const common = {
      spools: items,
      onEdit: setEditing,
      onAdjust: setAdjusting,
      onUnassign: (spool: FilamentSpool) => unassign.mutate(spool.id),
      onRecycle: handleRecycle,
      selectable: selection.selectionMode,
      selectedIds: selection.selectedIds,
      onToggleSelect: selection.toggle
    }
    return directory.effectiveViewMode === 'list' ? <SpoolList {...common} /> : <SpoolGrid {...common} />
  }

  const handleBarcodeResolved = useCallback((product: FilamentBarcodeProduct) => {
    setScannedValues({
      brand: product.brand,
      filamentType: product.filamentType,
      materialSubtype: product.materialSubtype,
      colorName: product.colorName,
      colorHex: product.colorHex,
      diameterMm: product.diameterMm ?? undefined,
      netWeightGrams: product.netWeightGrams ?? undefined,
      remainingGrams: product.netWeightGrams ?? undefined,
      spoolCoreGrams: product.spoolCoreGrams,
      nozzleTempMin: product.nozzleTempMin,
      nozzleTempMax: product.nozzleTempMax,
      productCode: product.productCode
    })
  }, [])

  const closeScanner = useCallback(() => setScanning(false), [])

  const selectionActions = selection.selectionMode ? (
    <BulkSelectionActions onCancel={() => setSelectionMode(false)}>
      <Button size="sm" variant="soft" startDecorator={<LabelIcon />} disabled={!selectedSpools.length || !directory.tagFilter.canAssign} onClick={() => openTags(selectedSpools.map((spool) => spool.id))}>{tr('spools.view.tags')}</Button>
      <Button
        size="sm"
        variant="soft"
        startDecorator={<EjectRoundedIcon />}
        disabled={loadedSelected.length === 0 || unassign.isPending}
        onClick={() => void handleBulkUnload()}
      >
        {loadedSelected.length > 0 ? tr('spools.view.unload-count', { count: loadedSelected.length }) : tr('spools.view.unload')}
      </Button>
      <Button
        size="sm"
        color="danger"
        startDecorator={<DeleteRoundedIcon />}
        disabled={selectedSpools.length === 0}
        loading={recycle.isPending}
        onClick={() => void handleBulkRecycle()}
      >
        {selectedSpools.length > 0 ? tr('spools.view.recycle-count', { count: selectedSpools.length }) : tr('spools.view.recycle')}
      </Button>
    </BulkSelectionActions>
  ) : null

  return (
    <Stack spacing={1.5}>
      {tagDialog}
      <Box>
        {/* The summary chips sit on their own row below the header, so whether the actions fit
            beside the heading depends on the heading alone. Scan is the secondary action that
            drops to its icon when they do not. */}
        <FittedPageHeader
          icon={<FilamentSpoolIcon />}
          title={tr('spools.view.title')}
          signature={[
            tr('spools.view.title'),
            tr('spools.view.scan'),
            tr('spools.view.scan-barcode'),
            tr('common.add'),
            tr('spools.form.title-add')
          ].join('|')}
          actions={(fit) => (
            <>
              {fit.withCompactTooltip(tr('spools.view.scan-barcode'), (
                <Button
                  size="sm"
                  variant="soft"
                  startDecorator={<QrCodeScannerRoundedIcon />}
                  aria-label={tr('spools.view.scan-barcode')}
                  onClick={() => setScanning(true)}
                  sx={fit.iconOnlyButtonWhenCompactSx}
                >
                  <Box component="span" sx={fit.hiddenWhenCompactSx}>
                    <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>{tr('spools.view.scan')}</Box>
                    <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{tr('spools.view.scan-barcode')}</Box>
                  </Box>
                </Button>
              ))}
              <Button size="sm" startDecorator={<AddRoundedIcon />} aria-label={tr('spools.form.title-add')} onClick={() => setCreating(true)}>
                <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>{tr('common.add')}</Box>
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{tr('spools.form.title-add')}</Box>
              </Button>
            </>
          )}
        />
        {summary.count > 0 && (
          <Stack direction="row" spacing={0.75} sx={{ mt: 0.75, flexWrap: 'wrap' }}>
            <Chip size="sm" variant="soft">{tr('spools.view.summary-count', { count: summary.count })}</Chip>
            <Chip size="sm" variant="soft">{tr('spools.view.summary-remaining', { kilograms: summary.remainingKg.toFixed(2) })}</Chip>
            {summary.valueCents > 0 && <Chip size="sm" variant="soft">{tr('spools.view.summary-value', { amount: formatMoney(summary.valueCents / 100, currency, { wholeUnits: true }) })}</Chip>}
          </Stack>
        )}
      </Box>

      {spoolsQuery.isError && (
        <Alert color="danger" variant="soft">{extractErrorMessage(spoolsQuery.error, tr('spools.view.load-failed'))}</Alert>
      )}

      <SpoolDirectoryToolbar
        directory={directory}
        selection={spools.length > 0 ? {
          active: selection.selectionMode,
          checked: allVisibleSelected,
          indeterminate: someVisibleSelected,
          disabled: directory.visible.length === 0,
          onActivate: () => setSelectionMode(true),
          onChange: setAllSelected,
          ariaLabel: !selection.selectionMode
            ? tr('spools.view.select')
            : allVisibleSelected ? tr('spools.view.clear-all-visible') : tr('spools.view.select-all-visible')
        } : undefined}
      />

      <SpoolResults
        directory={directory}
        hasAnySpools={spools.length > 0}
        loading={spoolsQuery.isLoading}
        beforeItems={selectionActions}
        renderRows={renderRows}
        emptyState={
          <EmptyState
            icon={<FilamentSpoolIcon />}
            title={tr('spools.view.empty-title')}
            description={tr('spools.view.empty-description')}
          />
        }
        noMatchState={
          <EmptyState icon={<FilamentSpoolIcon />} title={tr('spools.view.no-match-title')} description={tr('spools.view.no-match-description')} compact />
        }
      />

      <SpoolBarcodeDialog open={scanning} onClose={closeScanner} onResolved={handleBarcodeResolved} />
      <SpoolFormDialog
        open={creating || editing != null || scannedValues != null}
        spool={editing}
        initialValues={scannedValues}
        onClose={() => { setCreating(false); setEditing(null); setScannedValues(null) }}
      />
      <SpoolAdjustDialog spool={adjusting} onClose={() => setAdjusting(null)} />
    </Stack>
  )
}

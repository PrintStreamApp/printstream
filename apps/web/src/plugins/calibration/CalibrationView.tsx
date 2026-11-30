/**
 * Calibration page: start filament and motion calibrations, track each
 * run through slicing → printing → result entry, and manage the saved values that
 * are reused when matching filament is loaded. Runs poll while any is still
 * working (the slice queue emits no WS event).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Box, Button, Card, Chip, IconButton, Sheet, Stack, Table, Typography } from '@mui/joy'
import ScienceRoundedIcon from '@mui/icons-material/ScienceRounded'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAutomaticPressureAdvance, type CalibrationResult, type CalibrationRun, type Printer } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { EmptyState } from '../../components/EmptyState'
import { PageSectionHeading, pageSectionStackSpacing } from '../../components/dashboard/PageSectionHeading'
import {
  calibrationKeys,
  deleteCalibrationResult,
  deleteCalibrationRun,
  fetchCalibrationResults,
  fetchCalibrationRuns,
  isCalibrationRunActive
} from './api'
import { NewCalibrationDialog } from './NewCalibrationDialog'
import { CalibrationResultDialog, type CalibrationIdentitySuggestions } from './CalibrationResultDialog'
import { CalibrationSlicePrintModal } from './CalibrationSlicePrintModal'
import { calibrationKindLabel, calibrationValueLabel, calibrationPrinterTargetLabel, runTitle } from './runPresentation'
import { suppressJobToast } from '../../lib/dialogToastSuppression'
import { PluginSlot } from '../../plugin/PluginSlot'
import { SavedCalibrationDirectory } from './SavedCalibrationDirectory'
import { tr, trTextOr, useTr } from '../../localization/i18n'
import { filamentColorDisplayName } from '../../lib/filamentColor'

const STATUS_LABELS: Record<CalibrationRun['status'], { label: () => string; color: 'neutral' | 'primary' | 'success' | 'warning' | 'danger' }> = {
  slicing: { label: () => tr('calibration.status.slicing'), color: 'primary' },
  readyToPrint: { label: () => tr('calibration.status.ready-to-print'), color: 'primary' },
  printing: { label: () => tr('calibration.status.printing'), color: 'primary' },
  awaitingResult: { label: () => tr('calibration.status.awaiting-result'), color: 'warning' },
  saved: { label: () => tr('calibration.status.saved'), color: 'success' },
  failed: { label: () => tr('calibration.status.failed'), color: 'danger' }
}

/** One-line "what happens next" guidance per status, so a run reads as a step-by-step flow. */
const NEXT_STEP: Record<CalibrationRun['status'], (() => string) | null> = {
  slicing: () => tr('calibration.next-step.slicing'),
  readyToPrint: () => tr('calibration.next-step.ready-to-print'),
  printing: () => tr('calibration.next-step.printing'),
  awaitingResult: () => tr('calibration.next-step.awaiting-result'),
  saved: null,
  failed: null
}

/** Known filament values from earlier runs/results, offered without preventing a new value. */
function buildIdentitySuggestions(
  runs: CalibrationRun[],
  results: CalibrationResult[]
): CalibrationIdentitySuggestions {
  const sources = [...runs, ...results]
  const values = (field: keyof CalibrationIdentitySuggestions) => [...new Set(sources
    .map((source) => source[field]?.trim())
    .filter((value): value is string => Boolean(value)))]
    .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }))

  return {
    brand: values('brand'),
    filamentType: values('filamentType'),
    materialSubtype: sources.flatMap((source) => source.materialSubtype?.trim()
      ? [{ filamentType: source.filamentType, label: source.materialSubtype.trim() }]
      : []),
    colorName: values('colorName')
  }
}

export function CalibrationView() {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [showNew, setShowNew] = useState(false)
  const [showManual, setShowManual] = useState(false)
  const [editingResult, setEditingResult] = useState<CalibrationResult | null>(null)
  const closeSavedValueDialog = useCallback(() => setEditingResult(null), [])
  const editingResults = useMemo(() => editingResult ? [editingResult] : [], [editingResult])
  const closeManualDialog = useCallback(() => setShowManual(false), [])
  const [resultRun, setResultRun] = useState<CalibrationRun | null>(null)
  const [readyRun, setReadyRun] = useState<CalibrationRun | null>(null)
  // Stable across the parent's frequent re-renders (printer-status ticks) so the
  // memoized dialogs don't re-render, otherwise a fresh inline `onClose` each
  // render defeats React.memo and thrashes their dropdowns.
  const closeNewDialog = useCallback(() => setShowNew(false), [])
  const closeResultDialog = useCallback(() => setResultRun(null), [])
  const closeReadyRun = useCallback(() => setReadyRun(null), [])

  // Shares the `['printers']` cache key with the rest of the app, which stores the
  // full `{ printers }` response: read `.printers`, never treat data as the array.
  const printersQuery = useQuery<{ printers: Printer[] }>({
    queryKey: ['printers'],
    queryFn: ({ signal }) => apiFetch<{ printers: Printer[] }>('/api/printers', { signal })
  })
  const runsQuery = useQuery({
    queryKey: calibrationKeys.runs,
    queryFn: ({ signal }) => fetchCalibrationRuns(signal),
    // Poll only while a run is still working (the slice queue and print dispatch emit no WS event we
    // subscribe to here). Once a run reaches awaitingResult the interval stops, but the print often
    // finishes while this tab is backgrounded (the user starts it, then goes to watch the printer),
    // which pauses the interval, so refetch on focus too or a returning user sees a stale page with no
    // "Enter result" action until a manual reload.
    refetchInterval: (query) => (query.state.data?.some(isCalibrationRunActive) ? 3000 : false),
    refetchOnWindowFocus: true
  })
  const resultsQuery = useQuery({ queryKey: calibrationKeys.results, queryFn: ({ signal }) => fetchCalibrationResults(signal) })

  const runs = useMemo(() => runsQuery.data ?? [], [runsQuery.data])
  const results = useMemo(() => resultsQuery.data ?? [], [resultsQuery.data])
  const unfinishedRuns = useMemo(() => runs.filter((run) => run.status !== 'saved'), [runs])
  const printers = useMemo(() => printersQuery.data?.printers ?? [], [printersQuery.data])
  const identitySuggestions = useMemo(
    () => buildIdentitySuggestions(runs, results),
    [runs, results]
  )

  // This page shows each run's slice progress inline (status chip + next-step line), so the global
  // slicing toast for a calibration run is redundant: suppress it while its slice is in flight.
  const slicingJobIds = runs.filter((run) => run.status === 'slicing' && run.slicingJobId).map((run) => run.slicingJobId!).join(',')
  useEffect(() => {
    const cleanups = slicingJobIds ? slicingJobIds.split(',').map((jobId) => suppressJobToast('slicing', jobId)) : []
    return () => { for (const cleanup of cleanups) cleanup() }
  }, [slicingJobIds])

  const invalidateRuns = () => queryClient.invalidateQueries({ queryKey: calibrationKeys.runs })

  const removeRun = useMutation({
    mutationFn: (runId: string) => deleteCalibrationRun(runId),
    onSuccess: () => void invalidateRuns()
  })
  const removeResult = useMutation({
    mutationFn: (resultId: string) => deleteCalibrationResult(resultId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: calibrationKeys.results })
  })

  const printerName = useMemo(() => new Map(printers.map((printer) => [printer.id, printer.name])), [printers])

  return (
    <Stack spacing={pageSectionStackSpacing}>
      <Typography level="h3" startDecorator={<ScienceRoundedIcon />}>{tr('calibration.view.title')}</Typography>

      <Stack spacing={1}>
        <PageSectionHeading
          icon={<ScienceRoundedIcon />}
          title={tr('calibration.view.runs-title')}
          description={tr('calibration.view.runs-description')}
          count={unfinishedRuns.length}
          actions={<Button size="sm" startDecorator={<AddRoundedIcon />} onClick={() => setShowNew(true)} disabled={printers.length === 0}>{tr('calibration.new.title')}</Button>}
          actionsInline
        />
        {unfinishedRuns.length === 0 ? (
          <EmptyState
            compact
            icon={<ScienceRoundedIcon />}
            title={tr('calibration.view.empty-title')}
            description={tr('calibration.view.empty-description')}
          />
        ) : (
        <Stack spacing={1}>
          {unfinishedRuns.map((run) => {
            const badge = STATUS_LABELS[run.status]
            const automatic = isAutomaticPressureAdvance(run.parameters)
            const nextStep = automatic && run.status === 'printing'
              ? tr('calibration.next-step.automatic-printing')
              : automatic && run.status === 'awaitingResult'
                ? tr('calibration.next-step.automatic-awaiting-result')
                : NEXT_STEP[run.status]?.()
            return (
              <Card key={run.id} variant="outlined" orientation="horizontal" sx={{ alignItems: 'center', gap: 1.5 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography level="title-sm">{runTitle(run)}</Typography>
                  <Typography level="body-xs" textColor="text.tertiary">
                    {printerName.get(run.printerId ?? '') ?? tr('calibration.new.printer-fallback')} · {run.printerModel} · {tr('calibration.result.nozzle-option', { diameter: run.nozzleDiameter })}
                    {run.resultValue != null ? ` · ${calibrationValueLabel(run.kind, run.resultValue)}` : ''}
                  </Typography>
                  {run.errorMessage ? <Typography level="body-xs" color="danger">{trTextOr(run.errorText, run.errorMessage)}</Typography> : null}
                  {!run.errorMessage && nextStep ? (
                    <Typography level="body-xs" textColor="text.secondary" sx={{ mt: 0.25 }}>{nextStep}</Typography>
                  ) : null}
                </Box>
                <Chip size="sm" variant="soft" color={badge.color}>{badge.label()}</Chip>
                {run.status === 'readyToPrint' ? <Button size="sm" onClick={() => setReadyRun(run)}>{tr('calibration.view.print')}</Button> : null}
                {run.status === 'awaitingResult' ? (
                  <Button
                    size="sm"
                    variant="solid"
                    color="primary"
                    onClick={() => setResultRun(run)}
                  >
                    {automatic ? tr('calibration.result.save-result') : tr('calibration.view.enter-result')}
                  </Button>
                ) : null}
                <IconButton size="sm" variant="plain" color="danger" aria-label={tr('calibration.view.delete-run')} onClick={() => removeRun.mutate(run.id)}><DeleteRoundedIcon /></IconButton>
              </Card>
            )
          })}
        </Stack>
        )}
      </Stack>

      <Stack spacing={1}>
        <PageSectionHeading
          icon={<TuneRoundedIcon />}
          title={tr('calibration.view.saved-title')}
          helpText={tr('calibration.view.saved-help')}
          actions={<Button size="sm" startDecorator={<AddRoundedIcon />} onClick={() => setShowManual(true)}>{tr('calibration.result.title-add')}</Button>}
          actionsInline
          count={results.length}
        />
        <SavedCalibrationDirectory results={results} runs={runs} printers={printers}>
          {(pageResults) => (
          <Sheet variant="outlined" sx={{ borderRadius: 'sm', overflow: 'auto' }}>
            <Table size="sm" borderAxis="xBetween" hoverRow>
              <thead>
                {/* 64, not 48: the theme gives a row's outer cells a wider gutter than the
                    gaps between columns, and a fixed-layout table would squeeze the
                    action button rather than grow the column. */}
                <tr><th>{tr('calibration.view.column-test')}</th><th>{tr('calibration.view.column-value')}</th><th>{tr('calibration.view.column-applies-to')}</th><th>{tr('calibration.view.column-printer')}</th><th aria-label={tr('calibration.view.column-actions')} style={{ width: 64 }} /></tr>
              </thead>
              <tbody>
                {pageResults.map((result) => (
                  <tr key={result.id}>
                    <th scope="row">{calibrationKindLabel(result.kind)}</th>
                    <td>{calibrationValueLabel(result.kind, result.value)}</td>
                    <td>
                      {result.scope === 'spool' ? (
                        <PluginSlot
                          name="calibration.spoolTarget"
                          context={{ spoolId: result.spoolId }}
                          fallback={<Typography level="body-sm">{tr('calibration.view.specific-spool')}</Typography>}
                        />
                      ) : (
                        <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap' }}>
                          {[result.brand, result.filamentType, result.materialSubtype, filamentColorDisplayName(result.colorName)]
                            .filter((value): value is string => Boolean(value))
                            .map((value) => <Chip key={value} size="sm" variant="soft">{value}</Chip>)}
                        </Stack>
                      )}
                    </td>
                    <td>{calibrationPrinterTargetLabel(result, printerName)} · {tr('calibration.result.nozzle-option', { diameter: result.nozzleDiameter })}</td>
                    <td>
                      <Stack direction="row" spacing={0.25} justifyContent="flex-end">
                        {(
                          <IconButton
                            size="sm"
                            variant="plain"
                            color="neutral"
                            aria-label={tr('calibration.view.edit-saved-value')}
                            onClick={() => setEditingResult(result)}
                          >
                            <EditRoundedIcon />
                          </IconButton>
                        )}
                        <IconButton size="sm" variant="plain" color="danger" aria-label={tr('calibration.view.delete-saved-value')} onClick={() => removeResult.mutate(result.id)}><DeleteRoundedIcon /></IconButton>
                      </Stack>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Sheet>
          )}
        </SavedCalibrationDirectory>
      </Stack>

      {showNew ? <NewCalibrationDialog printers={printers} onClose={closeNewDialog} /> : null}
      {showManual ? <CalibrationResultDialog printers={printers} identitySuggestions={identitySuggestions} onClose={closeManualDialog} /> : null}
      {editingResult ? <CalibrationResultDialog printers={printers} savedResults={editingResults} identitySuggestions={identitySuggestions} onClose={closeSavedValueDialog} /> : null}
      {readyRun ? <CalibrationSlicePrintModal run={readyRun} onClose={closeReadyRun} /> : null}
      {resultRun ? (
        <CalibrationResultDialog
          run={resultRun}
          printers={printers}
          savedResults={results.filter((result) => result.runId === resultRun.id)}
          identitySuggestions={identitySuggestions}
          onClose={closeResultDialog}
        />
      ) : null}
    </Stack>
  )
}

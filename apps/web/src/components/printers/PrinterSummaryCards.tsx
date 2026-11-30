/**
 * Printer history and stats summary cards extracted from
 * `pages/PrintersView.tsx`: `PrinterHistoryCard` wraps a finished job with
 * reprint / slice-again / delete actions, and `PrinterStatsCardGrid` lays out
 * the selected period's print/filament breakdown for a single printer.
 */
import { Box, Button, ListItemDecorator, MenuItem, Stack } from '@mui/joy'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import ContentCutRoundedIcon from '@mui/icons-material/ContentCutRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import QueryStatsRoundedIcon from '@mui/icons-material/QueryStatsRounded'
import AccessTimeRoundedIcon from '@mui/icons-material/AccessTimeRounded'
import ScaleRoundedIcon from '@mui/icons-material/ScaleRounded'
import StraightenRoundedIcon from '@mui/icons-material/StraightenRounded'
import { isDirectPrintableFileName, type PrintJob, type PrinterStatsResponse } from '@printstream/shared'
import { BreakdownStatCard } from '../StatsCards'
import { PrintJobHistoryCard } from '../PrintJobHistoryCard'
import { SplitButton } from '../SplitButton'
import { formatPrinterStatsWholeNumber, formatPrinterStatsDecimal } from '../../lib/printersViewHelpers'
import { SUCCESS_COLOR, FAILED_COLOR, CANCELLED_COLOR, MANUAL_COLOR } from '../../lib/printerViewConstants'
import { currentDisplayLocale, useTr } from '../../localization/i18n'
import { withSymbolUnit } from '../../lib/units'

export function PrinterHistoryCard({
  job,
  canDeleteJobs,
  canDispatchPrints,
  canControlPrinters,
  canSliceFiles,
  deletingJobId,
  replayingJobId,
  onDelete,
  onReprintLibrary,
  onReprintCalibration,
  onReslice
}: {
  job: PrintJob
  canDeleteJobs: boolean
  canDispatchPrints: boolean
  canControlPrinters: boolean
  canSliceFiles: boolean
  deletingJobId: string | null
  replayingJobId: string | null
  onDelete: (jobId: string) => void
  onReprintLibrary: (job: PrintJob) => void
  onReprintCalibration: (jobId: string) => void
  /** Re-slice the project this print was produced from (see `job.sourceProjectFileId`). */
  onReslice: (job: PrintJob) => void
}) {
  const { tr } = useTr()
  const canReprintLibrary = Boolean(
    canDispatchPrints
    && job.finishedAt
    && job.jobKind === 'file'
    && job.fileId
    && isDirectPrintableFileName(job.fileName || job.jobName || '')
  )
  const canReprintCalibration = Boolean(
    canControlPrinters
    && job.finishedAt
    && job.jobKind === 'calibration'
    && job.calibrationOption != null
  )

  // Mirrors JobsView's history actions: re-slicing the preserved project is offered
  // wherever a finished print is, so the two history surfaces don't diverge.
  const canReslice = Boolean(canSliceFiles && canDispatchPrints && job.finishedAt && job.sourceProjectFileId)

  const reprintAction = canReprintLibrary && canReslice ? (
    <SplitButton
      size="sm"
      variant="soft"
      color="neutral"
      label={tr('printer.history.reprint')}
      ariaLabel={tr('printer.history.reprint-named', { name: job.jobName })}
      startDecorator={<RestartAltRoundedIcon />}
      onClick={() => onReprintLibrary(job)}
    >
      <MenuItem onClick={() => onReslice(job)}>
        <ListItemDecorator><ContentCutRoundedIcon /></ListItemDecorator>
        {tr('printer.history.slice-again')}
      </MenuItem>
    </SplitButton>
  ) : canReprintLibrary ? (
    <Button size="sm" variant="soft" startDecorator={<RestartAltRoundedIcon />} onClick={() => onReprintLibrary(job)}>
      {tr('printer.history.reprint')}
    </Button>
  ) : canReslice ? (
    <Button size="sm" variant="soft" startDecorator={<ContentCutRoundedIcon />} onClick={() => onReslice(job)}>
      {tr('printer.history.slice-again')}
    </Button>
  ) : canReprintCalibration ? (
    <Button
      size="sm"
      variant="soft"
      startDecorator={<RestartAltRoundedIcon />}
      loading={replayingJobId === job.id}
      onClick={() => onReprintCalibration(job.id)}
    >
      {tr('printer.history.reprint')}
    </Button>
  ) : undefined
  const deleteAction = canDeleteJobs ? (
    <Button
      size="sm"
      variant="plain"
      color="danger"
      startDecorator={<DeleteRoundedIcon />}
      loading={deletingJobId === job.id}
      onClick={() => onDelete(job.id)}
    >
      {tr('common.delete')}
    </Button>
  ) : undefined
  const action = reprintAction || deleteAction ? (
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {reprintAction}
      {deleteAction}
    </Stack>
  ) : undefined

  return <PrintJobHistoryCard job={job} showPrinterLink={false} action={action} />
}

export function PrinterStatsCardGrid({
  stats,
  allTime = true
}: {
  stats: PrinterStatsResponse['stats']
  allTime?: boolean
}) {
  const { tr } = useTr()
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: 'minmax(0, 1fr)',
          sm: 'repeat(2, minmax(0, 1fr))',
          xl: 'repeat(2, minmax(0, 1fr))'
        },
        gap: 1.5
      }}
    >
      <BreakdownStatCard
        icon={<QueryStatsRoundedIcon />}
        label={tr('printer.stats.total-prints')}
        primaryValue={formatPrinterStatsWholeNumber(stats.totalPrints)}
        description={allTime
          ? tr('printer.stats.total-prints-all-time')
          : tr('printer.stats.total-prints-period')}
        items={[
          {
            label: tr('printer.reliability.successful'),
            value: formatPrinterStatsWholeNumber(stats.successfulPrints),
            amount: stats.successfulPrints,
            color: SUCCESS_COLOR
          },
          {
            label: tr('printer.reliability.failed'),
            value: formatPrinterStatsWholeNumber(stats.failedPrints),
            amount: stats.failedPrints,
            color: FAILED_COLOR
          },
          {
            label: tr('printer.reliability.cancelled'),
            value: formatPrinterStatsWholeNumber(stats.cancelledPrints),
            amount: stats.cancelledPrints,
            color: CANCELLED_COLOR
          },
          ...(stats.manualPrints > 0
            ? [{
                label: tr('printer.stats.manually-added'),
                value: formatPrinterStatsWholeNumber(stats.manualPrints),
                amount: stats.manualPrints,
                color: MANUAL_COLOR
              }]
            : [])
        ]}
      />
      <BreakdownStatCard
        icon={<AccessTimeRoundedIcon />}
        label={tr('printer.stats.print-hours')}
        primaryValue={`${formatPrinterStatsDecimal(stats.totalPrintHours)} h`}
        description={tr('printer.stats.print-hours-description')}
        items={[
          {
            label: tr('printer.reliability.successful'),
            value: `${formatPrinterStatsDecimal(stats.successfulPrintHours)} h`,
            amount: stats.successfulPrintHours,
            color: SUCCESS_COLOR
          },
          {
            label: tr('printer.reliability.failed'),
            value: `${formatPrinterStatsDecimal(stats.failedPrintHours)} h`,
            amount: stats.failedPrintHours,
            color: FAILED_COLOR
          },
          {
            label: tr('printer.reliability.cancelled'),
            value: `${formatPrinterStatsDecimal(stats.cancelledPrintHours)} h`,
            amount: stats.cancelledPrintHours,
            color: CANCELLED_COLOR
          },
          ...(stats.manualPrintHours > 0
            ? [{
                label: tr('printer.stats.manually-added'),
                value: `${formatPrinterStatsDecimal(stats.manualPrintHours)} h`,
                amount: stats.manualPrintHours,
                color: MANUAL_COLOR
              }]
            : [])
        ]}
      />
      <BreakdownStatCard
        icon={<ScaleRoundedIcon />}
        label={tr('printer.stats.filament-printed')}
        primaryValue={stats.filamentKilogramsPrinted == null ? tr('printer.stats.not-tracked-yet') : withSymbolUnit(formatPrinterStatsDecimal(stats.filamentKilogramsPrinted), 'kg', currentDisplayLocale())}
        description={tr('printer.stats.filament-printed-description')}
        items={[
          {
            label: tr('printer.reliability.successful'),
            value: stats.successfulFilamentKilogramsPrinted == null ? tr('printer.stats.not-tracked') : withSymbolUnit(formatPrinterStatsDecimal(stats.successfulFilamentKilogramsPrinted), 'kg', currentDisplayLocale()),
            amount: stats.successfulFilamentKilogramsPrinted ?? 0,
            color: SUCCESS_COLOR
          },
          {
            label: tr('printer.reliability.failed'),
            value: stats.failedFilamentKilogramsPrinted == null ? tr('printer.stats.not-tracked') : withSymbolUnit(formatPrinterStatsDecimal(stats.failedFilamentKilogramsPrinted), 'kg', currentDisplayLocale()),
            amount: stats.failedFilamentKilogramsPrinted ?? 0,
            color: FAILED_COLOR
          },
          {
            label: tr('printer.reliability.cancelled'),
            value: stats.cancelledFilamentKilogramsPrinted == null ? tr('printer.stats.not-tracked') : withSymbolUnit(formatPrinterStatsDecimal(stats.cancelledFilamentKilogramsPrinted), 'kg', currentDisplayLocale()),
            amount: stats.cancelledFilamentKilogramsPrinted ?? 0,
            color: CANCELLED_COLOR
          }
        ]}
      />
      <BreakdownStatCard
        icon={<StraightenRoundedIcon />}
        label={tr('printer.stats.filament-length')}
        primaryValue={stats.filamentMetersPrinted == null ? tr('printer.stats.not-tracked-yet') : `${formatPrinterStatsDecimal(stats.filamentMetersPrinted)} m`}
        description={stats.filamentFeetPrinted == null ? tr('printer.stats.filament-length-description') : tr('printer.stats.feet-total-tracked', { feet: formatPrinterStatsDecimal(stats.filamentFeetPrinted) })}
        items={[
          {
            label: tr('printer.reliability.successful'),
            value: stats.successfulFilamentMetersPrinted == null || stats.successfulFilamentFeetPrinted == null ? tr('printer.stats.not-tracked') : `${formatPrinterStatsDecimal(stats.successfulFilamentMetersPrinted)} m / ${formatPrinterStatsDecimal(stats.successfulFilamentFeetPrinted)} ft`,
            amount: stats.successfulFilamentMetersPrinted ?? 0,
            color: SUCCESS_COLOR
          },
          {
            label: tr('printer.reliability.failed'),
            value: stats.failedFilamentMetersPrinted == null || stats.failedFilamentFeetPrinted == null ? tr('printer.stats.not-tracked') : `${formatPrinterStatsDecimal(stats.failedFilamentMetersPrinted)} m / ${formatPrinterStatsDecimal(stats.failedFilamentFeetPrinted)} ft`,
            amount: stats.failedFilamentMetersPrinted ?? 0,
            color: FAILED_COLOR
          },
          {
            label: tr('printer.reliability.cancelled'),
            value: stats.cancelledFilamentMetersPrinted == null || stats.cancelledFilamentFeetPrinted == null ? tr('printer.stats.not-tracked') : `${formatPrinterStatsDecimal(stats.cancelledFilamentMetersPrinted)} m / ${formatPrinterStatsDecimal(stats.cancelledFilamentFeetPrinted)} ft`,
            amount: stats.cancelledFilamentMetersPrinted ?? 0,
            color: CANCELLED_COLOR
          }
        ]}
      />
    </Box>
  )
}

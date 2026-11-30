import QueryStatsRoundedIcon from '@mui/icons-material/QueryStatsRounded'
import StraightenRoundedIcon from '@mui/icons-material/StraightenRounded'
import ScaleRoundedIcon from '@mui/icons-material/ScaleRounded'
import AccessTimeRoundedIcon from '@mui/icons-material/AccessTimeRounded'
import type { WorkspaceStatsResponse } from '@printstream/shared'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, Box, Stack, Typography } from '@mui/joy'
import { Printer3dRoundedIcon } from '../components/Printer3dRoundedIcon'
import { ActivityTrendStatCard, BreakdownStatCard, CapacityTrendStatCard } from '../components/StatsCards'
import { apiFetch } from '../lib/apiClient'
import { PluginSlot } from '../plugin/PluginSlot'
import { ListSkeleton } from '../components/ListSkeleton'
import { MaterialReliabilityCard, ModelReliabilityCard, PrinterReliabilityCard } from '../components/PrinterReliabilityCard'
import { PageSectionHeading, pageSectionStackSpacing } from '../components/dashboard/PageSectionHeading'
import { StatsDateRangePicker } from '../components/StatsDateRangePicker'
import { recentStatsDateRange, statsDateRangeSearch, type StatsDateRangeSelection } from '../lib/statsDateRange'
import { readCurrentWorkspaceScopeKey } from '../lib/workspaceScope'
import { currentDisplayLocale, useTr } from '../localization/i18n'
import { withSymbolUnit } from '../lib/units'

const SUCCESS_COLOR = 'var(--joy-palette-success-500)'
const FAILED_COLOR = 'var(--joy-palette-danger-500)'
const CANCELLED_COLOR = 'var(--joy-palette-neutral-500)'
const STATS_CARD_GRID_SX = {
  display: 'grid',
  gridTemplateColumns: {
    xs: 'minmax(0, 1fr)',
    sm: 'repeat(2, minmax(0, 1fr))',
    lg: 'repeat(3, minmax(0, 1fr))'
  },
  gap: 1.5
} as const

/**
 * Workspace stats page: current printing activity and production totals.
 * Workspace onboarding lives on the Get started page (`GetStartedView`).
 */
export function WorkspaceStatsView({ canViewPrinters }: { canViewPrinters: boolean }) {
  const { tr } = useTr()
  const [dateRange, setDateRange] = useState<StatsDateRangeSelection>(() => recentStatsDateRange(30))
  const scopeKey = readCurrentWorkspaceScopeKey()
  const rangeSearch = statsDateRangeSearch(dateRange)
  const statsQuery = useQuery({
    queryKey: ['workspace-stats', scopeKey, dateRange?.from ?? 'all', dateRange?.to ?? 'all'],
    queryFn: ({ signal }) => apiFetch<WorkspaceStatsResponse>(`/api/stats${rangeSearch}`, { signal })
  })

  if (statsQuery.isLoading) {
    return (
      <Stack spacing={2}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
          <Typography level="h3" startDecorator={<QueryStatsRoundedIcon />}>{tr('stats.title')}</Typography>
          <StatsDateRangePicker value={dateRange} onChange={setDateRange} />
        </Stack>
        <ListSkeleton rows={3} />
      </Stack>
    )
  }

  if (statsQuery.isError || !statsQuery.data) {
    return (
      <Stack spacing={2}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
          <Typography level="h3" startDecorator={<QueryStatsRoundedIcon />}>{tr('stats.title')}</Typography>
          <StatsDateRangePicker value={dateRange} onChange={setDateRange} />
        </Stack>
        <Alert color="danger" variant="soft">
          {tr('stats.load-failed')}
        </Alert>
      </Stack>
    )
  }

  const stats = statsQuery.data
  const lastPeriodActivity = stats.stats.activityLast30Days[stats.stats.activityLast30Days.length - 1]
  return (
    <Stack spacing={2}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Typography level="h3" startDecorator={<QueryStatsRoundedIcon />}>{tr('stats.title')}</Typography>
        <StatsDateRangePicker value={dateRange} onChange={setDateRange} />
      </Stack>

      <Stack spacing={pageSectionStackSpacing}>
        <Stack spacing={1.25}>
          <PageSectionHeading
            icon={<Printer3dRoundedIcon />}
            title={tr('stats.activity.title')}
            description={dateRange
              ? tr('stats.activity.description-range')
              : tr('stats.activity.description-all-time')}
          />
          <Box sx={STATS_CARD_GRID_SX}>
            <ActivityTrendStatCard
              icon={<Printer3dRoundedIcon />}
              label={tr('stats.activity.printer-activity')}
              activePrintersValue={dateRange
                ? tr('stats.value-of-total', { value: formatWholeNumber(lastPeriodActivity?.activePrinterCount ?? 0), total: formatWholeNumber(lastPeriodActivity?.totalPrinterCount ?? 0) })
                : tr('stats.value-of-total', { value: formatWholeNumber(stats.stats.printsInProgress), total: formatWholeNumber(stats.stats.printerCount) })}
              activityLast30Days={stats.stats.activityLast30Days}
            />
            <CapacityTrendStatCard
              icon={<AccessTimeRoundedIcon />}
              label={tr('stats.activity.print-capacity')}
              capacityValue={tr('stats.activity.capacity-hours', { used: formatDecimal(lastPeriodActivity?.usedPrintHours ?? 0), capacity: formatDecimal(lastPeriodActivity?.capacityPrintHours ?? 0) })}
              activityLast30Days={stats.stats.activityLast30Days}
            />
          </Box>
        </Stack>

        <Stack spacing={1.25}>
          <PageSectionHeading
            icon={<QueryStatsRoundedIcon />}
            title={tr('stats.outcomes.title')}
            description={tr('stats.outcomes.description')}
          />
          <Box sx={STATS_CARD_GRID_SX}>
            <BreakdownStatCard
              icon={<QueryStatsRoundedIcon />}
              label={tr('stats.outcomes.total-prints')}
              primaryValue={formatWholeNumber(stats.stats.totalPrints)}
              description={dateRange
                ? tr('stats.outcomes.total-description-range')
                : tr('stats.outcomes.total-description-all-time')}
              items={[
                {
                  label: tr('stats.outcome.successful'),
                  value: formatWholeNumber(stats.stats.successfulPrints),
                  amount: stats.stats.successfulPrints,
                  color: SUCCESS_COLOR
                },
                {
                  label: tr('stats.outcome.failed'),
                  value: formatWholeNumber(stats.stats.failedPrints),
                  amount: stats.stats.failedPrints,
                  color: FAILED_COLOR
                },
                {
                  label: tr('stats.outcome.cancelled'),
                  value: formatWholeNumber(stats.stats.cancelledPrints),
                  amount: stats.stats.cancelledPrints,
                  color: CANCELLED_COLOR
                }
              ]}
            />
            <BreakdownStatCard
              icon={<AccessTimeRoundedIcon />}
              label={tr('stats.outcomes.print-hours')}
              primaryValue={`${formatDecimal(stats.stats.totalPrintHours)} h`}
              description={tr('stats.outcomes.print-hours-description')}
              items={[
                {
                  label: tr('stats.outcome.successful'),
                  value: `${formatDecimal(stats.stats.successfulPrintHours)} h`,
                  amount: stats.stats.successfulPrintHours,
                  color: SUCCESS_COLOR
                },
                {
                  label: tr('stats.outcome.failed'),
                  value: `${formatDecimal(stats.stats.failedPrintHours)} h`,
                  amount: stats.stats.failedPrintHours,
                  color: FAILED_COLOR
                },
                {
                  label: tr('stats.outcome.cancelled'),
                  value: `${formatDecimal(stats.stats.cancelledPrintHours)} h`,
                  amount: stats.stats.cancelledPrintHours,
                  color: CANCELLED_COLOR
                }
              ]}
            />
          </Box>
          {canViewPrinters ? (
            <Box sx={STATS_CARD_GRID_SX}>
              <PrinterReliabilityCard dateRange={dateRange} />
              <ModelReliabilityCard dateRange={dateRange} />
              <MaterialReliabilityCard dateRange={dateRange} />
            </Box>
          ) : null}
        </Stack>

        <Stack spacing={1.25}>
          <PageSectionHeading
            icon={<ScaleRoundedIcon />}
            title={tr('stats.filament.title')}
            description={tr('stats.filament.description')}
          />
          <Box sx={STATS_CARD_GRID_SX}>
            <BreakdownStatCard
              icon={<ScaleRoundedIcon />}
              label={tr('stats.filament.printed')}
              primaryValue={stats.stats.filamentKilogramsPrinted == null ? tr('stats.filament.not-tracked-yet') : withSymbolUnit(formatDecimal(stats.stats.filamentKilogramsPrinted), 'kg', currentDisplayLocale())}
              description={tr('stats.filament.printed-description')}
              items={[
                {
                  label: tr('stats.outcome.successful'),
                  value: stats.stats.successfulFilamentKilogramsPrinted == null ? tr('stats.filament.not-tracked') : withSymbolUnit(formatDecimal(stats.stats.successfulFilamentKilogramsPrinted), 'kg', currentDisplayLocale()),
                  amount: stats.stats.successfulFilamentKilogramsPrinted ?? 0,
                  color: SUCCESS_COLOR
                },
                {
                  label: tr('stats.outcome.failed'),
                  value: stats.stats.failedFilamentKilogramsPrinted == null ? tr('stats.filament.not-tracked') : withSymbolUnit(formatDecimal(stats.stats.failedFilamentKilogramsPrinted), 'kg', currentDisplayLocale()),
                  amount: stats.stats.failedFilamentKilogramsPrinted ?? 0,
                  color: FAILED_COLOR
                },
                {
                  label: tr('stats.outcome.cancelled'),
                  value: stats.stats.cancelledFilamentKilogramsPrinted == null ? tr('stats.filament.not-tracked') : withSymbolUnit(formatDecimal(stats.stats.cancelledFilamentKilogramsPrinted), 'kg', currentDisplayLocale()),
                  amount: stats.stats.cancelledFilamentKilogramsPrinted ?? 0,
                  color: CANCELLED_COLOR
                }
              ]}
            />
            <BreakdownStatCard
              icon={<StraightenRoundedIcon />}
              label={tr('stats.filament.length')}
              primaryValue={stats.stats.filamentMetersPrinted == null ? tr('stats.filament.not-tracked-yet') : `${formatDecimal(stats.stats.filamentMetersPrinted)} m`}
              description={stats.stats.filamentFeetPrinted == null ? tr('stats.filament.length-description') : tr('stats.filament.length-feet-total', { feet: formatDecimal(stats.stats.filamentFeetPrinted) })}
              items={[
                {
                  label: tr('stats.outcome.successful'),
                  value: stats.stats.successfulFilamentMetersPrinted == null || stats.stats.successfulFilamentFeetPrinted == null ? tr('stats.filament.not-tracked') : `${formatDecimal(stats.stats.successfulFilamentMetersPrinted)} m / ${formatDecimal(stats.stats.successfulFilamentFeetPrinted)} ft`,
                  amount: stats.stats.successfulFilamentMetersPrinted ?? 0,
                  color: SUCCESS_COLOR
                },
                {
                  label: tr('stats.outcome.failed'),
                  value: stats.stats.failedFilamentMetersPrinted == null || stats.stats.failedFilamentFeetPrinted == null ? tr('stats.filament.not-tracked') : `${formatDecimal(stats.stats.failedFilamentMetersPrinted)} m / ${formatDecimal(stats.stats.failedFilamentFeetPrinted)} ft`,
                  amount: stats.stats.failedFilamentMetersPrinted ?? 0,
                  color: FAILED_COLOR
                },
                {
                  label: tr('stats.outcome.cancelled'),
                  value: stats.stats.cancelledFilamentMetersPrinted == null || stats.stats.cancelledFilamentFeetPrinted == null ? tr('stats.filament.not-tracked') : `${formatDecimal(stats.stats.cancelledFilamentMetersPrinted)} m / ${formatDecimal(stats.stats.cancelledFilamentFeetPrinted)} ft`,
                  amount: stats.stats.cancelledFilamentMetersPrinted ?? 0,
                  color: CANCELLED_COLOR
                }
              ]}
            />
            <PluginSlot name="stats.cards" />
          </Box>
        </Stack>
      </Stack>
    </Stack>
  )
}

function formatWholeNumber(value: number): string {
  return new Intl.NumberFormat().format(value)
}

function formatDecimal(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)
}

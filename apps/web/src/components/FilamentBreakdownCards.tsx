/**
 * The "Material types" + "Filament brands" donut stat cards, rendered from a
 * FilamentUsageStats. Shared by the per-workspace stats page (filament-manager
 * plugin) and the platform overview so both render identically. Each donut shows
 * every slice; the legend names only the top few. Renders nothing when there is
 * no tracked filament usage.
 */
import CategoryRoundedIcon from '@mui/icons-material/CategoryRounded'
import StorefrontRoundedIcon from '@mui/icons-material/StorefrontRounded'
import type { FilamentUsageSlice, FilamentUsageStats } from '@printstream/shared'
import { BreakdownStatCard } from './StatsCards'
import { CATEGORICAL_STAT_COLORS } from '../lib/statColors'
import { currentDisplayLocale, useTr } from '../localization/i18n'
import { withSymbolUnit } from '../lib/units'

/** Named legend rows per card; remaining slices still render in the donut. */
const LEGEND_LIMIT = 3

function formatKilograms(grams: number): string {
  return withSymbolUnit(new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(grams / 1000), 'kg', currentDisplayLocale())
}

/** Map sorted usage slices to the BreakdownStatCard item shape, colouring by rank. */
function toBreakdownItems(slices: FilamentUsageSlice[]) {
  return slices.map((slice, index) => ({
    label: slice.label,
    value: formatKilograms(slice.gramsUsed),
    amount: slice.gramsUsed,
    color: CATEGORICAL_STAT_COLORS[index % CATEGORICAL_STAT_COLORS.length] ?? 'var(--joy-palette-neutral-400)'
  }))
}

export function FilamentBreakdownCards({ stats }: { stats: FilamentUsageStats }) {
  const { tr } = useTr()
  if (stats.totalGramsUsed <= 0) return null
  return (
    <>
      <BreakdownStatCard
        icon={<CategoryRoundedIcon />}
        label={tr('stats.filament.material-types')}
        primaryValue={formatKilograms(stats.totalGramsUsed)}
        description={tr('stats.filament.used-across-types', { count: stats.byType.length })}
        items={toBreakdownItems(stats.byType)}
        maxLegendItems={LEGEND_LIMIT}
      />
      <BreakdownStatCard
        icon={<StorefrontRoundedIcon />}
        label={tr('stats.filament.brands')}
        primaryValue={formatKilograms(stats.totalGramsUsed)}
        description={tr('stats.filament.used-across-brands', { count: stats.byBrand.length })}
        items={toBreakdownItems(stats.byBrand)}
        maxLegendItems={LEGEND_LIMIT}
      />
    </>
  )
}

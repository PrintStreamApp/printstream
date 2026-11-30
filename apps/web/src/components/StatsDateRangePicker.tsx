/** Shared date selector for workspace and single-printer statistics. */
import { useState } from 'react'
import { Button, Input, Option, Select, Stack, Typography } from '@mui/joy'
import { statsDateRangeQuerySchema } from '@printstream/shared'
import { recentStatsDateRange, type StatsDateRangeSelection } from '../lib/statsDateRange'
import { useTr } from '../localization/i18n'

type Preset = '7' | '30' | '90' | '365' | 'all' | 'custom'

function presetForRange(value: StatsDateRangeSelection): Preset {
  if (!value) return 'all'
  for (const days of [7, 30, 90, 365] as const) {
    const recent = recentStatsDateRange(days)
    if (value.from === recent.from && value.to === recent.to) return String(days) as Preset
  }
  return 'custom'
}

export function StatsDateRangePicker({
  value,
  onChange
}: {
  value: StatsDateRangeSelection
  onChange: (range: StatsDateRangeSelection) => void
}) {
  const { tr } = useTr()
  const [preset, setPreset] = useState<Preset>(() => presetForRange(value))
  const [from, setFrom] = useState(value?.from ?? recentStatsDateRange(30).from)
  const [to, setTo] = useState(value?.to ?? recentStatsDateRange(30).to)
  const today = new Date().toISOString().slice(0, 10)
  const validCustomRange = statsDateRangeQuerySchema.safeParse({ from, to }).success && to <= today

  return (
    <Stack direction="row" spacing={0.75} useFlexGap alignItems="center" sx={{ flexWrap: 'wrap' }}>
      <Select<Preset>
        size="sm"
        aria-label={tr('stats.range.label')}
        value={preset}
        onChange={(_, next) => {
          if (!next) return
          setPreset(next)
          if (next === 'all') {
            onChange(null)
          } else if (next !== 'custom') {
            const range = recentStatsDateRange(Number(next))
            setFrom(range.from)
            setTo(range.to)
            onChange(range)
          }
        }}
        sx={{ minWidth: 150 }}
      >
        <Option value="7">{tr('stats.range.last-days', { count: 7 })}</Option>
        <Option value="30">{tr('stats.range.last-days', { count: 30 })}</Option>
        <Option value="90">{tr('stats.range.last-days', { count: 90 })}</Option>
        <Option value="365">{tr('stats.range.last-days', { count: 365 })}</Option>
        <Option value="all">{tr('stats.range.all-time')}</Option>
        <Option value="custom">{tr('stats.range.custom')}</Option>
      </Select>
      {preset === 'custom' ? (
        <>
          <Input size="sm" type="date" aria-label={tr('stats.range.start-date')} value={from} slotProps={{ input: { max: today } }} onChange={(event) => setFrom(event.target.value)} />
          <Typography level="body-sm" textColor="text.tertiary">{tr('stats.range.to')}</Typography>
          <Input size="sm" type="date" aria-label={tr('stats.range.end-date')} value={to} slotProps={{ input: { min: from, max: today } }} onChange={(event) => setTo(event.target.value)} />
          <Button size="sm" variant="soft" disabled={!validCustomRange} onClick={() => onChange({ from, to })}>{tr('common.apply')}</Button>
          {!validCustomRange ? (
            <Typography level="body-xs" color="warning">{tr('stats.range.invalid')}</Typography>
          ) : null}
        </>
      ) : null}
    </Stack>
  )
}

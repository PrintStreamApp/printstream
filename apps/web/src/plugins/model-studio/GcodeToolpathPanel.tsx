/**
 * The G-code preview's legend: how the toolpath is coloured, what the colours mean, what is
 * shown, and what the print costs (#92).
 *
 * Desktop follows BambuStudio with one floating legend; mobile opens the same content as an opaque
 * cover over the 3D viewport. Keeping all four sections together is the point: the colour-scheme
 * picker is meaningless without the key beneath it, and the Travel
 * checkbox belongs beside the swatch that says what travel looks like. Extracted from
 * `PreviewView.tsx` (which was already ~1400 lines) when it grew past the per-feature time table
 * it started as; that growth is also why it is no longer called the stats panel -- statistics are
 * now the last of its four sections rather than the whole of it.
 *
 * Counterpart: `lib/gcodeViewModes.ts` supplies the mode catalogue and the ramp, and
 * `lib/gcodePreview.ts` paints the geometry from those SAME functions, so a swatch here cannot
 * disagree with the bead it describes.
 */
import { Box, Button, Divider, IconButton, Option, Select, Sheet, Stack, Switch, Tooltip, Typography } from '@mui/joy'
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import QueryStatsRoundedIcon from '@mui/icons-material/QueryStatsRounded'
import type { ThreeMfIndex } from '@printstream/shared'
import {
  GCODE_FEATURE_COLORS,
  gcodeMetricRange,
  type GcodeMarkerVisibility,
  type GcodeStats,
  type GcodeValueRanges
} from './lib/gcodePreview'
import { gcodeFeatureLabel } from './lib/gcodeFeatureLabels'
import {
  gcodeViewModeInfo,
  rangeLegendRows,
  GCODE_MARKER_COLORS,
  gcodeMarkerNames,
  GCODE_TRAVEL_COLORS,
  GCODE_VIEW_MODES,
  GCODE_WIPE_COLOR,
  type GcodeViewMode
} from './lib/gcodeViewModes'
import { formatDurationSeconds } from '../../lib/time'
import { VIEW_CUBE_FOOTPRINT_PX, VIEWPORT_INSET_PX } from './lib/previewChromeLayout'
import { currentDisplayLocale, tr, useTr } from '../../localization/i18n'
import { formatGrams } from '../../lib/units'

/** A hex int as a CSS colour, for the swatches that must match the rendered geometry exactly. */
function swatchColor(hex: number): string {
  return `#${(hex >>> 0).toString(16).padStart(6, '0')}`
}

/** One legend row: a colour chip, a label, and an optional right-aligned value. */
function LegendRow({ color, label, value }: { color: string; label: string; value?: string }) {
  return (
    <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
        <Box sx={{ width: 10, height: 10, borderRadius: '2px', flexShrink: 0, bgcolor: color }} />
        <Typography level="body-xs" textColor="neutral.300" noWrap>{label}</Typography>
      </Stack>
      {value ? (
        <Typography level="body-xs" textColor="neutral.100" sx={{ whiteSpace: 'nowrap' }}>{value}</Typography>
      ) : null}
    </Stack>
  )
}

/**
 * The marker checkboxes, in BambuStudio's legend order (`BaseRenderer.cpp:2019-2042`), each
 * carrying the colour the geometry is actually drawn in so the row doubles as its key.
 */
const MARKER_TOGGLES: ReadonlyArray<{ key: keyof GcodeMarkerVisibility; label: string; ariaLabel: string; color: string }> = [
  {
    key: 'retract',
    get label() { return gcodeMarkerNames()[0]! },
    get ariaLabel() { return tr('editor.preview.toolpath.show.retract') },
    color: swatchColor(GCODE_MARKER_COLORS[0]!)
  },
  {
    key: 'unretract',
    get label() { return gcodeMarkerNames()[1]! },
    get ariaLabel() { return tr('editor.preview.toolpath.show.unretract') },
    color: swatchColor(GCODE_MARKER_COLORS[1]!)
  },
  {
    key: 'wipe',
    get label() { return tr('editor.preview.toolpath.wipe') },
    get ariaLabel() { return tr('editor.preview.toolpath.show.wipe') },
    color: swatchColor(GCODE_WIPE_COLOR)
  },
  {
    key: 'seam',
    get label() { return gcodeMarkerNames()[2]! },
    get ariaLabel() { return tr('editor.preview.toolpath.show.seam') },
    color: swatchColor(GCODE_MARKER_COLORS[2]!)
  }
]

/** A "show this" row: the thing's own colour, its name, and the switch (`ariaLabel` names it whole). */
function ShowRow({
  label,
  ariaLabel,
  color,
  checked,
  onChange
}: { label: string; ariaLabel: string; color: string; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
        <Box sx={{ width: 10, height: 10, borderRadius: '2px', flexShrink: 0, bgcolor: color }} />
        <Typography level="body-xs" textColor="neutral.300" noWrap>{label}</Typography>
      </Stack>
      <Switch
        size="sm"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        slotProps={{ input: { 'aria-label': ariaLabel } }}
      />
    </Stack>
  )
}

export interface GcodeToolpathPanelProps {
  stats: GcodeStats
  ranges: GcodeValueRanges
  plate: ThreeMfIndex['plates'][number] | null
  layerCount: number
  open: boolean
  onToggle: () => void
  viewMode: GcodeViewMode
  onViewModeChange: (mode: GcodeViewMode) => void
  showTravel: boolean
  onShowTravelChange: (show: boolean) => void
  markers: GcodeMarkerVisibility
  onMarkersChange: (markers: GcodeMarkerVisibility) => void
  /** Opens the all-plates statistics window. Omitted when the project has only one plate. */
  onShowAllPlates?: () => void
  /**
   * Extra space to leave below the panel, for whatever else is occupying the viewport's bottom.
   *
   * Today that is the toolpath-conflict banner, which is present only on a conflicting plate.
   */
  bottomReservePx?: number
  /** `cover` fills the mobile viewport; `overlay` floats over the desktop viewport. */
  presentation?: 'overlay' | 'cover'
}

export function GcodeToolpathPanel({
  stats,
  ranges,
  plate,
  layerCount,
  open,
  onToggle,
  viewMode,
  onViewModeChange,
  showTravel,
  onShowTravelChange,
  markers,
  onMarkersChange,
  onShowAllPlates,
  bottomReservePx = 0,
  presentation = 'overlay'
}: GcodeToolpathPanelProps) {
  const { tr } = useTr()
  const cover = presentation === 'cover'
  const overlayTop = VIEWPORT_INSET_PX
  const overlayBottomClearance = bottomReservePx > 0
    ? bottomReservePx
    : VIEW_CUBE_FOOTPRINT_PX + 8
  const authoritativeTotal = plate?.prediction ?? stats.headerTotalSeconds ?? stats.totalSeconds
  const scale = stats.totalSeconds > 0 && authoritativeTotal > 0 ? authoritativeTotal / stats.totalSeconds : 1
  const rows = stats.featureSeconds
    .map((seconds, role) => ({ role, seconds: seconds * scale }))
    .filter((row) => row.seconds >= 0.5)
    .sort((left, right) => right.seconds - left.seconds)
  const travelSeconds = stats.travelSeconds * scale
  const wipeSeconds = stats.wipeSeconds * scale
  const percentOf = (seconds: number) => authoritativeTotal > 0 ? `${Math.max(1, Math.round((seconds / authoritativeTotal) * 100))}%` : ''
  const usedFilaments = (plate?.filaments ?? []).filter((filament) => filament.usedGrams != null && filament.usedGrams > 0)

  const modeInfo = gcodeViewModeInfo(viewMode)
  // The Speed ramp depends on whether travel is on screen, because travel feedrates only join the
  // range while they are shown. Passing `showTravel` here is what keeps the legend's numbers equal
  // to the ones the geometry was painted with.
  const metricRange = modeInfo.metric ? gcodeMetricRange(ranges, modeInfo.metric, showTravel) : null
  const legendRows = metricRange ? rangeLegendRows(metricRange) : []

  if (!open && cover) return null

  if (!open) {
    return (
      <Tooltip title={tr('editor.preview.toolpath.legend-tooltip')}>
        <IconButton
          size="sm"
          variant="soft"
          onClick={onToggle}
          aria-label={tr('editor.preview.toolpath.show-legend')}
          sx={{ position: 'absolute', left: VIEWPORT_INSET_PX, top: overlayTop, zIndex: 1, bgcolor: 'rgba(13, 19, 34, 0.72)', backdropFilter: 'blur(2px)' }}
        >
          <QueryStatsRoundedIcon />
        </IconButton>
      </Tooltip>
    )
  }

  return (
    <Sheet
      variant={cover ? 'outlined' : 'soft'}
      sx={{
        position: 'absolute',
        inset: cover ? 0 : undefined,
        left: cover ? 0 : VIEWPORT_INSET_PX,
        // Align the legend with the viewport toolbar instead of leaving a stale toolbar-sized gap.
        top: cover ? 0 : overlayTop,
        // The view cube deliberately uses the tooltip layer so ordinary viewport chrome cannot
        // cover it. This is not ordinary chrome: the mobile legend replaces the whole viewport.
        zIndex: cover ? (theme) => theme.zIndex.tooltip + 1 : 1,
        px: 1.25,
        py: 1,
        borderRadius: cover ? 'inherit' : 'md',
        // The mobile cover must be genuinely opaque. Theme background surfaces use alpha in dark
        // mode, which recreated the faint toolpaths the cover is meant to replace.
        bgcolor: cover ? 'neutral.900' : 'rgba(13, 19, 34, 0.78)',
        backdropFilter: cover ? undefined : 'blur(2px)',
        width: cover ? '100%' : 'min(248px, calc(100% - 110px))',
        // The panel grows downward from its top inset. Subtract both that inset and the chrome at
        // the bottom so it cannot cover the view cube or a conflict banner stacked above it.
        maxHeight: cover ? '100%' : `calc(100% - ${overlayTop + overlayBottomClearance}px)`,
        minHeight: cover ? '100%' : undefined,
        overflow: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: 0.5
      }}
    >
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        onClick={cover ? undefined : onToggle}
        sx={{ cursor: cover ? 'default' : 'pointer', userSelect: 'none' }}
        aria-label={cover ? undefined : tr('editor.preview.toolpath.collapse-legend')}
      >
        <Typography level="title-sm" textColor="neutral.100">{tr('editor.preview.toolpath.title')}</Typography>
        {cover ? (
          <Tooltip title={tr('common.close')}>
            <IconButton size="sm" variant="plain" onClick={onToggle} aria-label={tr('editor.preview.toolpath.close-legend')}>
              <CloseRoundedIcon />
            </IconButton>
          </Tooltip>
        ) : (
          <Tooltip title={tr('editor.preview.toolpath.collapse')}>
            <IconButton size="sm" variant="plain" aria-label={tr('editor.preview.toolpath.hide-legend')}>
              <ExpandLessRoundedIcon />
            </IconButton>
          </Tooltip>
        )}
      </Stack>

      <Select
        size="sm"
        value={viewMode}
        // Joy fires onChange(null) spuriously in some flows; only a real mode is a user pick.
        onChange={(_event, value) => { if (value) onViewModeChange(value) }}
        slotProps={{ button: { 'aria-label': tr('editor.preview.toolpath.color-by') } }}
      >
        {GCODE_VIEW_MODES.map((entry) => (
          <Option key={entry.mode} value={entry.mode}>{entry.label}</Option>
        ))}
      </Select>

      {modeInfo.metric ? (
        <>
          <Typography level="body-xs" textColor="neutral.400">{modeInfo.legendTitle}</Typography>
          {legendRows.length > 0 ? legendRows.map((row) => (
            <LegendRow
              key={`${row.color}-${row.value}`}
              color={swatchColor(row.color)}
              label={row.value.toFixed(modeInfo.decimals)}
            />
          )) : (
            <Typography level="body-xs" textColor="neutral.400">{tr('editor.preview.toolpath.not-recorded')}</Typography>
          )}
        </>
      ) : (
        rows.length > 0 ? (
          <>
            {rows.map((row) => (
              <LegendRow
                key={row.role}
                color={swatchColor(GCODE_FEATURE_COLORS[row.role] ?? 0x888888)}
                label={gcodeFeatureLabel(row.role)}
                value={`${formatDurationSeconds(Math.max(1, Math.round(row.seconds)), currentDisplayLocale())} · ${percentOf(row.seconds)}`}
              />
            ))}
            {travelSeconds >= 0.5 && (
              <LegendRow
                color={swatchColor(GCODE_TRAVEL_COLORS[0]!)}
                label={tr('editor.preview.toolpath.travel')}
                value={`${formatDurationSeconds(Math.max(1, Math.round(travelSeconds)), currentDisplayLocale())} · ${percentOf(travelSeconds)}`}
              />
            )}
            {wipeSeconds >= 0.5 && (
              <LegendRow
                color={swatchColor(GCODE_WIPE_COLOR)}
                label={tr('editor.preview.toolpath.wipe')}
                value={`${formatDurationSeconds(Math.max(1, Math.round(wipeSeconds)), currentDisplayLocale())} · ${percentOf(wipeSeconds)}`}
              />
            )}
          </>
        ) : null
      )}

      <Divider sx={{ my: 0.25 }} />
      <Typography level="body-xs" textColor="neutral.400">{tr('editor.preview.toolpath.show-heading')}</Typography>
      <ShowRow
        label={tr('editor.preview.toolpath.travel')}
        ariaLabel={tr('editor.preview.toolpath.show.travel')}
        color={swatchColor(GCODE_TRAVEL_COLORS[0]!)}
        checked={showTravel}
        onChange={onShowTravelChange}
      />
      {MARKER_TOGGLES.map(({ key, label, ariaLabel, color }) => (
        <ShowRow
          key={key}
          label={label}
          ariaLabel={ariaLabel}
          color={color}
          checked={markers[key] ?? false}
          onChange={(next) => onMarkersChange({ ...markers, [key]: next })}
        />
      ))}

      <Divider sx={{ my: 0.25 }} />
      <Stack direction="row" justifyContent="space-between" spacing={1}>
        <Typography level="body-xs" textColor="neutral.300">{tr('editor.preview.toolpath.total-time')}</Typography>
        <Typography level="body-xs" fontWeight="lg" textColor="neutral.100">
          {formatDurationSeconds(Math.round(authoritativeTotal), currentDisplayLocale())}
        </Typography>
      </Stack>
      <Stack direction="row" justifyContent="space-between" spacing={1}>
        <Typography level="body-xs" textColor="neutral.300">{tr('editor.preview.toolpath.layers')}</Typography>
        <Typography level="body-xs" textColor="neutral.100">{layerCount} · {stats.maxZ.toFixed(1)} mm</Typography>
      </Stack>
      {(plate?.weight != null || stats.filamentMm > 0) && (
        <Stack direction="row" justifyContent="space-between" spacing={1}>
          <Typography level="body-xs" textColor="neutral.300">{tr('editor.preview.toolpath.filament')}</Typography>
          <Typography level="body-xs" textColor="neutral.100">
            {plate?.weight != null ? formatGrams(plate.weight, currentDisplayLocale(), { fractionDigits: 1 }) : ''}
            {plate?.weight != null && stats.filamentMm > 0 ? ' · ' : ''}
            {stats.filamentMm > 0 ? `${(stats.filamentMm / 1000).toFixed(2)} m` : ''}
          </Typography>
        </Stack>
      )}
      {usedFilaments.length > 1 && usedFilaments.map((filament) => (
        <Stack key={filament.id} direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
            <Box sx={{ width: 10, height: 10, borderRadius: '2px', flexShrink: 0, bgcolor: filament.color || 'neutral.softBg', border: '1px solid rgba(255,255,255,0.18)' }} />
            <Typography level="body-xs" textColor="neutral.300" noWrap>
              {filament.filamentName ?? filament.filamentType ?? tr('editor.preview.toolpath.filament-number', { id: filament.id })}
            </Typography>
          </Stack>
          <Typography level="body-xs" textColor="neutral.100">{formatGrams(filament.usedGrams!, currentDisplayLocale(), { fractionDigits: 1 })}</Typography>
        </Stack>
      ))}
      {onShowAllPlates && (
        <Button size="sm" variant="soft" onClick={onShowAllPlates} sx={{ mt: 0.5 }}>
          {tr('editor.preview.toolpath.all-plates')}
        </Button>
      )}
    </Sheet>
  )
}

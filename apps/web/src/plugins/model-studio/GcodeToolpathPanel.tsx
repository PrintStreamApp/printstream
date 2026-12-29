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
import { useMemo, useState } from 'react'
import { formatNozzleDiameterLabel, type ThreeMfIndex } from '@printstream/shared'
import { gcodeMetricRange, type GcodeHiddenLines, type GcodeMarkerVisibility } from './lib/gcodePreview'
import type { GcodeStats, GcodeValueRanges } from './lib/gcodeParse'
import { GCODE_FEATURE_COLORS } from './lib/gcodeFeatureRoles'
import { gcodeFeatureLabel } from './lib/gcodeFeatureLabels'
import { GCODE_FEATURE_ROLES } from './lib/gcodeFeatureRoles'
import { gcodeUsage, type GcodeFilamentUsage } from './lib/gcodeUsage'
import { gcodeNozzleLabel } from './lib/gcodeNozzleLabel'
import { formatLayerTime } from './lib/gcodeLayerTime'
import { DetailLine, LegendRow, LegendTable, type LegendRowToggle, type LegendTableRow } from './GcodeLegendRows'
import {
  availableGcodeViewModes,
  gcodeObjectColor,
  gcodeViewModeInfo,
  rangeLegendRows,
  GCODE_MARKER_COLORS,
  gcodeMarkerNames,
  GCODE_TRAVEL_COLORS,
  GCODE_RANGE_OUT_OF_RANGE_COLOR,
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

/** A length of filament as the legend shows it. */
function formatMeters(mm: number): string {
  return `${(mm / 1000).toFixed(2)} m`
}

/** A weight as the legend shows it, or a dash when the file gives no way to tell. */
function formatWeight(grams: number | null): string {
  return grams == null ? '-' : formatGrams(grams, currentDisplayLocale(), { fractionDigits: 1 })
}

/** A fraction of the print time as a percentage with one decimal, or "<0.1%", as BambuStudio writes it. */
function formatShare(fraction: number): string {
  const percent = new Intl.NumberFormat(currentDisplayLocale(), { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return fraction > 0.001 ? percent.format(fraction) : `<${percent.format(0.001)}`
}

/** A share of the print time as the legend shows it; anything under a second still reads as one. */
function formatSeconds(seconds: number): string {
  return formatDurationSeconds(Math.max(1, Math.round(seconds)), currentDisplayLocale())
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
  /** What is switched off in the legend; filaments apply to the Filament view only, as in BambuStudio. */
  hidden: Required<GcodeHiddenLines>
  onHiddenChange: (hidden: Required<GcodeHiddenLines>) => void
  /** The plate's material cost, written out with its currency; null when no filament has a price. */
  cost?: string | null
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
  hidden,
  onHiddenChange,
  cost = null,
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
  // Length, weight and time per line type, material and nozzle are one click away, not always on
  // screen: the compact rows are what fits beside a print on a phone.
  const [details, setDetails] = useState(false)
  const usage = useMemo(() => gcodeUsage(stats, plate), [stats, plate])
  const authoritativeTotal = usage.totalSeconds
  const rows = usage.features
  const { travelSeconds, wipeSeconds } = usage
  const percentOf = (seconds: number) => authoritativeTotal > 0 ? formatShare(seconds / authoritativeTotal) : ''
  const plateFilament = (id: number) => plate?.filaments.find((filament) => filament.id === id)
  const filamentGrams = (filament: GcodeFilamentUsage, mm = filament.totalMm) =>
    filament.gramsPerMm == null ? null : mm * filament.gramsPerMm
  /** A filament's share of the print time and its weight, e.g. "12m · 4.1 g". */
  const filamentUse = (filament: GcodeFilamentUsage) => {
    const amount = filament.gramsPerMm == null ? formatMeters(filament.totalMm) : formatWeight(filamentGrams(filament))
    return filament.seconds >= 0.5 ? `${formatSeconds(filament.seconds)} · ${amount}` : amount
  }
  const filamentLabel = (filament: GcodeFilamentUsage) => {
    const known = plateFilament(filament.id)
    return known?.filamentName ?? known?.filamentType ?? tr('editor.preview.toolpath.filament-number', { id: filament.id })
  }
  const filamentColor = (filament: GcodeFilamentUsage) => plateFilament(filament.id)?.color || null
  /** The nozzle a filament prints with and its size, e.g. "Hotend 2 · 0.4 mm"; null on a printer with one. */
  const filamentNozzle = (filament: GcodeFilamentUsage) => {
    const name = gcodeNozzleLabel(stats.nozzleLayout, filament.nozzle)
    if (!name) return null
    return [name, formatNozzleDiameterLabel(plateFilament(filament.id)?.nozzleDiameter)].filter(Boolean).join(' · ')
  }
  /** A part of a filament's use as "1.20 m · 3.6 g", or the length alone when its weight is unknown. */
  const lengthAndWeight = (filament: GcodeFilamentUsage, mm: number) =>
    filament.gramsPerMm == null ? formatMeters(mm) : `${formatMeters(mm)} · ${formatWeight(filamentGrams(filament, mm))}`
  const usedFilaments = usage.filaments

  /** The switch of one line type or filament: a row of the legend turns its own lines off and on. */
  const lineToggle = (kind: keyof GcodeHiddenLines, value: number): LegendRowToggle => ({
    hidden: hidden[kind].has(value),
    onToggle: () => {
      const next = new Set(hidden[kind])
      if (!next.delete(value)) next.add(value)
      onHiddenChange({ ...hidden, [kind]: next })
    }
  })
  const travelToggle: LegendRowToggle = { hidden: !showTravel, onToggle: () => onShowTravelChange(!showTravel) }
  const wipeToggle: LegendRowToggle = { hidden: !markers.wipe, onToggle: () => onMarkersChange({ ...markers, wipe: !markers.wipe }) }
  const hiddenHere = viewMode === 'filament' ? hidden.filaments : hidden.features

  const modeInfo = gcodeViewModeInfo(viewMode)
  const viewModes = availableGcodeViewModes({
    objectCount: stats.objectLabelIds.length,
    auxFanSpeed: ranges.auxFanSpeed,
    layerTime: ranges.layerTime
  })
  const hasDetails = viewMode === 'feature' || viewMode === 'filament'
  const showDetails = details && hasDetails
  // What the print spends that no drawn line accounts for. Listed only in the details, where they
  // make the Time column add up to the total and the Length and Weight columns to the plate's.
  const untracedSwatch = swatchColor(GCODE_RANGE_OUT_OF_RANGE_COLOR)
  const untracedRows: LegendTableRow[] = []
  if (usage.purgeSeconds >= 0.5 || usage.purgedMm > 0) {
    untracedRows.push({
      key: 'purged', color: swatchColor(GCODE_FEATURE_COLORS[GCODE_FEATURE_ROLES.flush]!), label: tr('editor.preview.toolpath.usage.purged'),
      values: [
        usage.purgeSeconds >= 0.5 ? formatSeconds(usage.purgeSeconds) : null,
        usage.purgedMm > 0 ? formatMeters(usage.purgedMm) : null,
        usage.purgedMm > 0 ? formatWeight(usage.purgedGrams) : null
      ]
    })
  }
  const timeOnlyRows: Array<[key: string, label: string, seconds: number]> = [
    ['retraction', tr('calibration.kind.retraction'), usage.retractSeconds],
    ['changes', tr('library.plates.filament-changes'), usage.changeSeconds],
    ['prepare', tr('library.slice.prepare-time'), usage.prepareSeconds]
  ]
  for (const [key, label, seconds] of timeOnlyRows) {
    if (seconds >= 0.5) untracedRows.push({ key, color: untracedSwatch, label, values: [formatSeconds(seconds), null, null] })
  }
  const tableColumns = [
    tr('editor.dialogs.all-plates.time'),
    tr('editor.dialogs.all-plates.length'),
    tr('editor.dialogs.all-plates.weight')
  ]
  /** The sliced object's name; only its number is in the G-code. */
  const objectName = (labelId: number, index: number) =>
    plate?.objects.find((object) => object.identifyIds.includes(labelId))?.name || tr('editor.preview.toolpath.object-number', { number: index + 1 })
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
        // The details table needs room for three figures beside each name.
        width: cover ? '100%' : `min(${showDetails ? 330 : 248}px, calc(100% - 110px))`,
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
        {viewModes.map((entry) => (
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
              label={modeInfo.seconds ? formatLayerTime(row.value, currentDisplayLocale()) : row.value.toFixed(modeInfo.decimals)}
            />
          )) : (
            <Typography level="body-xs" textColor="neutral.400">{tr('editor.preview.toolpath.not-recorded')}</Typography>
          )}
        </>
      ) : viewMode === 'filament' ? (
        <>
          {usedFilaments.map((filament) => {
            const nozzle = filamentNozzle(filament)
            return (
              <Stack key={filament.id} spacing={0.25}>
                <LegendRow
                  color={filamentColor(filament) ?? swatchColor(GCODE_RANGE_OUT_OF_RANGE_COLOR)}
                  label={filamentLabel(filament)}
                  value={filamentUse(filament)}
                  // A lone filament is the whole print: switching it off would only empty the view.
                  toggle={usedFilaments.length > 1 ? lineToggle('filaments', filament.id - 1) : undefined}
                />
                {showDetails && (
                  <>
                    {nozzle && <DetailLine label={tr('printer.controls.nozzle')} value={nozzle} />}
                    {filament.modelMm > 0 && <DetailLine label={tr('editor.dialogs.project-files.model')} value={lengthAndWeight(filament, filament.modelMm)} />}
                    {filament.supportMm > 0 && <DetailLine label={gcodeFeatureLabel(GCODE_FEATURE_ROLES.support)} value={lengthAndWeight(filament, filament.supportMm)} />}
                    {filament.towerMm > 0 && <DetailLine label={gcodeFeatureLabel(GCODE_FEATURE_ROLES.primeTower)} value={lengthAndWeight(filament, filament.towerMm)} />}
                    {filament.purgedMm > 0 && <DetailLine label={tr('editor.preview.toolpath.usage.purged')} value={lengthAndWeight(filament, filament.purgedMm)} />}
                    <DetailLine label={tr('editor.dialogs.all-plates.total')} value={lengthAndWeight(filament, filament.totalMm)} />
                  </>
                )}
              </Stack>
            )
          })}
          {showDetails && usage.nozzles.length > 0 && (
            <>
              <Typography level="body-xs" textColor="neutral.400" sx={{ mt: 0.25 }}>{tr('editor.preview.toolpath.by-nozzle')}</Typography>
              {usage.nozzles.map((nozzle) => (
                <DetailLine
                  key={nozzle.nozzle}
                  label={gcodeNozzleLabel(stats.nozzleLayout, nozzle.nozzle) ?? String(nozzle.nozzle)}
                  value={`${formatSeconds(nozzle.seconds)} · ${nozzle.grams == null ? formatMeters(nozzle.mm) : formatWeight(nozzle.grams)}`}
                />
              ))}
            </>
          )}
          {showDetails && stats.filamentChanges > 0 && (
            <Stack direction="row" justifyContent="space-between" spacing={1}>
              <Typography level="body-xs" textColor="neutral.300">{tr('library.plates.filament-changes')}</Typography>
              <Typography level="body-xs" textColor="neutral.100">{stats.filamentChanges}</Typography>
            </Stack>
          )}
        </>
      ) : viewMode === 'object' ? (
        stats.objectLabelIds.map((labelId, index) => (
          <LegendRow key={labelId} color={swatchColor(gcodeObjectColor(index, stats.objectLabelIds.length))} label={objectName(labelId, index)} />
        ))
      ) : (
        rows.length > 0 && showDetails ? (
          <LegendTable
            columns={tableColumns}
            rows={[
              ...rows.map((row) => ({
                key: row.role,
                color: swatchColor(GCODE_FEATURE_COLORS[row.role] ?? 0x888888),
                label: gcodeFeatureLabel(row.role),
                values: [formatSeconds(row.seconds), formatMeters(row.mm), formatWeight(row.grams)],
                toggle: lineToggle('features', row.role)
              })),
              // Travel and wipes use no filament, so only their time is filled in.
              ...(travelSeconds >= 0.5 ? [{
                key: 'travel', color: swatchColor(GCODE_TRAVEL_COLORS[0]!), label: tr('editor.preview.toolpath.travel'),
                values: [formatSeconds(travelSeconds), null, null], toggle: travelToggle
              }] : []),
              ...(wipeSeconds >= 0.5 ? [{
                key: 'wipe', color: swatchColor(GCODE_WIPE_COLOR), label: tr('editor.preview.toolpath.wipe'),
                values: [formatSeconds(wipeSeconds), null, null], toggle: wipeToggle
              }] : []),
              ...untracedRows
            ]}
          />
        ) : rows.length > 0 ? (
          <>
            {rows.map((row) => (
              <LegendRow
                key={row.role}
                color={swatchColor(GCODE_FEATURE_COLORS[row.role] ?? 0x888888)}
                label={gcodeFeatureLabel(row.role)}
                value={`${formatSeconds(row.seconds)} · ${percentOf(row.seconds)}`}
                toggle={lineToggle('features', row.role)}
              />
            ))}
            {travelSeconds >= 0.5 && (
              <LegendRow
                color={swatchColor(GCODE_TRAVEL_COLORS[0]!)}
                label={tr('editor.preview.toolpath.travel')}
                value={`${formatSeconds(travelSeconds)} · ${percentOf(travelSeconds)}`}
                toggle={travelToggle}
              />
            )}
            {wipeSeconds >= 0.5 && (
              <LegendRow
                color={swatchColor(GCODE_WIPE_COLOR)}
                label={tr('editor.preview.toolpath.wipe')}
                value={`${formatSeconds(wipeSeconds)} · ${percentOf(wipeSeconds)}`}
                toggle={wipeToggle}
              />
            )}
          </>
        ) : null
      )}
      {(hasDetails || hiddenHere.size > 0) && (
        // The panel is a column that shrinks its rows before it scrolls, and a button gives way first.
        <Stack direction="row" justifyContent="space-between" spacing={1} sx={{ flexShrink: 0 }}>
          {hasDetails && (
            <Button
              size="sm"
              variant="plain"
              color="neutral"
              onClick={() => setDetails(!details)}
              aria-expanded={showDetails}
              sx={{ minHeight: 0, px: 0.5, py: 0.25, fontSize: 'xs' }}
            >
              {showDetails ? tr('editor.preview.toolpath.less') : tr('editor.dialogs.project-files.details')}
            </Button>
          )}
          {/* In every view, because a line type hidden here stays hidden in the Speed view and the rest. */}
          {hiddenHere.size > 0 && (
            <Button
              size="sm"
              variant="soft"
              color="neutral"
              onClick={() => onHiddenChange({ features: new Set(), filaments: new Set() })}
              sx={{ minHeight: 0, px: 0.75, py: 0.25, fontSize: 'xs' }}
            >
              {tr('editor.preview.toolpath.line.show-all')}
            </Button>
          )}
        </Stack>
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
      {cost && (
        <Stack direction="row" justifyContent="space-between" spacing={1}>
          <Typography level="body-xs" textColor="neutral.300">{tr('editor.dialogs.all-plates.cost')}</Typography>
          <Typography level="body-xs" textColor="neutral.100">{cost}</Typography>
        </Stack>
      )}
      {usedFilaments.length > 1 && viewMode !== 'filament' && usedFilaments.map((filament) => (
        <Stack key={filament.id} direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
            <Box sx={{ width: 10, height: 10, borderRadius: '2px', flexShrink: 0, bgcolor: filamentColor(filament) ?? 'neutral.softBg', border: '1px solid rgba(255,255,255,0.18)' }} />
            <Typography level="body-xs" textColor="neutral.300" noWrap>
              {filamentLabel(filament)}
            </Typography>
          </Stack>
          <Typography level="body-xs" textColor="neutral.100" sx={{ whiteSpace: 'nowrap' }}>{filamentUse(filament)}</Typography>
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

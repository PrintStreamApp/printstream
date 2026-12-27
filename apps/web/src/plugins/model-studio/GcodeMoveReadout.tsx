/**
 * What the G-code preview's move slider rests on: where the toolhead is, what it is printing and
 * how, and how long the layer takes.
 *
 * Shown on demand from the Moves strip, never by default: on a phone the viewport is the whole
 * screen and this covers a corner of it. It is BambuStudio's readout beside its move slider
 * (`BaseRenderer.cpp:4360-4600`), with the nozzle and material it added in 2.9.2 for printers that
 * have several.
 *
 * Presentational only. `PreviewView` asks the built preview for the move (`moveAt`) and scales the
 * layer time; the nozzle is named by `lib/gcodeNozzleLabel.ts`, the same way the legend names it.
 */
import { Box, Sheet, Typography } from '@mui/joy'
import type { SxProps } from '@mui/joy/styles/types'
import { Fragment } from 'react'
import type { GcodeMoveInfo } from './lib/gcodePreview'
import { gcodeFeatureLabel } from './lib/gcodeFeatureLabels'
import { gcodeNozzleLabel } from './lib/gcodeNozzleLabel'
import type { GcodeNozzleLayout } from './lib/gcodeNozzles'
import { formatLayerTime } from './lib/gcodeLayerTime'
import { formatDurationSeconds } from '../../lib/time'
import { currentDisplayLocale, useTr } from '../../localization/i18n'

export interface GcodeMoveReadoutProps {
  move: GcodeMoveInfo
  nozzleLayout: GcodeNozzleLayout
  /** Names a 0-based project filament, or null when the plate prints with one material and one nozzle. */
  materialLabel: ((filament: number) => string) | null
  /** The layer's share of the print time in seconds, or null when the file gives no way to time it. */
  layerSeconds: number | null
  /** Print time up to the end of this layer in seconds, start routine included, or null when unknown. */
  elapsedSeconds: number | null
  sx?: SxProps
}

export function GcodeMoveReadout({ move, nozzleLayout, materialLabel, layerSeconds, elapsedSeconds, sx }: GcodeMoveReadoutProps) {
  const { tr } = useTr()
  const nozzle = gcodeNozzleLabel(nozzleLayout, move.nozzle)

  let lineType = tr('editor.preview.toolpath.wipe')
  if (move.kind === 'travel') lineType = tr('editor.preview.toolpath.travel')
  else if (move.kind === 'extrusion' && move.role != null) lineType = gcodeFeatureLabel(move.role)

  // Only the rows that apply: a travel has no width, a single-nozzle printer no nozzle to name.
  const rows: Array<[label: string, value: string]> = [[tr('editor.preview.move.line-type'), lineType]]
  if (move.layerHeight != null) rows.push([tr('editor.preview.toolpath.mode.layer-height'), `${move.layerHeight.toFixed(2)} mm`])
  if (move.width != null) rows.push([tr('editor.preview.toolpath.mode.line-width'), `${move.width.toFixed(2)} mm`])
  if (move.speed != null && move.speed > 0) rows.push([tr('editor.preview.toolpath.mode.speed'), `${Math.round(move.speed)} mm/s`])
  if (move.flow != null && move.flow > 0) rows.push([tr('editor.preview.toolpath.mode.flow'), `${move.flow.toFixed(1)} mm³/s`])
  if (nozzle) rows.push([tr('printer.controls.nozzle'), nozzle])
  if (materialLabel && move.filament != null) rows.push([tr('editor.dialogs.all-plates.material'), materialLabel(move.filament)])
  if (layerSeconds != null && layerSeconds > 0) rows.push([tr('editor.preview.toolpath.mode.layer-time'), formatLayerTime(layerSeconds, currentDisplayLocale())])
  if (elapsedSeconds != null && elapsedSeconds > 0) rows.push([tr('editor.preview.move.elapsed'), formatDurationSeconds(Math.round(elapsedSeconds), currentDisplayLocale())])

  return (
    <Sheet
      variant="soft"
      aria-label={tr('editor.preview.move.position')}
      sx={{
        px: 1,
        py: 0.75,
        borderRadius: 'md',
        bgcolor: 'rgba(13, 19, 34, 0.78)',
        backdropFilter: 'blur(2px)',
        // Never wider than a phone's viewport leaves beside its own edges.
        width: 'min(208px, calc(100% - 24px))',
        pointerEvents: 'none',
        ...sx
      }}
    >
      {/* Tabular figures so the digits do not shuffle sideways while the slider is dragged. */}
      <Typography level="body-xs" textColor="neutral.100" sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
        X {move.x.toFixed(2)} · Y {move.y.toFixed(2)} · Z {move.z.toFixed(2)}
      </Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 1, mt: 0.25 }}>
        {rows.map(([label, value]) => (
          <Fragment key={label}>
            <Typography level="body-xs" textColor="neutral.400" noWrap>{label}</Typography>
            <Typography level="body-xs" textColor="neutral.100" textAlign="right" noWrap sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {value}
            </Typography>
          </Fragment>
        ))}
      </Box>
    </Sheet>
  )
}

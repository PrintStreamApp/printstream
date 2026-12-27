/**
 * G-code layer scrubber with the plate's baked filament-change and pause markers.
 * Event marks sit beside, rather than on top of, the Slider rail so they stay visible beneath the
 * thumb and remain independently focusable/clickable.
 *
 * The lower handle is a second slider laid over the first, not a two-value slider: a two-value one
 * gives a press on the rail to whichever handle is nearer, so a tap low on the rail would cut away
 * the bottom of the print where it used to jump to that layer. Here the rail always moves the top
 * layer, and only the lower handle itself moves the bottom.
 */
import React from 'react'
import { Box, Slider, Tooltip } from '@mui/joy'
import type { GcodeLayerEventMarker } from './lib/gcodeLayerEvents'
import { useTr } from '../../localization/i18n'

/** Pointer target around each compact marker glyph. */
export const GCODE_LAYER_EVENT_HIT_SIZE_PX = 28
/** Keeps a slider's thumb inside its rail slot at both endpoint values. */
export const GCODE_SLIDER_END_INSET_PX = 8
/** Joy's small slider keeps this minimum cross-axis size for an accessible touch target. */
export const GCODE_SLIDER_TOUCH_TARGET_SIZE_PX = 42

export interface GcodeLayerSliderProps {
  layerCount: number
  value: number
  markers: readonly GcodeLayerEventMarker[]
  onChange: (layer: number) => void
  /** The lowest layer shown, or null to leave its handle out (a single layer has no range). */
  bottomValue?: number | null
  onBottomChange?: (layer: number) => void
  orientation?: 'horizontal' | 'vertical'
}

export function GcodeLayerSlider({ layerCount, value, markers, onChange, bottomValue = null, onBottomChange, orientation = 'vertical' }: GcodeLayerSliderProps) {
  const { tr } = useTr()
  const maxLayer = Math.max(0, layerCount - 1)
  const horizontal = orientation === 'horizontal'
  return (
    <Box sx={{
      position: 'relative',
      flex: 1,
      minWidth: horizontal ? 72 : undefined,
      minHeight: horizontal ? GCODE_SLIDER_TOUCH_TARGET_SIZE_PX : 120,
      width: horizontal ? 'auto' : GCODE_SLIDER_TOUCH_TARGET_SIZE_PX,
      mx: horizontal ? `${GCODE_SLIDER_END_INSET_PX}px` : undefined,
      my: horizontal ? undefined : `${GCODE_SLIDER_END_INSET_PX}px`,
      alignSelf: 'center',
      overflow: 'visible'
    }}>
      <Slider
        orientation={orientation}
        size="sm"
        min={0}
        max={maxLayer}
        value={value}
        onChange={(_event, next) => onChange(typeof next === 'number' ? next : next[0] ?? 0)}
        aria-label={tr('editor.preview.layer-slider.label')}
        sx={{ position: 'absolute', inset: 0 }}
      />
      {bottomValue != null && onBottomChange && (
        <Slider
          orientation={orientation}
          size="sm"
          color="neutral"
          min={0}
          max={maxLayer}
          value={Math.min(bottomValue, value)}
          onChange={(_event, next) => onBottomChange(Math.min(value, typeof next === 'number' ? next : next[0] ?? 0))}
          aria-label={tr('editor.preview.layer-slider.lowest-label')}
          sx={{
            position: 'absolute',
            inset: 0,
            // Only the handle takes the pointer; a press anywhere else reaches the slider beneath.
            pointerEvents: 'none',
            '--Slider-railBackground': 'transparent',
            // The stretch below the handle is not shown, so it covers the other slider's fill.
            '--Slider-trackBackground': 'var(--joy-palette-neutral-600)',
            '& .MuiSlider-thumb': { pointerEvents: 'auto' },
            // Where both handles meet at the top, this is the only one that can still move.
            zIndex: value > maxLayer / 2 ? 1 : 0
          }}
        />
      )}
      {markers.map((marker) => {
        const position = maxLayer === 0 ? 0 : (marker.layer / maxLayer) * 100
        const at = { layer: marker.layer + 1, z: Number(marker.z.toFixed(2)) }
        const changeLabel = marker.filamentChanges.length === 1
          ? marker.filamentChanges[0]!.filamentId == null
            ? tr('editor.preview.layer-slider.filament-change', at)
            : tr('editor.preview.layer-slider.filament-change-to', { ...at, material: marker.filamentChanges[0]!.filamentId })
          : tr('editor.preview.layer-slider.filament-changes', { ...at, count: marker.filamentChanges.length })
        const pauseLabel = marker.pauseCount === 1
          ? tr('editor.preview.layer-slider.pause', at)
          : tr('editor.preview.layer-slider.pauses', { ...at, count: marker.pauseCount })
        return (
          <Box key={marker.layer}>
            {marker.filamentChanges.length > 0 && (
              <Tooltip title={changeLabel} placement="left">
                <Box
                  component="button"
                  type="button"
                  aria-label={changeLabel}
                  onClick={() => onChange(marker.layer)}
                  sx={{
                    position: 'absolute',
                    zIndex: 2,
                    left: horizontal ? `${position}%` : '50%',
                    bottom: horizontal ? undefined : `${position}%`,
                    top: horizontal ? '50%' : undefined,
                    width: GCODE_LAYER_EVENT_HIT_SIZE_PX,
                    height: GCODE_LAYER_EVENT_HIT_SIZE_PX,
                    p: 0,
                    appearance: 'none',
                    border: 0,
                    borderRadius: 'sm',
                    bgcolor: 'transparent',
                    cursor: 'pointer',
                    transform: horizontal ? 'translate(-50%, -24px)' : 'translate(-28px, 50%)',
                    '&::before': {
                      content: '""',
                      position: 'absolute',
                      inset: '9.5px',
                      border: '1px solid rgba(255,255,255,0.8)',
                      borderRadius: '2px',
                      bgcolor: marker.filamentChanges.at(-1)?.color || 'primary.400',
                      boxShadow: 'sm',
                      transform: 'rotate(45deg)'
                    },
                    '&:focus-visible': {
                      outline: '2px solid var(--joy-palette-focusVisible)',
                      outlineOffset: 1
                    }
                  }}
                />
              </Tooltip>
            )}
            {marker.pauseCount > 0 && (
              <Tooltip title={pauseLabel} placement="right">
                <Box
                  component="button"
                  type="button"
                  aria-label={pauseLabel}
                  onClick={() => onChange(marker.layer)}
                  sx={{
                    position: 'absolute',
                    zIndex: 2,
                    left: horizontal ? `${position}%` : '50%',
                    bottom: horizontal ? undefined : `${position}%`,
                    top: horizontal ? '50%' : undefined,
                    width: GCODE_LAYER_EVENT_HIT_SIZE_PX,
                    height: GCODE_LAYER_EVENT_HIT_SIZE_PX,
                    p: 0,
                    appearance: 'none',
                    border: 0,
                    borderRadius: 'sm',
                    bgcolor: 'transparent',
                    cursor: 'pointer',
                    transform: horizontal ? 'translate(-50%, -4px)' : 'translate(0, 50%)',
                    '&::before': {
                      content: '""',
                      position: 'absolute',
                      left: 8,
                      right: 8,
                      top: 12.5,
                      height: 3,
                      borderRadius: '2px',
                      bgcolor: 'warning.400',
                      boxShadow: '0 0 0 1px rgba(0,0,0,0.45)'
                    },
                    '&:focus-visible': {
                      outline: '2px solid var(--joy-palette-focusVisible)',
                      outlineOffset: 1
                    }
                  }}
                />
              </Tooltip>
            )}
          </Box>
        )
      })}
    </Box>
  )
}

/**
 * Floating control panel for the brim ear tool, with BambuStudio's controls: the size of a new ear,
 * what automatic placement looks for, and the warning that ears only print with the right Brim type.
 * Presentational only; the state is `useEditorBrimEarTool`'s.
 */
import { Alert, Button, Chip, Link, Slider, Stack, Typography } from '@mui/joy'
import WarningRoundedIcon from '@mui/icons-material/WarningRounded'
import { HelperText } from '../../components/HelperText'
import { EditorToolPanelFrame } from './EditorToolPanelFrame'
import { useTr } from '../../localization/i18n'
import { MAX_HEAD_DIAMETER_MM, MIN_HEAD_DIAMETER_MM, paintedBrimTypeLabel } from './lib/brimEarSettings'
import type { EditorBrimEarTool } from './useEditorBrimEarTool'

export interface BrimEarsPanelProps {
  tool: EditorBrimEarTool
  /** Whether the selection can have ears at all. */
  paintTargetIsObject: boolean
  onClear: () => void
  onDone: () => void
}

export function BrimEarsPanel({ tool, paintTargetIsObject, onClear, onDone }: BrimEarsPanelProps) {
  const { tr } = useTr()
  const option = paintedBrimTypeLabel()
  return (
    <EditorToolPanelFrame
      title={tr('editor.tools.brim-ears')}
      width={300}
      gap={0.75}
    >
      {!paintTargetIsObject ? (
        <Typography level="body-xs" textColor="text.tertiary">
          {tr('editor.brim-ears.select-model')}
        </Typography>
      ) : (
        <>
          {tool.willNotPrint && (
            <Alert color="warning" variant="soft" size="sm" startDecorator={<WarningRoundedIcon />} sx={{ alignItems: 'flex-start' }}>
              <Stack spacing={0.5}>
                <Typography level="body-xs" color="warning">{tr('editor.brim-ears.will-not-print', { option })}</Typography>
                <Link component="button" type="button" level="body-xs" onClick={tool.setPaintedBrimType} sx={{ textAlign: 'start' }}>
                  {tr('editor.brim-ears.set-brim-type', { option })}
                </Link>
              </Stack>
            </Alert>
          )}
          <PanelSlider
            label={tr('editor.brim-ears.head-diameter')} unit=" mm"
            min={MIN_HEAD_DIAMETER_MM} max={MAX_HEAD_DIAMETER_MM} step={0.5}
            value={tool.headDiameter} onChange={tool.setHeadDiameter}
          />
          <HelperText>{tr('editor.brim-ears.place-hint')}</HelperText>
          <PanelSlider
            label={tr('editor.brim-ears.max-angle')} unit={'\u00b0'}
            min={0} max={180} step={1}
            value={tool.maxAngle} onChange={tool.setMaxAngle}
          />
          <PanelSlider
            label={tr('editor.brim-ears.detection-radius')} unit=" mm"
            min={0} max={tool.maxDetectionRadius} step={0.1}
            value={tool.detectionRadius} onChange={tool.setDetectionRadius}
          />
          <Button size="sm" variant="soft" onClick={tool.generateEars}>{tr('editor.brim-ears.auto-generate')}</Button>
          <Stack direction="row" spacing={0.75} justifyContent="space-between">
            <Button size="sm" variant="plain" color="danger" onClick={onClear}>
              {tr('editor.paint.clear-all')}
            </Button>
            <Button size="sm" onClick={onDone}>{tr('common.done')}</Button>
          </Stack>
        </>
      )}
    </EditorToolPanelFrame>
  )
}

interface PanelSliderProps {
  label: string
  unit: string
  min: number
  max: number
  step: number
  value: number
  onChange: (value: number) => void
}

/** One labelled slider with its value. */
function PanelSlider({ label, unit, min, max, step, value, onChange }: PanelSliderProps) {
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <Typography level="body-xs" textColor="text.tertiary" sx={{ width: 100, flexShrink: 0 }}>{label}</Typography>
      <Slider
        size="sm" min={min} max={max} step={step} value={value}
        onChange={(_event, next) => onChange(next as number)}
        aria-label={label}
        sx={{ flex: 1, minWidth: 0 }}
      />
      <Chip size="sm" variant="soft" color="neutral">{value}{unit}</Chip>
    </Stack>
  )
}

/**
 * Floating controls for simplifying one volume.
 *
 * Mirrors BambuStudio's two mutually-exclusive modes and five detail stops. The triangle count is
 * the worker's live preview result, so the ratio control describes what will actually be applied.
 */
import { Button, Checkbox, Radio, RadioGroup, Sheet, Slider, Stack, Typography } from '@mui/joy'
import CompressRoundedIcon from '@mui/icons-material/CompressRounded'
import { ProgressSpinner } from '../../components/ProgressSpinner'
import { EditorToolPanelFrame } from './EditorToolPanelFrame'
import { ToolRunProgress } from './ToolRunProgress'
import type { MeshBooleanProgress } from './lib/meshBooleanCore'
import {
  SIMPLIFY_DETAIL_LEVELS,
  type SimplifyDetailLevel,
  type SimplifyMode
} from './lib/meshSimplify'
import { tr, useTr } from '../../localization/i18n'

/**
 * Each detail level's name as the slider shows it. `meshSimplify.ts` runs in a worker and keeps
 * no wording of its own.
 */
const DETAIL_LEVEL_LABELS: Record<SimplifyDetailLevel, () => string> = {
  extraHigh: () => tr('editor.simplify.detail-extra-high'),
  high: () => tr('editor.simplify.detail-high'),
  medium: () => tr('editor.simplify.detail-medium'),
  low: () => tr('editor.simplify.detail-low'),
  extraLow: () => tr('editor.simplify.detail-extra-low')
}

export interface SimplifyPanelProps {
  name: string
  sourceTriangles: number
  previewTriangles: number | null
  mode: SimplifyMode
  onModeChange: (mode: SimplifyMode) => void
  detail: SimplifyDetailLevel
  onDetailChange: (detail: SimplifyDetailLevel) => void
  ratio: number
  onRatioChange: (ratio: number) => void
  /** Whether the volume has painting. The choice below is offered only then, as in Studio. */
  isPainted: boolean
  keepPaint: boolean
  onKeepPaintChange: (keep: boolean) => void
  /** The preview is being worked out. */
  busy: boolean
  /** The result is being applied; Cancel then stops that instead of closing the tool. */
  applying: boolean
  progress: MeshBooleanProgress | null
  onCancelRun: () => void
  error: string | null
  onApply: () => void
  onClose: () => void
}

export function SimplifyPanel({
  name,
  sourceTriangles,
  previewTriangles,
  mode,
  onModeChange,
  detail,
  onDetailChange,
  ratio,
  onRatioChange,
  isPainted,
  keepPaint,
  onKeepPaintChange,
  busy,
  applying,
  progress,
  onCancelRun,
  error,
  onApply,
  onClose
}: SimplifyPanelProps) {
  const { tr } = useTr()
  const detailIndex = Math.max(0, SIMPLIFY_DETAIL_LEVELS.findIndex((entry) => entry.value === detail))
  const resultText = previewTriangles == null
    ? tr('editor.simplify.triangles', { count: sourceTriangles, triangles: sourceTriangles.toLocaleString() })
    : tr('editor.simplify.triangles-of', { count: sourceTriangles, preview: previewTriangles.toLocaleString(), triangles: sourceTriangles.toLocaleString() })

  return (
    <EditorToolPanelFrame
      title={tr('editor.tools.simplify')}
      icon={<CompressRoundedIcon />}
      width={300}
      gap={1.25}
    >
      {/* One line for both, so that a phone still shows Apply under the painting choice. */}
      <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
        <Typography level="body-sm" noWrap title={name} sx={{ minWidth: 0 }}>{name}</Typography>
        <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flexShrink: 0 }}>
          {busy && <ProgressSpinner size="sm" />}
          <Typography level="body-xs" textColor="text.tertiary">{resultText}</Typography>
        </Stack>
      </Stack>

      <RadioGroup value={mode} onChange={(event) => onModeChange(event.target.value as SimplifyMode)}>
        <Sheet variant="soft" sx={{ borderRadius: 'sm', p: 1 }}>
          <Stack spacing={0.75}>
            <Radio size="sm" value="detail" disabled={applying} label={tr('editor.simplify.detail-level')} />
            <Slider
              size="sm"
              min={0}
              max={SIMPLIFY_DETAIL_LEVELS.length - 1}
              step={1}
              value={detailIndex}
              disabled={applying || mode !== 'detail'}
              marks={SIMPLIFY_DETAIL_LEVELS.map((_entry, index) => ({ value: index }))}
              valueLabelDisplay="auto"
              valueLabelFormat={(value) => {
                const level = SIMPLIFY_DETAIL_LEVELS[value]
                return level ? DETAIL_LEVEL_LABELS[level.value]() : ''
              }}
              onChange={(_event, value) => {
                const entry = SIMPLIFY_DETAIL_LEVELS[Array.isArray(value) ? value[0]! : value]
                if (entry) onDetailChange(entry.value)
              }}
            />
            <Typography level="body-xs" textColor="text.tertiary">
              {DETAIL_LEVEL_LABELS[SIMPLIFY_DETAIL_LEVELS[detailIndex]!.value]()}
            </Typography>
          </Stack>
        </Sheet>
        <Sheet variant="soft" sx={{ borderRadius: 'sm', p: 1, mt: 0.75 }}>
          <Stack spacing={0.75}>
            <Radio size="sm" value="ratio" disabled={applying} label={tr('editor.simplify.decimate-ratio')} />
            <Slider
              size="sm"
              min={0}
              max={100}
              step={1}
              value={ratio}
              disabled={applying || mode !== 'ratio'}
              valueLabelDisplay="auto"
              valueLabelFormat={(value) => `${value}%`}
              onChange={(_event, value) => onRatioChange(Array.isArray(value) ? value[0]! : value)}
            />
            <Typography level="body-xs" textColor="text.tertiary">{tr('editor.simplify.remove-percent', { percent: Math.round(ratio) })}</Typography>
          </Stack>
        </Sheet>
      </RadioGroup>

      {isPainted && (
        <Stack spacing={0.25}>
          <Checkbox
            size="sm"
            label={tr('editor.simplify.keep-paint')}
            checked={keepPaint}
            disabled={applying}
            onChange={(event) => onKeepPaintChange(event.target.checked)}
          />
          <Typography level="body-xs" textColor={keepPaint ? 'text.tertiary' : 'warning.plainColor'}>
            {keepPaint ? tr('editor.simplify.keep-paint-hint') : tr('editor.simplify.drop-paint-warning')}
          </Typography>
        </Stack>
      )}

      {applying && progress && <ToolRunProgress progress={progress} />}
      {error && <Typography level="body-xs" color="danger">{error}</Typography>}
      <Stack direction="row" spacing={1} justifyContent="flex-end">
        <Button size="sm" variant="plain" color="neutral" onClick={applying ? onCancelRun : onClose}>{tr('common.cancel')}</Button>
        <Button
          size="sm"
          onClick={onApply}
          loading={applying}
          disabled={busy || previewTriangles == null || previewTriangles >= sourceTriangles || error != null}
        >
          {tr('common.apply')}
        </Button>
      </Stack>
    </EditorToolPanelFrame>
  )
}

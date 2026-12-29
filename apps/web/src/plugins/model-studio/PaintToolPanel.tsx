/**
 * Floating control panel for the editor's triangle-paint tools (support / seam / colour).
 *
 * Pure presentational surface driven by the {@link EditorPaint} controller: it renders the brush
 * mode (enforce/block/erase), the per-channel tool picker, the colour-paint material select, and the
 * tool's parameter (brush radius / smart-fill angle / height band / overhang angle) plus the
 * channel-specific hint and Clear/Done. All paint state and mutations live in `useEditorPaint`; this
 * component only reads the controller and the filament list. Visibility (which channel shows when) is
 * gated by the caller.
 */
import { Button, ButtonGroup, Checkbox, Chip, Option, Select, Slider, Stack, Typography } from '@mui/joy'
import { HelperText } from '../../components/HelperText'
import { PAINT_TOOL_LABELS, PAINT_TOOLS_BY_CHANNEL } from './editorGeometry'
import { EditorToolPanelFrame } from './EditorToolPanelFrame'
import { BRUSH_STEP_MM, MAX_BRUSH_RADIUS_MM, MAX_HEIGHT_BAND_MM, MIN_HEIGHT_BAND_MM, minBrushRadius } from './lib/paintBrushLimits'
import { FilamentOptionContent, type FilamentOption } from '../../components/library/PlateGcodeSections'
import type { EditorPaint } from './useEditorPaint'
import { useTr } from '../../localization/i18n'

export interface PaintToolPanelProps {
  paint: EditorPaint
  /** Painting is only supported on in-project objects (not imported meshes). */
  /** Whether the selection can be painted at all: false only with nothing selected. */
  paintTargetIsObject: boolean
  filamentOptions: FilamentOption[]
  /** Leave the paint tool (returns to the move gizmo). */
  onDone: () => void
}

export function PaintToolPanel({ paint, paintTargetIsObject, filamentOptions, onDone }: PaintToolPanelProps) {
  const { tr } = useTr()
  const {
    activePaintChannel, activePaintTool, paintBrushMode, setPaintBrushMode, setPaintTool,
    paintColorFilamentId, setPaintColorFilamentId, paintBrushRadius, setPaintBrushRadius,
    paintSmartAngle, setPaintSmartAngle, paintHeightRange, setPaintHeightRange,
    paintEdgeDetection, setPaintEdgeDetection, paintOnOverhangs, setPaintOnOverhangs,
    paintOverhangAngle, setPaintOverhangAngle, clearSelectedPaint
  } = paint
  if (activePaintChannel === null) return null
  return (
    <EditorToolPanelFrame
      title={activePaintChannel === 'seam'
        ? tr('editor.tools.paint-seam')
        : activePaintChannel === 'color'
          ? tr('editor.tools.paint-color')
          : activePaintChannel === 'fuzzy'
            ? tr('editor.tools.paint-fuzzy')
            : tr('editor.tools.paint-supports')}
      width={280}
      gap={0.75}
    >
      {!paintTargetIsObject ? (
        <Typography level="body-xs" textColor="text.tertiary">
          {tr('editor.paint.select-model')}
        </Typography>
      ) : (
        <>
          <ButtonGroup size="sm" variant="soft" aria-label={tr('editor.paint.brush-mode')} buttonFlex={1} sx={{ width: '100%' }}>
            {activePaintChannel !== 'color' && activePaintChannel !== 'fuzzy' ? (
              <Button
                variant={paintBrushMode === 'enforcer' ? 'solid' : 'soft'}
                color={paintBrushMode === 'enforcer' ? 'primary' : 'neutral'}
                onClick={() => setPaintBrushMode('enforcer')}
              >
                {tr('editor.paint.enforce')}
              </Button>
            ) : (
              <Button
                variant={paintBrushMode !== 'eraser' ? 'solid' : 'soft'}
                color={paintBrushMode !== 'eraser' ? 'primary' : 'neutral'}
                onClick={() => setPaintBrushMode('enforcer')}
              >
                {tr('editor.paint.paint')}
              </Button>
            )}
            {activePaintChannel !== 'color' && activePaintChannel !== 'fuzzy' && (
              <Button
                variant={paintBrushMode === 'blocker' ? 'solid' : 'soft'}
                color={paintBrushMode === 'blocker' ? 'danger' : 'neutral'}
                onClick={() => setPaintBrushMode('blocker')}
              >
                {tr('editor.paint.block')}
              </Button>
            )}
            <Button
              variant={paintBrushMode === 'eraser' ? 'solid' : 'soft'}
              color={paintBrushMode === 'eraser' ? 'primary' : 'neutral'}
              onClick={() => setPaintBrushMode('eraser')}
            >
              {tr('editor.paint.erase')}
            </Button>
          </ButtonGroup>
          {PAINT_TOOLS_BY_CHANNEL[activePaintChannel].length > 1 && (
            <ButtonGroup size="sm" variant="soft" aria-label={tr('editor.paint.tool')} buttonFlex={1} sx={{ width: '100%' }}>
              {PAINT_TOOLS_BY_CHANNEL[activePaintChannel].map((tool) => (
                <Button
                  key={tool}
                  variant={activePaintTool === tool ? 'solid' : 'soft'}
                  color={activePaintTool === tool ? 'primary' : 'neutral'}
                  onClick={() => setPaintTool(tool)}
                  sx={{ px: 0.5, fontSize: 'xs' }}
                >
                  {PAINT_TOOL_LABELS[tool]()}
                </Button>
              ))}
            </ButtonGroup>
          )}
          {activePaintChannel === 'color' && (
            <Select<number>
              size="sm"
              value={paintColorFilamentId ?? filamentOptions[0]?.id ?? null}
              onChange={(_event, value) => { if (value != null) setPaintColorFilamentId(value) }}
              aria-label={tr('editor.paint.material')}
              renderValue={(selected) => {
                const option = filamentOptions.find((entry) => entry.id === selected?.value)
                return option ? <FilamentOptionContent option={option} /> : null
              }}
            >
              {filamentOptions.map((option) => (
                <Option key={option.id} value={option.id}>
                  <FilamentOptionContent option={option} />
                </Option>
              ))}
            </Select>
          )}
          {(activePaintTool === 'circle' || activePaintTool === 'sphere') && (
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography level="body-xs" textColor="text.tertiary" sx={{ whiteSpace: 'nowrap' }}>{tr('editor.paint.brush')}</Typography>
              <Slider
                size="sm"
                min={minBrushRadius(activePaintChannel)}
                max={MAX_BRUSH_RADIUS_MM}
                step={BRUSH_STEP_MM}
                value={paintBrushRadius}
                onChange={(_event, value) => setPaintBrushRadius(value as number)}
                aria-label={tr('editor.paint.brush-size')}
                sx={{ flex: 1, minWidth: 0 }}
              />
              <Chip size="sm" variant="soft" color="neutral">{paintBrushRadius} mm</Chip>
            </Stack>
          )}
          {activePaintTool === 'fill' && (
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography level="body-xs" textColor="text.tertiary" sx={{ whiteSpace: 'nowrap' }}>{tr('editor.paint.angle')}</Typography>
              <Slider
                size="sm"
                min={1}
                max={90}
                step={1}
                value={paintSmartAngle}
                onChange={(_event, value) => setPaintSmartAngle(value as number)}
                aria-label={tr('editor.paint.smart-fill-angle')}
                sx={{ flex: 1, minWidth: 0 }}
              />
              <Chip size="sm" variant="soft" color="neutral">{paintSmartAngle}&deg;</Chip>
            </Stack>
          )}
          {activePaintTool === 'height' && (
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography level="body-xs" textColor="text.tertiary" sx={{ whiteSpace: 'nowrap' }}>{tr('editor.paint.height')}</Typography>
              <Slider
                size="sm"
                min={MIN_HEIGHT_BAND_MM}
                max={MAX_HEIGHT_BAND_MM}
                step={BRUSH_STEP_MM}
                value={paintHeightRange}
                onChange={(_event, value) => setPaintHeightRange(value as number)}
                aria-label={tr('editor.paint.height-range')}
                sx={{ flex: 1, minWidth: 0 }}
              />
              <Chip size="sm" variant="soft" color="neutral">{paintHeightRange} mm</Chip>
            </Stack>
          )}
          {activePaintChannel === 'color' && (activePaintTool === 'circle' || activePaintTool === 'sphere') && (
            <Checkbox
              size="sm"
              label={tr('editor.paint.edge-detection')}
              checked={paintEdgeDetection}
              onChange={(event) => setPaintEdgeDetection(event.target.checked)}
            />
          )}
          {activePaintChannel === 'supports' && (
            <Checkbox
              size="sm"
              label={tr('editor.paint.overhangs-only')}
              checked={paintOnOverhangs}
              onChange={(event) => setPaintOnOverhangs(event.target.checked)}
            />
          )}
          {activePaintChannel === 'supports' && paintOnOverhangs && (
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography level="body-xs" textColor="text.tertiary" sx={{ whiteSpace: 'nowrap' }}>{tr('editor.paint.overhang')}</Typography>
              <Slider
                size="sm"
                min={1}
                max={90}
                step={1}
                value={paintOverhangAngle}
                onChange={(_event, value) => setPaintOverhangAngle(value as number)}
                aria-label={tr('editor.paint.overhang-angle')}
                sx={{ flex: 1, minWidth: 0 }}
              />
              <Chip size="sm" variant="soft" color="neutral">{paintOverhangAngle}&deg;</Chip>
            </Stack>
          )}
          <HelperText>
            {activePaintTool === 'fill'
              ? tr('editor.paint.hint-fill')
              : activePaintTool === 'bucket'
                ? tr('editor.paint.hint-bucket')
                : activePaintTool === 'triangle'
                  ? tr('editor.paint.hint-triangle')
                  : activePaintTool === 'height'
                    ? tr('editor.paint.hint-height')
                    : activePaintChannel === 'seam'
                      ? tr('editor.paint.hint-seam')
                      : activePaintChannel === 'color'
                        ? tr('editor.paint.hint-color')
                        : activePaintChannel === 'fuzzy'
                          ? tr('editor.paint.hint-fuzzy')
                          : tr('editor.paint.hint-supports')}
          </HelperText>
          <Stack direction="row" spacing={0.75} justifyContent="space-between">
            <Button size="sm" variant="plain" color="danger" onClick={clearSelectedPaint}>
              {tr('editor.paint.clear-all')}
            </Button>
            <Button size="sm" onClick={onDone}>{tr('common.done')}</Button>
          </Stack>
        </>
      )}
    </EditorToolPanelFrame>
  )
}

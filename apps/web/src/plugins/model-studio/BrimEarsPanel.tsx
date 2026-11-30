/**
 * Floating control panel for the editor's manual brim-ear tool: the ear diameter for newly placed
 * ears, plus Clear/Done. Presentational only: placement and the ear state live in EditorView.
 */
import { Button, Chip, Sheet, Slider, Stack, Typography } from '@mui/joy'
import { TOOL_PANEL_ANCHOR } from './editorPanels'
import { TOOL_PANEL_Z_INDEX } from './editorLayers'
import { useTr } from '../../localization/i18n'

export interface BrimEarsPanelProps {
  /** Brim ears are only supported on in-project objects (not imported meshes). */
  paintTargetIsObject: boolean
  brimEarDiameter: number
  setBrimEarDiameter: (value: number) => void
  onClear: () => void
  onDone: () => void
}

export function BrimEarsPanel({ paintTargetIsObject, brimEarDiameter, setBrimEarDiameter, onClear, onDone }: BrimEarsPanelProps) {
  const { tr } = useTr()
  return (
    <Sheet
      variant="soft"
      sx={{
        position: 'absolute', ...TOOL_PANEL_ANCHOR, zIndex: TOOL_PANEL_Z_INDEX,
        p: 1.25, borderRadius: 'sm', boxShadow: 'sm',
        width: 'min(280px, calc(100% - 16px))',
        display: 'flex', flexDirection: 'column', gap: 0.75
      }}
    >
      <Typography level="title-sm">{tr('editor.tools.brim-ears')}</Typography>
      {!paintTargetIsObject ? (
        <Typography level="body-xs" textColor="text.tertiary">
          {tr('editor.brim-ears.select-model')}
        </Typography>
      ) : (
        <>
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography level="body-xs" textColor="text.tertiary" sx={{ whiteSpace: 'nowrap' }}>{tr('editor.brim-ears.ear-size')}</Typography>
            <Slider
              size="sm"
              min={2}
              max={20}
              step={0.5}
              value={brimEarDiameter}
              onChange={(_event, value) => setBrimEarDiameter(value as number)}
              aria-label={tr('editor.brim-ears.diameter')}
              sx={{ flex: 1, minWidth: 0 }}
            />
            <Chip size="sm" variant="soft" color="neutral">{brimEarDiameter} mm</Chip>
          </Stack>
          <Typography level="body-xs" textColor="text.tertiary">
            {tr('editor.brim-ears.hint')}
          </Typography>
          <Stack direction="row" spacing={0.75} justifyContent="space-between">
            <Button size="sm" variant="plain" color="danger" onClick={onClear}>
              {tr('editor.paint.clear-all')}
            </Button>
            <Button size="sm" onClick={onDone}>{tr('common.done')}</Button>
          </Stack>
        </>
      )}
    </Sheet>
  )
}

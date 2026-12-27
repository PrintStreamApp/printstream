/**
 * The floating frame every tool panel of the 3D view sits in: its place beside or below the tools,
 * its size limits, its title, and on a phone a button that folds it down to that title.
 *
 * On a phone a panel covers most of the 3D view, model included, and several tools are used by
 * touching the model (drag artwork, paint, place ears). Folding is the way to reach it without
 * leaving the tool.
 */
import { useState, type ReactNode } from 'react'
import { Box, IconButton, Sheet, Stack, Typography } from '@mui/joy'
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import { useTr } from '../../localization/i18n'
import { TOOL_PANEL_Z_INDEX } from './editorLayers'
import { TOOL_PANEL_ANCHOR, TOOL_PANEL_FIT } from './editorPanels'

export interface EditorToolPanelFrameProps {
  title: ReactNode
  icon?: ReactNode
  /** Widest the panel gets, px. It is narrower in a viewport that has less room. */
  width: number
  /** Space between the rows, in theme units. */
  gap?: number
  children: ReactNode
}

/** A tool panel's frame. Folded, its content stays mounted, so no setting typed in it is lost. */
export function EditorToolPanelFrame({ title, icon, width, gap = 1, children }: EditorToolPanelFrameProps) {
  const { tr } = useTr()
  const [folded, setFolded] = useState(false)

  return (
    <Sheet
      variant="soft"
      sx={{
        display: 'flex', flexDirection: 'column', gap,
        position: 'absolute', ...TOOL_PANEL_ANCHOR, zIndex: TOOL_PANEL_Z_INDEX,
        p: 1.25, borderRadius: 'sm', boxShadow: 'sm',
        width: `min(${width}px, calc(100% - 16px))`, ...TOOL_PANEL_FIT
      }}
    >
      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} sx={{ flexShrink: 0 }}>
        <Typography level="title-sm" startDecorator={icon}>{title}</Typography>
        <IconButton
          size="sm"
          variant="plain"
          color="neutral"
          aria-label={folded ? tr('editor.tools.show-settings') : tr('editor.tools.hide-settings')}
          onClick={() => setFolded((current) => !current)}
          sx={{ display: { xs: 'inline-flex', sm: 'none' }, my: -0.5 }}
        >
          {folded ? <ExpandMoreRoundedIcon /> : <ExpandLessRoundedIcon />}
        </IconButton>
      </Stack>

      {/* Laid out as if the rows were the frame's own. Only a phone can fold, so a window widened
          while folded shows everything again. */}
      <Box sx={{ display: { xs: folded ? 'none' : 'contents', sm: 'contents' } }}>{children}</Box>
    </Sheet>
  )
}

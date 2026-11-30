/** App-navigation menu entry that requests the shared help and feedback dialog. */
import React from 'react'
import HelpOutlineRoundedIcon from '@mui/icons-material/HelpOutlineRounded'
import { ListItemDecorator, MenuItem } from '@mui/joy'
import { useTr } from '../localization/i18n'

export function HelpFeedbackMenuItem({ onOpen }: { onOpen: () => void }) {
  const { tr } = useTr()
  return (
    <MenuItem onClick={onOpen}>
      <ListItemDecorator><HelpOutlineRoundedIcon fontSize="small" /></ListItemDecorator>
      {tr('help.title')}
    </MenuItem>
  )
}

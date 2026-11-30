/** App-navigation menu entry that opens the About dialog (BRAND-8). */
import React from 'react'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import { ListItemDecorator, MenuItem } from '@mui/joy'
import { useTr } from '../localization/i18n'

export function AboutMenuItem({ onOpen }: { onOpen: () => void }) {
  const { tr } = useTr()
  return (
    <MenuItem onClick={onOpen}>
      <ListItemDecorator><InfoOutlinedIcon fontSize="small" /></ListItemDecorator>
      {tr('about.menu-item')}
    </MenuItem>
  )
}

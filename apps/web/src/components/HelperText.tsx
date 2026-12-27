import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import { Typography } from '@mui/joy'
import type { ReactNode } from 'react'

/**
 * A short explanation beside a control or under a heading: smaller and quieter than the content, with
 * an info icon, so it is not read as part of it. Keep it to a sentence or two. What someone has to act
 * on, or could be harmed by missing, is a Joy `Alert` instead.
 */
export function HelperText({ children, sx }: {
  children: ReactNode
  /** Spacing around the text; its look belongs to this component. */
  sx?: { mt?: number; mb?: number }
}) {
  return (
    <Typography
      level="body-xs"
      textColor="text.tertiary"
      startDecorator={<InfoOutlinedIcon aria-hidden fontSize="inherit" />}
      sx={{ alignItems: 'flex-start', '--Typography-gap': '6px', '& > .MuiTypography-startDecorator': { mt: '2px', fontSize: 14 }, ...sx }}
    >
      {children}
    </Typography>
  )
}

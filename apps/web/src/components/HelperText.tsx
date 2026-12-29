import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import { FormHelperText, Typography } from '@mui/joy'
import type { ReactNode } from 'react'

/** Dimmer than other quiet text, but still readable; each theme sets its own (`text.note`). */
const NOTE_COLOR = 'var(--joy-palette-text-note, var(--joy-palette-text-tertiary))'

/**
 * Icon size, and the nudge that lines it up with the first line of the text. Set from the parent: `sx` on
 * a Material icon reads a Material theme, and throws when it finds only Joy's.
 */
const ICON_SX = { mt: '2px', fontSize: 14, '--Icon-color': NOTE_COLOR }

/**
 * A short explanation beside a control or under a heading: smaller and quieter than the content, with
 * an info icon, so it is not read as part of it. Keep it to a sentence or two. What someone has to act
 * on, or could be harmed by missing, is a Joy `Alert` instead. Under a field, use `FieldHelperText`.
 */
export function HelperText({ children, sx }: {
  children: ReactNode
  /** Spacing around the text; its look belongs to this component. */
  sx?: { mt?: number; mb?: number }
}) {
  return (
    <Typography
      level="body-xs"
      textColor={NOTE_COLOR}
      startDecorator={<InfoOutlinedIcon aria-hidden fontSize="inherit" />}
      sx={{ alignItems: 'flex-start', '--Typography-gap': '6px', '& > .MuiTypography-startDecorator': ICON_SX, ...sx }}
    >
      {children}
    </Typography>
  )
}

/**
 * `HelperText` for a note inside a `FormControl`: the same look, but a Joy `FormHelperText`, so a screen
 * reader reads it with the field. A validation message stays a plain `FormHelperText`, without the icon.
 */
export function FieldHelperText({ children }: { children: ReactNode }) {
  return (
    <FormHelperText
      sx={{ alignItems: 'flex-start', gap: '6px', fontSize: 'xs', lineHeight: 'md', color: NOTE_COLOR, '& > .MuiSvgIcon-root': { ...ICON_SX, flexShrink: 0 } }}
    >
      <InfoOutlinedIcon aria-hidden fontSize="inherit" />
      <span>{children}</span>
    </FormHelperText>
  )
}

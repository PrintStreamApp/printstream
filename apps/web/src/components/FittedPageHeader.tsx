/**
 * A top-level page heading with its header actions beside it, fitted to the words it holds.
 *
 * The heading is the page's `h3` with its nav icon, and it never breaks inside a word. The actions
 * stay beside it on one row whenever they fit. When they do not (a long translation, a narrow
 * phone), the caller's secondary actions drop to their icons, which take their label as a tooltip
 * and keep it as their aria-label. If even that does not fit, the labels come back and the actions
 * wrap onto their own row, left-aligned under the heading. Every step is MEASURED (see
 * `useCompactFit`), so a language whose labels fit keeps its full row.
 *
 * Callers: the Library and Filament pages. A view whose actions can never collide with its heading
 * may keep a plain `Typography`; one whose header must adapt to its words belongs here, so the
 * stacked layout stays the same on every page.
 */
import { Stack, Tooltip, Typography } from '@mui/joy'
import type { ReactElement, ReactNode } from 'react'
import { useCompactFit } from '../hooks/useCompactFit'
import { wholeWordLineBreakSx } from '../lib/lineBreak'

/** What the actions render prop gets to build its compact form. */
export interface FittedPageHeaderFit {
  /** True while the compact (icon-only) form is shown. */
  compact: boolean
  /** `sx` for a button label that hides in the compact form. */
  hiddenWhenCompactSx: object
  /** `sx` for a Joy button whose label hides in the compact form. */
  iconOnlyButtonWhenCompactSx: object
  /**
   * Wraps an action that goes icon-only in the compact form with a tooltip naming it, shown only
   * while its label is hidden.
   */
  withCompactTooltip: (label: string, action: ReactElement) => ReactElement
}

export function FittedPageHeader({ icon, title, signature, actions }: {
  /** The view's nav icon, mirroring its nav tab. */
  icon: ReactNode
  title: ReactNode
  /** Every word in the header (title and action labels), joined: a change re-fits it. */
  signature: string
  /** The header actions; omit when there are none. */
  actions?: (fit: FittedPageHeaderFit) => ReactNode
}) {
  const fit = useCompactFit<HTMLDivElement>(signature, { stackWhenCompactOverflows: true })
  const headerFit: FittedPageHeaderFit = {
    compact: fit.compact,
    hiddenWhenCompactSx: fit.hiddenWhenCompactSx,
    iconOnlyButtonWhenCompactSx: fit.iconOnlyButtonWhenCompactSx,
    // Joy shows no tooltip for an empty title, so the full form has none.
    withCompactTooltip: (label, action) => (
      <Tooltip title={fit.compact ? label : ''} variant="soft">{action}</Tooltip>
    )
  }

  return (
    // Full form: one unwrapped row whose children keep their natural width, so an overflow is
    // measurable. Compact: the same row with icon-only secondary actions. Stacked: full labels,
    // and the actions wrap below the heading as the last resort.
    <Stack
      ref={fit.ref}
      {...fit.fitProps}
      direction="row"
      useFlexGap
      spacing={1}
      alignItems="center"
      justifyContent="space-between"
      sx={{ flexWrap: 'nowrap', [fit.selfWhenStacked]: { flexWrap: 'wrap' } }}
    >
      <Typography level="h3" startDecorator={icon} sx={{ flexShrink: 0, maxWidth: '100%', ...wholeWordLineBreakSx }}>
        {title}
      </Typography>
      {actions && (
        <Stack
          direction="row"
          useFlexGap
          spacing={1}
          alignItems="center"
          sx={{
            flexShrink: 0,
            flexWrap: 'nowrap',
            ml: 'auto',
            [fit.whenStacked]: { ml: 0, flexShrink: 1, flexWrap: 'wrap', justifyContent: 'flex-start' }
          }}
        >
          {actions(headerFit)}
        </Stack>
      )}
    </Stack>
  )
}

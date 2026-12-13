/**
 * The "this slot is being read" cover: a dark, lightly blurred layer with a spinner, drawn over an
 * AMS slot's badge while the printer reports the slot as reading its spool (`AmsSlot.isReading`,
 * set after a Rescan until the tag reader finishes).
 *
 * One component for every surface that draws a slot badge (the printer card's slot tiles and the
 * print dialog's slot picker), so a rescan looks the same wherever the slot is shown. The two used
 * to be separate: the card drew this overlay inline and the picker drew nothing, so a rescan started
 * from the dialog looked as if it had not happened.
 *
 * Contract: the caller renders it only while the slot is reading (live status, never an optimistic
 * guess, per the fire-and-forget command rule) and places it inside the badge, which must be
 * `position: relative`. The overlay takes the badge's own corner radius, so it fits a rounded tile
 * and a round swatch alike.
 */
import { Box } from '@mui/joy'
import { ProgressSpinner } from '../ProgressSpinner'
import { useTr } from '../../localization/i18n'

export function SlotRescanOverlay() {
  const { tr } = useTr()

  return (
    // role="img" with a label, rather than a label on the spinner itself: the badge sits inside a
    // button or a picker option whose accessible name is built from its content, and that build skips
    // a progressbar's label. An image's label is kept, so the slot reads as "A1 Rescanning".
    <Box
      role="img"
      aria-label={tr('ams.slot.rescanning')}
      sx={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 'inherit',
        backgroundColor: 'rgba(7, 10, 16, 0.54)',
        backdropFilter: 'blur(1px)',
        zIndex: 1
      }}
    >
      <ProgressSpinner size="sm" aria-hidden />
    </Box>
  )
}

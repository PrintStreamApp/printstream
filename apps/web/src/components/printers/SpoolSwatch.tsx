/** A spool's colour as a small dot beside its name; hollow when the printer reports no colour. */
import { Box } from '@mui/joy'

export function SpoolSwatch({ color }: { color: string | null }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{ display: 'inline-block', flexShrink: 0, width: 14, height: 14, borderRadius: '50%', border: '1px solid', borderColor: 'neutral.outlinedBorder', backgroundColor: color ?? 'transparent' }}
    />
  )
}

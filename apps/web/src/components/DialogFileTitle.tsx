/**
 * Dialog heading with the subject file's name to the right of the title. File dialogs (editor, 3D
 * and G-code preview, version history, print setup) share this instead of spending a second header
 * line on the name whenever it fits beside the title. The name is muted, sits on the title's
 * baseline, and is omitted when null.
 *
 * The name stays on the title's line only when all of it fits there, or, for a long name, at least
 * a clear majority of it (`fileNameInlineMinWidth` in `lib/fileNameFit.ts`); the rest then
 * ellipsizes. With less room than that (a long translated title on a phone) it moves to its own
 * line below the title instead of being cut to its first few characters, and ellipsizes only past
 * the full width. The title never breaks inside a word.
 */
import { Stack, Typography } from '@mui/joy'
import type { SxProps } from '@mui/joy/styles/types'
import type { ReactNode } from 'react'
import { fileNameInlineMinWidth } from '../lib/fileNameFit'
import { wholeWordLineBreakSx } from '../lib/lineBreak'

export function DialogFileTitle({ title, fileName, sx }: {
  title: ReactNode
  /** Display name of the file the dialog acts on (already formatted for display). */
  fileName?: string | null
  /** Layout overrides for the heading row (margins, extra right-padding for header icons). */
  sx?: SxProps
}) {
  return (
    <Stack
      direction="row"
      alignItems="baseline"
      useFlexGap
      columnGap={1.5}
      // Default right padding clears the dialog's close button; dialogs with more
      // header icons pass a larger value through `sx`.
      sx={[{ minWidth: 0, pr: 6, flexWrap: 'wrap' }, ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
    >
      <Typography level="h4" sx={{ flexShrink: 0, maxWidth: '100%', ...wholeWordLineBreakSx }}>{title}</Typography>
      {fileName ? (
        <Typography
          level="body-md"
          textColor="text.tertiary"
          noWrap
          sx={{
            // How the name picks its line: a flex item wraps when its hypothetical size does not
            // fit what is left, and that size is `width` clamped by `maxWidth`, which is
            // min(the room fileNameInlineMinWidth asks for, the whole name). Once placed it grows
            // into the room left on its line, up to the whole name, and ellipsizes past that.
            width: fileNameInlineMinWidth(fileName),
            maxWidth: 'max-content',
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 0
          }}
        >
          {fileName}
        </Typography>
      ) : null}
    </Stack>
  )
}

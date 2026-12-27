import { Box, Sheet, Typography } from '@mui/joy'
import type { ReactNode } from 'react'
import { HelperText } from './HelperText'

/**
 * Shared section wrapper for multi-group dialogs.
 *
 * Keeps the section title and helper text outside the outlined surface so
 * dialog bodies scan like the slice and print flows.
 */
export function DialogSection({
  title,
  summary,
  description,
  wrapInSheet = true,
  children
}: {
  title: ReactNode
  /** What is chosen or going on right now, such as a count: a fact, so shown as plain text. */
  summary?: ReactNode
  /** An explanation of the section, shown as helper text. */
  description?: ReactNode
  wrapInSheet?: boolean
  children: ReactNode
}) {
  return (
    <Box>
      <Typography level="title-sm" sx={{ mb: 1 }}>{title}</Typography>
      {summary ? <Typography level="body-sm" textColor="text.tertiary" sx={{ mb: 1 }}>{summary}</Typography> : null}
      {description ? <HelperText sx={{ mb: 1 }}>{description}</HelperText> : null}
      {wrapInSheet ? (
        <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm' }}>
          {children}
        </Sheet>
      ) : children}
    </Box>
  )
}
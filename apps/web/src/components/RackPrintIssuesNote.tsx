/**
 * What stops every print on a printer's nozzle rack (H3C, P3C): a detached tool, or no docking
 * calibration. Shown where the printer is chosen, so the reason is seen before the settings are filled
 * in; `PrintTrayIssuesAlert` repeats it beside the start button with the reasons about single slots.
 *
 * Renders nothing for a rack that can print, an offline printer and a printer without a rack.
 */
import { Stack, Typography } from '@mui/joy'
import { findRackPrintIssues, printTrayIssueText, type PrinterStatus } from '@printstream/shared'
import { useTr } from '../localization/i18n'

export function RackPrintIssuesNote({ status }: { status: PrinterStatus | undefined }) {
  const { trText } = useTr()
  const issues = status?.online ? findRackPrintIssues(status) : []
  if (issues.length === 0) return null

  return (
    <Stack spacing={0.25} sx={{ mt: 0.5 }}>
      {issues.map((issue) => (
        <Typography key={`${issue.kind}-${issue.hotendAddress}`} level="body-xs" color="danger">
          {trText(printTrayIssueText(issue))}
        </Typography>
      ))}
    </Stack>
  )
}

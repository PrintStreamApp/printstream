/**
 * Why a print cannot use the slots chosen for it: a slot the printer does not have, or on a nozzle rack
 * (H3C, P3C) a filament with no slot or a slot whose hotend is missing. Shared by the library print
 * dialog, the printer-storage print dialog and the queue's start dialog.
 *
 * What is found (`lib/printTrayIssues.ts`) and how it is worded (`printTrayIssueText`) are the same rule
 * the API refuses with. There is no confirmation, because agreeing would not make the print work: each
 * dialog keeps its start button off while `hasPrintTrayIssues` is true.
 *
 * Renders nothing when there is nothing to say, so callers can mount it unconditionally.
 */
import { Alert, Stack, Typography } from '@mui/joy'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { printTrayIssueText } from '@printstream/shared'
import { shownTrayIssues, type PrintTrayIssueEntry } from '../lib/printTrayIssues'
import { useTr } from '../localization/i18n'

export function PrintTrayIssuesAlert({ entries }: { entries: PrintTrayIssueEntry[] }) {
  const { trText } = useTr()
  const withIssues = entries.map((entry) => ({ ...entry, issues: shownTrayIssues(entry) })).filter((entry) => entry.issues.length > 0)
  if (withIssues.length === 0) return null

  return (
    <Alert color="danger" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
      <Stack spacing={1} sx={{ width: '100%' }}>
        {withIssues.map((entry) => (
          <Stack key={entry.printerId} spacing={0.25}>
            {entry.printerName ? <Typography level="body-sm" fontWeight="lg">{entry.printerName}</Typography> : null}
            {entry.issues.map((issue) => (
              <Typography key={`${issue.kind}-${issue.filamentId}-${issue.hotendAddress}`} level="body-xs">{trText(printTrayIssueText(issue))}</Typography>
            ))}
          </Stack>
        ))}
      </Stack>
    </Alert>
  )
}

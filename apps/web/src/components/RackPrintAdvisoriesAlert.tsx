/**
 * "Check the hotends before printing" advice for printers whose slots each feed their own hotend
 * (H3C, P3C), shared by the library print dialog, the printer-storage print dialog and the queue's
 * start dialog.
 *
 * What is found and how it is worded are `findRackPrintAdvisories` and `rackPrintAdvisoryText`.
 * It never blocks and has no confirmation: BambuStudio lets the same prints start, and the API does
 * not refuse on any of these.
 *
 * Renders nothing when there is nothing to say, so callers can mount it unconditionally.
 */
import { Alert, Stack, Typography } from '@mui/joy'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import { rackPrintAdvisoryText, type RackPrintAdvisory } from '@printstream/shared'
import { useTr } from '../localization/i18n'

export interface RackPrintAdvisoryEntry {
  printerId: string
  /** Omitted when the dialog only ever targets one printer, which then needs no heading. */
  printerName?: string | null
  advisories: RackPrintAdvisory[]
}

export function RackPrintAdvisoriesAlert({ entries }: { entries: RackPrintAdvisoryEntry[] }) {
  const { tr, trText } = useTr()
  const withAdvice = entries.filter((entry) => entry.advisories.length > 0)
  if (withAdvice.length === 0) return null

  return (
    <Alert color="warning" variant="soft" startDecorator={<InfoOutlinedIcon />}>
      <Stack spacing={1} sx={{ width: '100%' }}>
        <Typography level="title-sm">{tr('printer.nozzle-rack.advisory.title')}</Typography>
        {withAdvice.map((entry) => (
          <Stack key={entry.printerId} spacing={0.25}>
            {entry.printerName ? <Typography level="body-sm" fontWeight="lg">{entry.printerName}</Typography> : null}
            {entry.advisories.map((advisory) => (
              <Typography key={`${advisory.kind}-${advisory.hotendAddress}`} level="body-xs">
                {trText(rackPrintAdvisoryText(advisory))}
              </Typography>
            ))}
          </Stack>
        ))}
      </Stack>
    </Alert>
  )
}

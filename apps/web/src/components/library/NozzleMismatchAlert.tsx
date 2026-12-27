/**
 * Why a print cannot go out because of the nozzle it would use, with the way forward for each cause:
 * choose another slot, fit another hotend or slice again, or correct the size saved on the printer.
 *
 * There is no confirmation, because the API refuses the same print (`print-start-checks.ts`); the
 * dialog keeps its print button off while there are entries. Renders nothing without any.
 */
import { Alert, Stack, Typography } from '@mui/joy'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import type { NozzleMismatchCause, Printer, PrinterStatus } from '@printstream/shared'
import { formatNozzleDiameterIssue, resolvePrinterNozzleCount } from '../../lib/libraryViewHelpers'
import { nozzleIssueKey, nozzleMismatchCauses, type NozzleIssueEntry } from '../../lib/nozzleMismatch'
import { tr, useTr } from '../../localization/i18n'

const CAUSE_ADVICE: Record<NozzleMismatchCause, () => string> = {
  slotHotendSize: () => tr('library.print.nozzle-mismatch-slot'),
  slotHotendFlow: () => tr('library.print.nozzle-mismatch-slot-flow'),
  flow: () => tr('library.print.nozzle-mismatch-flow'),
  rackHotendSize: () => tr('library.print.nozzle-mismatch-rack'),
  printerNozzleSize: () => tr('library.print.hardware-must-be-fixed-detail')
}

export function NozzleMismatchAlert({ entries, printers, statuses }: {
  /** Only issues known to conflict; an unknown size warns elsewhere and never refuses. */
  entries: readonly NozzleIssueEntry[]
  printers: readonly Printer[]
  statuses: Record<string, PrinterStatus>
}) {
  const { tr } = useTr()
  const causes = nozzleMismatchCauses(entries)
  if (causes.length === 0) return null
  const isOnlySavedSize = causes.every((cause) => cause === 'printerNozzleSize')

  return (
    <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />} sx={{ alignItems: 'flex-start' }}>
      <Stack spacing={1} sx={{ width: '100%' }}>
        <Typography level="title-sm">
          {isOnlySavedSize ? tr('library.print.hardware-must-be-fixed') : tr('library.print.nozzle-mismatch')}
        </Typography>
        {causes.map((cause) => <Typography key={cause} level="body-sm">{CAUSE_ADVICE[cause]()}</Typography>)}
        {entries.map(([printerId, issues]) => {
          const printer = printers.find((entry) => entry.id === printerId)
          const nozzleCount = printer ? resolvePrinterNozzleCount(printer, statuses[printerId]) : null
          return (
            <Stack key={printerId} spacing={0.25}>
              <Typography level="body-sm" fontWeight="lg">{printer?.name ?? printerId}</Typography>
              {issues.map((issue) => (
                <Typography key={nozzleIssueKey(issue)} level="body-xs">{formatNozzleDiameterIssue(issue, nozzleCount)}</Typography>
              ))}
            </Stack>
          )
        })}
      </Stack>
    </Alert>
  )
}

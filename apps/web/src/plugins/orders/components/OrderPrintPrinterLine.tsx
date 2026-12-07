/**
 * The line under an order row's progress bar that says which printer to go to:
 * each printer running one of the part's copies with its live status, or, once
 * nothing is running, the printer the latest copy finished on and when, so the
 * part can be found and collected without checking every printer.
 *
 * Each printer name links to that printer's own page. Live status comes from the
 * WS-fed printer status cache, so the line updates without polling.
 */
import { Fragment } from 'react'
import { Box, Typography } from '@mui/joy'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import type { PrinterStatus } from '@printstream/shared'
import { PrinterRouteButton } from '../../../components/PrinterRouteButton'
import { usePrinterStatuses } from '../../../hooks/usePrinterStatuses'
import { formatStageLabel } from '../../../lib/printersViewHelpers'
import { formatDateTime } from '../../../lib/time'
import { useTr } from '../../../localization/i18n'
import type { OrderPrintPrinterActivity } from '../ordersViewHelpers'

/** The printer name reads as a link here, since finding the printer is the line's whole point. */
const PRINTER_LINK_SX = {
  color: 'primary.plainColor',
  fontWeight: 'md',
  textDecoration: 'underline',
  textDecorationColor: 'var(--joy-palette-primary-outlinedBorder)',
  textUnderlineOffset: '2px'
} as const

/**
 * Renders nothing when no copy has reached a recorded printer.
 *
 * @param activity The group's printers, from `summarizeOrderPrintPrinterActivity`.
 */
export function OrderPrintPrinterLine({ activity }: { activity: OrderPrintPrinterActivity[] }) {
  const { tr } = useTr()
  // Temperatures and fans are not shown here, so their per-second updates need not re-render the row.
  const statuses = usePrinterStatuses({ ignoreTelemetry: true })

  if (activity.length === 0) return null

  /** The printer's recorded name, or a generic label when an older record kept none, so the link stays visible. */
  const nameOf = (entry: OrderPrintPrinterActivity): string => entry.printerName || tr('orders.cards.printer-fallback')

  /** What follows a printer's name: its live stage (with progress while printing), or when the copy finished there. */
  const describe = (entry: OrderPrintPrinterActivity): string => {
    if (entry.kind === 'finished') {
      return entry.finishedAt ? tr('orders.cards.printer-finished-at', { date: formatDateTime(entry.finishedAt) }) : ''
    }
    const status: PrinterStatus | undefined = statuses[entry.printerId]
    const stage = formatStageLabel(status)
    if (status?.online && status.stage === 'printing' && status.progressPercent != null) {
      return tr('orders.cards.printer-stage-progress', { stage, percent: Math.round(status.progressPercent) })
    }
    return stage
  }

  // The same text without links, for the tooltip when the line is cut short.
  const plainText = activity
    .map((entry) => [nameOf(entry), describe(entry)].filter(Boolean).join(' · '))
    .join('; ')

  return (
    <Typography
      level="body-xs"
      textColor="text.secondary"
      noWrap
      title={plainText}
      startDecorator={<PrintRoundedIcon fontSize="inherit" />}
      sx={{ mt: 0.5, minWidth: 0 }}
    >
      <Box component="span" sx={{ display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {activity.map((entry, index) => {
          const description = describe(entry)
          return (
            <Fragment key={entry.printerId}>
              {index > 0 && '; '}
              <PrinterRouteButton printerId={entry.printerId} label={nameOf(entry)} sx={PRINTER_LINK_SX} />
              {description && ` · ${description}`}
            </Fragment>
          )
        })}
      </Box>
    </Typography>
  )
}

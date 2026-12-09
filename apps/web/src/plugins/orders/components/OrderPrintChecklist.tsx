/**
 * The checklist an order's prints render as: one full-width row per print group,
 * with its plate thumbnail, its name, a progress bar with the printer that has
 * the part, and its actions. The bar fills live while a copy prints, its printing
 * part striped and moving (`summarizeOrderPrintGroupProgress`).
 *
 * Used by both the orders list (`OrderListCard`) and the order detail page
 * (`OrderCard`), which keep their own action sets and pass them in, so the row's
 * shape cannot drift between the two.
 *
 * Every row has the same two action slots (`./OrderPrintActions`): a main
 * button and a menu. Rows share their parent's column tracks through CSS
 * `subgrid`, so the bars, main buttons and menus line up down the list and
 * every main button takes the width of the widest. On a phone the row becomes a
 * fixed two-line layout instead: thumbnail and name, then the bar with the two
 * slots beside it as icons.
 */
import type { ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/joy'
import { ProgressBar } from '../../../components/ProgressBar'
import { usePrinterStatuses } from '../../../hooks/usePrinterStatuses'
import { formatLibraryFileName } from '../../../lib/libraryDisplay'
import { useTr } from '../../../localization/i18n'
import {
  summarizeOrderPrintGroupProgress,
  type OrderPrintGroup,
  type OrderPrintGroupNotice
} from '../ordersViewHelpers'
import { ORDER_PRINT_ACTION_SLOT } from './OrderPrintActions'
import { OrderPrintPrinterLine } from './OrderPrintPrinterLine'
import { OrderPrintPlateName, OrderPrintPlateThumb } from './OrderShared'

/**
 * Thumbnail, name, progress, main button, menu. The progress track is bounded
 * so the name keeps the spare width.
 */
const CHECKLIST_COLUMNS = 'auto minmax(0, 1fr) minmax(10rem, 15rem) auto auto'

/** Joy colour each notice is written in, matching the chips these notices replaced. */
const NOTICE_COLORS: Record<OrderPrintGroupNotice, 'danger' | 'warning' | 'primary'> = {
  'missing-file': 'danger',
  'awaiting-confirmation': 'warning',
  active: 'primary'
}

/**
 * The grid that holds an order's print rows, with column headings above it from
 * `sm` up (on a phone each row is self-explanatory and the headings would only
 * cost height).
 */
export function OrderPrintChecklist({ children }: { children: ReactNode }) {
  const { tr } = useTr()

  return (
    <Box
      role="list"
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: CHECKLIST_COLUMNS },
        columnGap: 1.5
      }}
    >
      <Box
        aria-hidden
        sx={{
          display: { xs: 'none', sm: 'grid' },
          gridColumn: '1 / -1',
          gridTemplateColumns: 'subgrid',
          pb: 0.5
        }}
      >
        <Typography level="body-xs" textColor="text.tertiary" sx={{ gridColumn: 2 }}>
          {tr('orders.cards.column-part')}
        </Typography>
        <Typography level="body-xs" textColor="text.tertiary" sx={{ gridColumn: 3 }}>
          {tr('orders.cards.column-progress')}
        </Typography>
      </Box>
      {children}
    </Box>
  )
}

/**
 * One print group as a checklist row.
 *
 * @param group The print group the row describes.
 * @param detail An optional single line under the plate name (notes, the last
 *   printer). It never wraps, so every row keeps the same height.
 * @param primaryAction The main button (`OrderPrintPrimaryAction`), or nothing.
 * @param menu The secondary-actions menu (`OrderPrintMoreMenu`), or nothing.
 *   Both slots keep their width when empty, so rows stay aligned.
 */
export function OrderPrintChecklistRow({
  group,
  detail,
  primaryAction,
  menu
}: {
  group: OrderPrintGroup
  detail?: string | null
  primaryAction: ReactNode
  menu: ReactNode
}) {
  const { tr } = useTr()
  // Only stage and progress are read, so telemetry updates need not re-render the row.
  const statuses = usePrinterStatuses({ ignoreTelemetry: true })
  const progress = summarizeOrderPrintGroupProgress(group, statuses)

  /** The visible text of one notice, from the same catalog keys the old chips used. */
  const noticeLabel = (notice: OrderPrintGroupNotice): string => {
    if (notice === 'missing-file') return tr('orders.shared.missing-file')
    if (notice === 'awaiting-confirmation') return tr('orders.cards.awaiting-confirmation', { count: group.awaitingConfirmation })
    return tr('orders.shared.progress-active', { count: group.active })
  }

  return (
    <Box
      role="listitem"
      sx={{
        display: 'grid',
        gridColumn: '1 / -1',
        // A phone gets its own three-column grid; from sm up the row adopts the
        // list's tracks so every row's columns line up.
        gridTemplateColumns: { xs: 'auto minmax(0, 1fr) auto auto', sm: 'subgrid' },
        columnGap: { xs: 1, sm: 1.5 },
        rowGap: 1,
        alignItems: 'center',
        py: 1,
        borderTop: '1px solid',
        borderColor: 'divider'
      }}
    >
      {/* Thumbnail */}
      <Box sx={{ gridColumn: 1, gridRow: 1, display: 'flex' }}>
        <OrderPrintPlateThumb
          libraryFileId={group.libraryFileId}
          plate={group.plate}
          fileAvailable={group.fileAvailable}
          projectFilamentOverrides={group.projectFilamentOverrides}
        />
      </Box>

      {/* Part name, plate, and the optional detail line */}
      <Box sx={{ gridColumn: { xs: '2 / -1', sm: 2 }, gridRow: 1, minWidth: 0 }}>
        <Typography level="title-sm" noWrap>{formatLibraryFileName(group.libraryFileName)}</Typography>
        <OrderPrintPlateName
          libraryFileId={group.libraryFileId}
          plate={group.plate}
          fileAvailable={group.fileAvailable}
        />
        {detail && (
          <Typography level="body-xs" textColor="text.tertiary" noWrap title={detail}>
            {detail}
          </Typography>
        )}
      </Box>

      {/* Progress: the done count and any notices, over the bar, then which printer has the part */}
      <Box
        sx={{
          gridColumn: { xs: '1 / 3', sm: 3 },
          gridRow: { xs: 2, sm: 1 },
          minWidth: 0
        }}
      >
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', minWidth: 0 }}>
          <Typography level="body-xs" noWrap sx={{ flexShrink: 0 }}>
            {tr('orders.shared.progress-done', { completed: group.completed, total: group.total })}
          </Typography>
          {progress.notices.length > 0 && (
            <Typography level="body-xs" noWrap sx={{ minWidth: 0 }}>
              {progress.notices.map((notice, index) => (
                <Typography key={notice} textColor={`${NOTICE_COLORS[notice]}.plainColor`}>
                  {index > 0 ? ' · ' : ''}{noticeLabel(notice)}
                </Typography>
              ))}
            </Typography>
          )}
        </Stack>
        <ProgressBar
          size="sm"
          value={progress.percent}
          inFlight={progress.motion ? { from: progress.settledPercent, paused: progress.motion === 'paused' } : null}
          color={progress.complete ? 'success' : 'primary'}
          sx={{ mt: 0.5 }}
        />
        <OrderPrintPrinterLine activity={group.printerActivity} />
      </Box>

      {/* Main button: an icon on a phone, a labelled button filling the shared column from sm up */}
      <Box
        sx={{
          gridColumn: { xs: 3, sm: 4 },
          gridRow: { xs: 2, sm: 1 },
          display: 'flex',
          minWidth: { xs: ORDER_PRINT_ACTION_SLOT, sm: 0 }
        }}
      >
        {primaryAction}
      </Box>

      {/* Menu of the other actions */}
      <Box
        sx={{
          gridColumn: { xs: 4, sm: 5 },
          gridRow: { xs: 2, sm: 1 },
          display: 'flex',
          minWidth: ORDER_PRINT_ACTION_SLOT
        }}
      >
        {menu}
      </Box>
    </Box>
  )
}

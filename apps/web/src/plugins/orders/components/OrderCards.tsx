/**
 * Order and template card components for the orders plugin.
 *
 * Owns the list-row order card (`OrderListCard`), the order-detail card
 * (`OrderCard`), and the template detail card (`TemplateDetailCard`). Both order
 * cards lay their prints out through the shared checklist in
 * `./OrderPrintChecklist` with the same row actions from `./OrderPrintActions`, and
 * compose the leaf components from `./OrderShared` and the pure transforms from
 * `../ordersViewHelpers`.
 */
import { useMemo } from 'react'
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  IconButton,
  Sheet,
  Stack,
  Tooltip,
  Typography
} from '@mui/joy'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import PlaylistAddRoundedIcon from '@mui/icons-material/PlaylistAddRounded'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'
import type { LibraryFile, Order, OrderTemplate } from '@printstream/shared'
import { formatDateTime } from '../../../lib/time'
import { useTr } from '../../../localization/i18n'
import {
  countTemplateCopies,
  countTemplateFiles,
  countTemplateVariantCopies,
  groupOrderPrints,
  stopEventPropagation,
  type OrderPrintGroup,
  type OrderPrintLauncher
} from '../ordersViewHelpers'
import {
  OrderProgressChips,
  OrderRowMenu,
  OrderSelectedVariantChips,
  TemplateItemSummary
} from './OrderShared'
import { OrderPrintChecklist, OrderPrintChecklistRow } from './OrderPrintChecklist'
import {
  OrderPrintMoreMenu,
  OrderPrintPrimaryAction,
  type OrderPrintActionProps
} from './OrderPrintActions'

export function OrderListCard({
  order,
  filesById,
  onOpenOrder,
  onStartPrint,
  onConfirmPrint,
  onManualComplete,
  onReopenPrint,
  onEditOrder,
  onDeleteOrder,
  onToggleOrderStatus,
  pendingConfirmPrintId,
  pendingManualPrintId,
  pendingReopenPrintId,
  pendingDeleteOrderId,
  pendingEditOrderId,
  pendingOrderId,
  canManageOrders,
  canStartOrderPrint
}: {
  order: Order
  filesById: Map<string, LibraryFile>
  onOpenOrder: (orderId: string) => void
  onStartPrint: OrderPrintLauncher
  onConfirmPrint: (printId: string) => void
  onManualComplete: (printId: string) => void
  onReopenPrint: (printId: string) => void
  onEditOrder: (order: Order) => void
  onDeleteOrder: (orderId: string) => void
  onToggleOrderStatus: (orderId: string, status: 'active' | 'completed') => void
  pendingConfirmPrintId: string | null
  pendingManualPrintId: string | null
  pendingReopenPrintId: string | null
  pendingDeleteOrderId: string | null
  pendingEditOrderId: string | null
  pendingOrderId: string | null
  canManageOrders: boolean
  canStartOrderPrint: boolean
}) {
  const { tr } = useTr()
  const groupedPrints = useMemo(() => groupOrderPrints(order.prints), [order.prints])

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.25}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'flex-start' }}>
            <Box sx={{ minWidth: 0 }}>
              <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Typography level="title-lg">{order.name}</Typography>
                <Chip size="sm" color={order.status === 'completed' ? 'success' : 'primary'} variant="soft">
                  {order.status === 'completed' ? tr('orders.cards.status-completed') : tr('orders.cards.status-active')}
                </Chip>
                {order.templateCode && <Chip size="sm" variant="soft">{order.templateCode}</Chip>}
              </Stack>
              <Typography level="body-sm" textColor="text.secondary">{tr('orders.routes.from-template', { name: order.templateName })}</Typography>
              {order.notes && <Typography level="body-sm" textColor="text.tertiary">{order.notes}</Typography>}
            </Box>
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }} alignItems="center">
              <Button size="sm" startDecorator={<FolderOpenRoundedIcon />} onClick={() => onOpenOrder(order.id)}>
                {tr('orders.cards.open-order')}
              </Button>
              <OrderRowMenu
                order={order}
                onEditOrder={onEditOrder}
                onDeleteOrder={onDeleteOrder}
                onToggleOrderStatus={onToggleOrderStatus}
                pendingDeleteOrderId={pendingDeleteOrderId}
                pendingEditOrderId={pendingEditOrderId}
                pendingOrderId={pendingOrderId}
                canManageOrders={canManageOrders}
              />
            </Stack>
          </Stack>

          <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }}>
            <OrderProgressChips order={order} compact />
            <OrderSelectedVariantChips order={order} compact />
            <Chip size="sm" variant="soft">{tr('orders.routes.updated-at', { date: formatDateTime(order.updatedAt) })}</Chip>
          </Stack>

          <OrderPrintChecklist>
            {groupedPrints.map((group) => {
              const actionProps: OrderPrintActionProps = {
                orderId: order.id,
                group,
                file: group.libraryFileId ? filesById.get(group.libraryFileId) ?? null : null,
                orderIsActive: order.status === 'active',
                onStartPrint,
                onConfirmPrint,
                onManualComplete,
                onReopenPrint,
                pendingConfirmPrintId,
                pendingManualPrintId,
                pendingReopenPrintId,
                canManageOrders,
                canStartOrderPrint
              }
              return (
                <OrderPrintChecklistRow
                  key={group.key}
                  group={group}
                  detail={group.notes}
                  primaryAction={<OrderPrintPrimaryAction {...actionProps} />}
                  menu={<OrderPrintMoreMenu {...actionProps} />}
                />
              )
            })}
          </OrderPrintChecklist>
        </Stack>
      </CardContent>
    </Card>
  )
}

export function TemplateDetailCard({
  template,
  onCreateOrder,
  onEdit,
  onDelete,
  pendingDelete,
  canManageOrders
}: {
  template: OrderTemplate
  onCreateOrder: () => void
  onEdit: () => void
  onDelete: () => void
  pendingDelete: boolean
  canManageOrders: boolean
}) {
  const { tr } = useTr()
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.25}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'flex-start' }}>
            <Box sx={{ minWidth: 0 }}>
              <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Typography level="title-lg">{template.name}</Typography>
                {template.code && <Chip size="sm" variant="soft">{template.code}</Chip>}
              </Stack>
              {template.description && <Typography level="body-sm" textColor="text.secondary">{template.description}</Typography>}
            </Box>
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }} onClick={stopEventPropagation} onKeyDown={stopEventPropagation}>
              <Button size="sm" startDecorator={<PlaylistAddRoundedIcon />} disabled={!canManageOrders} onClick={onCreateOrder}>{tr('orders.cards.create-order')}</Button>
              <Button size="sm" variant="soft" startDecorator={<EditRoundedIcon />} disabled={!canManageOrders} onClick={onEdit}>{tr('common.edit')}</Button>
              <Button size="sm" variant="plain" color="danger" disabled={!canManageOrders} loading={pendingDelete} onClick={onDelete}>{tr('common.delete')}</Button>
            </Stack>
          </Stack>

          <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }}>
            <Chip size="sm" variant="soft">{tr('orders.cards.variant-count', { count: template.variants.length })}</Chip>
            <Chip size="sm" variant="soft">{tr('orders.cards.plate-count', { count: template.items.length })}</Chip>
            <Chip size="sm" variant="soft">{tr('orders.cards.copy-count', { count: countTemplateCopies(template) })}</Chip>
            <Chip size="sm" variant="soft">{tr('orders.cards.file-count', { count: countTemplateFiles(template) })}</Chip>
            <Chip size="sm" variant="soft">{tr('orders.routes.updated-at', { date: formatDateTime(template.updatedAt) })}</Chip>
          </Stack>

          <Stack spacing={1}>
            {template.variants.map((variant) => (
              <Sheet key={variant.id} variant="soft" sx={{ p: 1.25, borderRadius: 'md' }}>
                <Stack spacing={1}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }}>
                    <Typography level="title-sm">{variant.name}</Typography>
                    <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }}>
                      <Chip size="sm" variant="soft">{tr('orders.cards.plate-count', { count: variant.items.length })}</Chip>
                      <Chip size="sm" variant="soft">{tr('orders.cards.copy-count', { count: countTemplateVariantCopies(variant) })}</Chip>
                    </Stack>
                  </Stack>
                  <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                    {variant.items.map((item) => (
                      <TemplateItemSummary key={item.id} templateItem={item} />
                    ))}
                  </Stack>
                </Stack>
              </Sheet>
            ))}
          </Stack>

          {template.notesTemplate && (
            <Sheet variant="soft" sx={{ p: 1.25, borderRadius: 'md' }}>
              <Typography level="body-xs" textColor="text.tertiary">{tr('orders.cards.default-notes')}</Typography>
              <Typography level="body-sm">{template.notesTemplate}</Typography>
            </Sheet>
          )}
        </Stack>
      </CardContent>
    </Card>
  )
}

export function OrderCard({
  order,
  filesById,
  onStartPrint,
  onConfirmPrint,
  onManualComplete,
  onReopenPrint,
  onEdit,
  onToggleComplete,
  onDelete,
  pendingConfirmPrintId,
  pendingManualPrintId,
  pendingReopenPrintId,
  pendingDeleteOrderId,
  pendingEditOrderId,
  pendingOrderId,
  canManageOrders,
  canStartOrderPrint,
  hideIdentityHeading = false
}: {
  order: Order
  filesById: Map<string, LibraryFile>
  onStartPrint: OrderPrintLauncher
  onConfirmPrint: (printId: string) => void
  onManualComplete: (printId: string) => void
  onReopenPrint: (printId: string) => void
  onEdit: () => void
  onToggleComplete: (status: 'active' | 'completed') => void
  onDelete: () => void
  pendingConfirmPrintId: string | null
  pendingManualPrintId: string | null
  pendingReopenPrintId: string | null
  pendingDeleteOrderId: string | null
  pendingEditOrderId: string | null
  pendingOrderId: string | null
  canManageOrders: boolean
  canStartOrderPrint: boolean
  hideIdentityHeading?: boolean
}) {
  const { tr } = useTr()
  const groupedPrints = useMemo(() => groupOrderPrints(order.prints), [order.prints])

  /**
   * The one detail line under a print's name on the detail page: its notes, then
   * which printer last ran it and when it finished. One whole catalog line per
   * printer/finish case, so translators can order printer and finish freely.
   */
  const formatOrderPrintDetail = (group: OrderPrintGroup): string | null => {
    let printerLine: string | null = null
    if (group.latestFinishedAt) {
      printerLine = group.latestStartedPrinterName
        ? tr('orders.cards.printer-last-finish', { printer: group.latestStartedPrinterName, date: formatDateTime(group.latestFinishedAt) })
        : tr('orders.cards.printer-not-recorded-last-finish', { date: formatDateTime(group.latestFinishedAt) })
    } else if (group.latestStartedPrinterName) {
      printerLine = tr('orders.cards.printer', { printer: group.latestStartedPrinterName })
    }
    const parts = [group.notes, printerLine].filter((part): part is string => Boolean(part))
    return parts.length > 0 ? parts.join(' • ') : null
  }

  return (
    <Card variant="soft">
      <CardContent>
        <Stack spacing={1.25}>
          <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="flex-start">
            <Box sx={{ minWidth: 0, flex: 1 }}>
              {!hideIdentityHeading && (
                <>
                  <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                    <Typography level="title-lg">{order.name}</Typography>
                    <Chip size="sm" color={order.status === 'completed' ? 'success' : 'primary'} variant="soft">
                      {order.status === 'completed' ? tr('orders.cards.status-completed') : tr('orders.cards.status-active')}
                    </Chip>
                    {order.templateCode && <Chip size="sm" variant="outlined">{order.templateCode}</Chip>}
                  </Stack>
                  <Typography level="body-sm" textColor="text.secondary">
                    {tr('orders.routes.from-template', { name: order.templateName })}
                  </Typography>
                </>
              )}
              {hideIdentityHeading && (
                <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                  <Chip size="sm" color={order.status === 'completed' ? 'success' : 'primary'} variant="soft">
                    {order.status === 'completed' ? tr('orders.cards.status-completed') : tr('orders.cards.status-active')}
                  </Chip>
                  {order.templateCode && <Chip size="sm" variant="outlined">{order.templateCode}</Chip>}
                </Stack>
              )}
              {order.notes && <Typography level="body-sm" sx={{ mt: hideIdentityHeading ? 0 : 0.5 }}>{order.notes}</Typography>}
            </Box>
            <Stack direction="row" spacing={0.5} alignItems="flex-start">
              <Tooltip title={tr('orders.cards.edit-details')}>
                <IconButton
                  size="sm"
                  variant="plain"
                  disabled={!canManageOrders}
                  loading={pendingEditOrderId === order.id}
                  onClick={onEdit}
                >
                  <EditRoundedIcon />
                </IconButton>
              </Tooltip>
              <Tooltip title={tr('orders.view.delete-order')}>
                <IconButton
                  size="sm"
                  variant="plain"
                  color="danger"
                  disabled={!canManageOrders}
                  loading={pendingDeleteOrderId === order.id}
                  onClick={onDelete}
                >
                  <DeleteRoundedIcon />
                </IconButton>
              </Tooltip>
              {order.status === 'active' ? (
                <Button
                  size="sm"
                  variant="soft"
                  startDecorator={<TaskAltRoundedIcon />}
                  disabled={!canManageOrders}
                  loading={pendingOrderId === order.id}
                  onClick={() => onToggleComplete('completed')}
                >
                  {tr('orders.shared.mark-complete')}
                </Button>
              ) : (
                <Button size="sm" variant="plain" disabled={!canManageOrders} loading={pendingOrderId === order.id} onClick={() => onToggleComplete('active')}>
                  {tr('orders.shared.reopen')}
                </Button>
              )}
            </Stack>
          </Stack>

          <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }}>
            <Chip size="sm" variant="soft">{tr('orders.shared.progress-done', { completed: order.progress.completed, total: order.progress.total })}</Chip>
            <OrderSelectedVariantChips order={order} compact />
            {order.progress.awaitingConfirmation > 0 && (
              <Chip size="sm" color="warning" variant="soft">{tr('orders.cards.awaiting-confirmation', { count: order.progress.awaitingConfirmation })}</Chip>
            )}
            {order.progress.active > 0 && (
              <Chip size="sm" color="primary" variant="soft">{tr('orders.shared.progress-active', { count: order.progress.active })}</Chip>
            )}
            {order.progress.pending > 0 && (
              <Chip size="sm" color="neutral" variant="soft">{tr('orders.cards.remaining', { count: order.progress.pending })}</Chip>
            )}
          </Stack>

          <OrderPrintChecklist>
            {groupedPrints.map((group) => {
              const actionProps: OrderPrintActionProps = {
                orderId: order.id,
                group,
                file: group.libraryFileId ? filesById.get(group.libraryFileId) ?? null : null,
                orderIsActive: order.status === 'active',
                onStartPrint,
                onConfirmPrint,
                onManualComplete,
                onReopenPrint,
                pendingConfirmPrintId,
                pendingManualPrintId,
                pendingReopenPrintId,
                canManageOrders,
                canStartOrderPrint
              }
              return (
                <OrderPrintChecklistRow
                  key={group.key}
                  group={group}
                  detail={formatOrderPrintDetail(group)}
                  primaryAction={<OrderPrintPrimaryAction {...actionProps} />}
                  menu={<OrderPrintMoreMenu {...actionProps} />}
                />
              )
            })}
          </OrderPrintChecklist>
        </Stack>
      </CardContent>
    </Card>
  )
}

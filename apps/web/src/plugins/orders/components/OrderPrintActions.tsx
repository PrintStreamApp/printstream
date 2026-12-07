/**
 * The actions of one order print row, in the same two slots on every row of the
 * orders list and the order detail page: the part's next step as its main
 * button, and a menu with everything else.
 *
 * A fixed shape is the point. Each part has a different mix of up to five
 * actions, and showing them all as buttons made rows of mismatched colours,
 * widths and orders that wrapped on a phone. The main button follows
 * `pickOrderPrintPrimaryAction` (start, else confirm); the menu lists the rest
 * in a fixed order.
 */
import {
  Box,
  Button,
  Dropdown,
  IconButton,
  ListItemDecorator,
  Menu,
  MenuButton,
  MenuItem,
  Tooltip
} from '@mui/joy'
import FactCheckRoundedIcon from '@mui/icons-material/FactCheckRounded'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'
import UndoRoundedIcon from '@mui/icons-material/UndoRounded'
import type { ReactNode } from 'react'
import type { LibraryFile } from '@printstream/shared'
import { PluginSlot } from '../../../plugin/PluginSlot'
import { formatLibraryFileName } from '../../../lib/libraryDisplay'
import { useTr } from '../../../localization/i18n'
import {
  pickOrderPrintPrimaryAction,
  type OrderPrintGroup,
  type OrderPrintLauncher
} from '../ordersViewHelpers'
import { useLibraryPlateLabel } from './OrderShared'

/** Everything a print row's actions need: the group, its file, and the order's handlers and pending state. */
export interface OrderPrintActionProps {
  orderId: string
  group: OrderPrintGroup
  /** The group's library file, or null when it is missing or not loaded. */
  file: LibraryFile | null
  orderIsActive: boolean
  onStartPrint: OrderPrintLauncher
  onConfirmPrint: (printId: string) => void
  onManualComplete: (printId: string) => void
  onReopenPrint: (printId: string) => void
  pendingConfirmPrintId: string | null
  pendingManualPrintId: string | null
  pendingReopenPrintId: string | null
  canManageOrders: boolean
  canStartOrderPrint: boolean
}

/** Width of Joy's small `IconButton`, which the phone layout reserves for each slot so bars stay one length. */
export const ORDER_PRINT_ACTION_SLOT = '2rem'

/** True when the group's next copy can be started or queued from this row. */
function canLaunch({ group, file, canStartOrderPrint }: OrderPrintActionProps): boolean {
  return canStartOrderPrint && Boolean(file) && group.fileAvailable
}

/** Starts the group's next copy through the order's print launcher. */
function startPrint({ group, file, onStartPrint }: OrderPrintActionProps): void {
  if (!file || !group.startablePrint) return
  onStartPrint(file, group.startablePrint.id, group.plate, group.startablePrint.projectFilamentOverrides)
}

/**
 * A main button that is an icon on a phone (it shares the progress bar's line)
 * and labelled from `sm` up, where it fills the shared action column so every
 * row's button is the same width.
 */
function ResponsivePrimaryButton({
  label,
  icon,
  color,
  disabled,
  loading,
  onClick
}: {
  label: string
  icon: ReactNode
  color: 'primary' | 'success'
  disabled: boolean
  loading: boolean
  onClick: () => void
}) {
  return (
    <>
      <Tooltip title={label}>
        <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
          <IconButton size="sm" variant="solid" color={color} aria-label={label} disabled={disabled} loading={loading} onClick={onClick}>
            {icon}
          </IconButton>
        </Box>
      </Tooltip>
      <Button
        size="sm"
        variant="solid"
        color={color}
        startDecorator={icon}
        disabled={disabled}
        loading={loading}
        onClick={onClick}
        sx={{ display: { xs: 'none', sm: 'inline-flex' }, width: '100%', whiteSpace: 'nowrap' }}
      >
        {label}
      </Button>
    </>
  )
}

/** The row's main button: start the next copy, or confirm a finished one. Renders nothing for a finished part. */
export function OrderPrintPrimaryAction(props: OrderPrintActionProps) {
  const { tr } = useTr()
  const { group, orderIsActive, canManageOrders, pendingConfirmPrintId, onConfirmPrint } = props
  const action = pickOrderPrintPrimaryAction(group, orderIsActive, canLaunch(props))

  if (action === 'start') {
    return (
      <ResponsivePrimaryButton
        label={tr('orders.cards.start-print')}
        icon={<PrintRoundedIcon />}
        color="primary"
        disabled={!canLaunch(props)}
        loading={false}
        onClick={() => startPrint(props)}
      />
    )
  }

  if (action === 'confirm' && group.confirmablePrint) {
    const printId = group.confirmablePrint.id
    return (
      <ResponsivePrimaryButton
        label={group.awaitingConfirmation > 1 ? tr('orders.cards.confirm-one-good') : tr('orders.cards.confirm-good')}
        icon={<FactCheckRoundedIcon />}
        color="success"
        disabled={!canManageOrders}
        loading={pendingConfirmPrintId === printId}
        onClick={() => onConfirmPrint(printId)}
      />
    )
  }

  return null
}

/**
 * The row's menu of secondary actions, in a fixed order: confirm (when the main
 * button is busy starting prints), the print-queue plugin's add-to-queue, mark
 * one copy done, and undo the last done copy. Renders nothing when no action
 * applies, and the row keeps the slot's width.
 */
export function OrderPrintMoreMenu(props: OrderPrintActionProps) {
  const { tr } = useTr()
  const {
    orderId,
    group,
    orderIsActive,
    canManageOrders,
    onConfirmPrint,
    onManualComplete,
    onReopenPrint,
    pendingConfirmPrintId,
    pendingManualPrintId,
    pendingReopenPrintId
  } = props
  const primary = pickOrderPrintPrimaryAction(group, orderIsActive, canLaunch(props))
  // The menu is named for its part and plate, since one file's plates share a name.
  const plateLabel = useLibraryPlateLabel(group.libraryFileId, group.plate, group.fileAvailable)
  const menuName = tr('orders.shared.plate-from-file', { plate: plateLabel, file: formatLibraryFileName(group.libraryFileName) })

  // Each entry is shown only when it applies; confirm moves here when the main button is taken by start.
  const confirmablePrint = primary !== 'confirm' ? group.confirmablePrint : null
  const queueablePrint = orderIsActive ? group.startablePrint : null
  const { manuallyCompletablePrint, reopenablePrint } = group

  if (!confirmablePrint && !queueablePrint && !manuallyCompletablePrint && !reopenablePrint) return null

  return (
    <Dropdown>
      <MenuButton
        slots={{ root: IconButton }}
        slotProps={{
          root: {
            size: 'sm',
            variant: 'plain',
            color: 'neutral',
            'aria-label': tr('orders.shared.order-actions', { name: menuName })
          }
        }}
      >
        <MoreVertIcon />
      </MenuButton>
      <Menu placement="bottom-end" size="sm">
        {confirmablePrint && (
          <MenuItem
            disabled={!canManageOrders || pendingConfirmPrintId === confirmablePrint.id}
            onClick={() => onConfirmPrint(confirmablePrint.id)}
          >
            <ListItemDecorator><FactCheckRoundedIcon /></ListItemDecorator>
            {group.awaitingConfirmation > 1 ? tr('orders.cards.confirm-one-good') : tr('orders.cards.confirm-good')}
          </MenuItem>
        )}
        {/* Optional "Add to queue" (print-queue plugin, which renders a MenuItem), linked to this order. */}
        {queueablePrint && (
          <PluginSlot
            name="orders.itemActions"
            context={{
              libraryFileId: group.libraryFileId,
              fileName: group.libraryFileName,
              plate: group.plate,
              orderId,
              orderPrintId: queueablePrint.id,
              disabled: !canLaunch(props)
            }}
          />
        )}
        {manuallyCompletablePrint && (
          <MenuItem
            disabled={!canManageOrders || pendingManualPrintId === manuallyCompletablePrint.id}
            onClick={() => onManualComplete(manuallyCompletablePrint.id)}
          >
            <ListItemDecorator><TaskAltRoundedIcon /></ListItemDecorator>
            {group.total > 1 ? tr('orders.cards.mark-one-done') : tr('orders.cards.mark-done-manually')}
          </MenuItem>
        )}
        {reopenablePrint && (
          <MenuItem
            disabled={!canManageOrders || pendingReopenPrintId === reopenablePrint.id}
            onClick={() => onReopenPrint(reopenablePrint.id)}
          >
            <ListItemDecorator><UndoRoundedIcon /></ListItemDecorator>
            {group.total > 1 ? tr('orders.cards.unmark-one-done') : tr('orders.cards.unmark-done')}
          </MenuItem>
        )}
      </Menu>
    </Dropdown>
  )
}

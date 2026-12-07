/**
 * Slot component for `orders.itemActions`. Adds an "Add to queue" action to an
 * order item's actions, linking the queued print back to its order
 * print so dispatching from the queue advances the order. Directly-printable files open
 * the add dialog; an unsliced project 3MF is sliced first, then queued. The request is
 * recorded in the shared module store; the always-mounted `orders.overlays` host
 * ({@link LibraryAddToQueueHost}) renders the flow, since the order card re-renders.
 *
 * It renders as a `MenuItem`, since the host places it in each order row's actions menu.
 *
 * Cross-plugin by contract: orders exposes the slot + context, the print-queue fills it:
 * neither imports the other.
 */
import { ListItemDecorator, MenuItem } from '@mui/joy'
import PlaylistAddRounded from '@mui/icons-material/PlaylistAddRounded'
import { isDirectPrintableFileName } from '@printstream/shared'
import { useTr } from '../../localization/i18n'
import { requestAddToQueue, requestSliceThenQueue } from './libraryAddStore'

export function OrdersAddToQueueAction(props: Record<string, unknown>) {
  const { tr } = useTr()
  const libraryFileId = typeof props.libraryFileId === 'string' ? props.libraryFileId : null
  const fileName = typeof props.fileName === 'string' ? props.fileName : null
  const orderId = typeof props.orderId === 'string' ? props.orderId : null
  const orderPrintId = typeof props.orderPrintId === 'string' ? props.orderPrintId : null
  const plate = typeof props.plate === 'number' ? props.plate : undefined
  const disabled = Boolean(props.disabled)

  if (!libraryFileId || !fileName || !orderId || !orderPrintId) return null
  const printable = isDirectPrintableFileName(fileName)
  // An unsliced project 3MF: a .3mf that isn't a directly-printable sliced output.
  const unslicedThreeMf = !printable && /\.3mf$/i.test(fileName)
  if (!printable && !unslicedThreeMf) return null

  const enqueue = () => {
    const context = { orderLink: { orderId, orderPrintId }, plate }
    if (printable) requestAddToQueue({ id: libraryFileId, name: fileName }, context)
    else requestSliceThenQueue({ id: libraryFileId, name: fileName }, context)
  }

  return (
    <MenuItem disabled={disabled} onClick={enqueue}>
      <ListItemDecorator><PlaylistAddRounded /></ListItemDecorator>
      {tr('queue.add-to-queue')}
    </MenuItem>
  )
}

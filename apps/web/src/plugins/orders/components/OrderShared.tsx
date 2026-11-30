/**
 * Shared leaf components and the small plate-label hook used across the orders
 * plugin's routes and cards.
 *
 * Owns the presentational primitives that the orders/templates list, detail,
 * and card surfaces all reuse: empty states, the nested detail header /
 * not-found block, the order progress and selected-variant chips, the order row
 * action menu, the template item thumbnail, and the order print plate thumbnail
 * / name. `useLibraryPlateLabel` resolves a 3MF plate's display name from the
 * library plates index.
 *
 * Section headings are NOT here: every section title on this page goes through
 * the app-wide `components/dashboard/PageSectionHeading`, so the orders sections
 * carry the same icon / count / rule as Jobs and Calibration.
 */
import {
  Box,
  Chip,
  Dropdown,
  IconButton,
  ListItemDecorator,
  Menu,
  MenuButton,
  MenuItem,
  Sheet,
  Stack,
  Tooltip,
  Typography
} from '@mui/joy'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import FactCheckRoundedIcon from '@mui/icons-material/FactCheckRounded'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import PlaylistAddRoundedIcon from '@mui/icons-material/PlaylistAddRounded'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'
import type { Order, OrderTemplate, ThreeMfIndex } from '@printstream/shared'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '../../../lib/apiClient'
import { buildApiUrl } from '../../../lib/apiUrl'
import { formatLibraryFileName } from '../../../lib/libraryDisplay'
import { EmptyState } from '../../../components/EmptyState'
import { NestedViewHeader } from '../../../components/NestedViewHeader'
import { SquareMediaFrame } from '../../../components/SquareMediaFrame'
import { useTr } from '../../../localization/i18n'
import { formatProjectFilamentLabel, getVisibleOrderSelectedVariants, stopEventPropagation } from '../ordersViewHelpers'

export function EmptyBlock({
  title,
  message
}: {
  title: string
  message: string
}) {
  return (
    <EmptyState
      icon={<PlaylistAddRoundedIcon />}
      title={title}
      description={message}
    />
  )
}

export function SectionEmptyState({ title, message }: { title: string; message: string }) {
  return (
    <EmptyState
      icon={<FactCheckRoundedIcon />}
      title={title}
      description={message}
      compact
    />
  )
}

export function DetailHeader({
  kind,
  title,
  subtitle,
  onBack
}: {
  kind: 'Order' | 'Template'
  title?: string
  subtitle?: string
  onBack: () => void
}) {
  const { tr } = useTr()
  const rootLabel = kind === 'Order' ? tr('orders.view.title') : tr('orders.view.templates')
  const kindLabel = kind === 'Order' ? tr('orders.shared.order') : tr('orders.shared.template')

  return (
    title && subtitle
      ? (
        <NestedViewHeader
          crumbs={[
            { label: rootLabel, onClick: onBack },
            { label: title }
          ]}
          description={subtitle}
        />
        )
      : (
        <NestedViewHeader
          crumbs={[
            { label: rootLabel, onClick: onBack },
            { label: kindLabel }
          ]}
        />
        )
  )
}

export function DetailNotFound({ kind, loading, onBack }: { kind: 'order' | 'template'; loading: boolean; onBack: () => void }) {
  const { tr } = useTr()
  if (loading) {
    return <Typography level="body-sm" textColor="text.tertiary">{kind === 'order' ? tr('orders.shared.loading-order') : tr('orders.shared.loading-template')}</Typography>
  }
  const unavailable = kind === 'order' ? tr('orders.shared.order-unavailable') : tr('orders.shared.template-unavailable')

  return (
    <Stack spacing={1.5}>
      <NestedViewHeader
        crumbs={[
          { label: kind === 'order' ? tr('orders.view.title') : tr('orders.view.templates'), onClick: onBack },
          { label: kind === 'order' ? tr('orders.shared.order') : tr('orders.shared.template') }
        ]}
        description={unavailable}
      />
      <EmptyState
        icon={<FolderOpenRoundedIcon />}
        title={kind === 'order' ? tr('orders.shared.order-not-found') : tr('orders.shared.template-not-found')}
        description={unavailable}
        compact
      />
    </Stack>
  )
}

export function OrderProgressChips({ order, compact = false }: { order: Order; compact?: boolean }) {
  const { tr } = useTr()
  return (
    <>
      <Chip size={compact ? 'sm' : 'md'} variant="soft">{tr('orders.shared.progress-done', { completed: order.progress.completed, total: order.progress.total })}</Chip>
      {order.progress.awaitingConfirmation > 0 && (
        <Chip size={compact ? 'sm' : 'md'} color="warning" variant="soft">{tr('orders.shared.progress-awaiting', { count: order.progress.awaitingConfirmation })}</Chip>
      )}
      {order.progress.active > 0 && (
        <Chip size={compact ? 'sm' : 'md'} color="primary" variant="soft">{tr('orders.shared.progress-active', { count: order.progress.active })}</Chip>
      )}
      {order.progress.pending > 0 && (
        <Chip size={compact ? 'sm' : 'md'} color="neutral" variant="soft">{tr('orders.shared.progress-left', { count: order.progress.pending })}</Chip>
      )}
    </>
  )
}

export function OrderSelectedVariantChips({ order, compact = false }: { order: Order; compact?: boolean }) {
  const { tr } = useTr()
  const visibleVariants = getVisibleOrderSelectedVariants(order)
  if (visibleVariants.length === 0) return null

  return (
    <>
      {visibleVariants.map((variant) => (
        <Chip key={variant.id} size={compact ? 'sm' : 'md'} variant="soft" color="neutral">
          {tr('orders.shared.variant-quantity', { quantity: variant.quantity, name: variant.templateVariantName })}
        </Chip>
      ))}
    </>
  )
}

export function OrderRowMenu({
  order,
  onEditOrder,
  onDeleteOrder,
  onToggleOrderStatus,
  pendingDeleteOrderId,
  pendingEditOrderId,
  pendingOrderId,
  canManageOrders
}: {
  order: Order
  onEditOrder: (order: Order) => void
  onDeleteOrder: (orderId: string) => void
  onToggleOrderStatus: (orderId: string, status: 'active' | 'completed') => void
  pendingDeleteOrderId: string | null
  pendingEditOrderId: string | null
  pendingOrderId: string | null
  canManageOrders: boolean
}) {
  const { tr } = useTr()
  const deleting = pendingDeleteOrderId === order.id
  const editing = pendingEditOrderId === order.id
  const updating = pendingOrderId === order.id

  return (
    <Box onClick={stopEventPropagation} onKeyDown={stopEventPropagation}>
      <Dropdown>
        <MenuButton
          slots={{ root: IconButton }}
          slotProps={{ root: { size: 'sm', variant: 'plain', color: 'neutral', 'aria-label': tr('orders.shared.order-actions', { name: order.name }) } }}
        >
          <MoreVertIcon />
        </MenuButton>
        <Menu placement="bottom-end">
          <MenuItem disabled={!canManageOrders || editing} onClick={() => onEditOrder(order)}>
            <ListItemDecorator><EditRoundedIcon /></ListItemDecorator>
            {editing ? tr('orders.shared.saving') : tr('common.edit')}
          </MenuItem>
          <MenuItem
            disabled={!canManageOrders || updating}
            onClick={() => onToggleOrderStatus(order.id, order.status === 'active' ? 'completed' : 'active')}
          >
            <ListItemDecorator><TaskAltRoundedIcon /></ListItemDecorator>
            {updating ? tr('orders.shared.updating') : order.status === 'active' ? tr('orders.shared.mark-complete') : tr('orders.shared.reopen')}
          </MenuItem>
          <MenuItem color="danger" disabled={!canManageOrders || deleting} onClick={() => onDeleteOrder(order.id)}>
            <ListItemDecorator><DeleteRoundedIcon /></ListItemDecorator>
            {deleting ? tr('orders.shared.deleting') : tr('common.delete')}
          </MenuItem>
        </Menu>
      </Dropdown>
    </Box>
  )
}

export function TemplateItemSummary({ templateItem }: { templateItem: OrderTemplate['items'][number] }) {
  const { tr } = useTr()
  const fileLabel = formatLibraryFileName(templateItem.libraryFileName)
  const plateLabel = useLibraryPlateLabel(templateItem.libraryFileId, templateItem.plate, templateItem.fileAvailable)
  const title = tr('orders.shared.plate-from-file', { plate: plateLabel, file: fileLabel })

  return (
    <Tooltip
      title={(
        <Stack spacing={0.25}>
          <Typography level="body-sm">{fileLabel}</Typography>
          {!templateItem.fileAvailable && <Typography level="body-xs">{tr('orders.shared.missing-file')}</Typography>}
        </Stack>
      )}
    >
      <Box sx={{ position: 'relative', width: { xs: 88, sm: 112 }, flexShrink: 0 }}>
        <SquareMediaFrame
          contentSx={{
            borderRadius: 'var(--joy-radius-md)',
            borderColor: templateItem.fileAvailable ? 'neutral.outlinedBorder' : 'danger.outlinedBorder',
            backgroundColor: 'background.level2',
            boxShadow: 'sm'
          }}
        >
          {templateItem.libraryFileId && templateItem.fileAvailable ? (
            <Box
              component="img"
              src={buildApiUrl(`/api/library/${templateItem.libraryFileId}/thumbnail?plate=${templateItem.plate}`)}
              alt={title}
              loading="lazy"
              sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          ) : (
            <Stack
              spacing={0.25}
              alignItems="center"
              justifyContent="center"
              sx={{ width: '100%', height: '100%', p: 1, textAlign: 'center' }}
            >
              <Typography level="body-xs" textColor="text.tertiary">{tr('library.plate.label')}</Typography>
              <Typography level="title-sm">{templateItem.plate}</Typography>
            </Stack>
          )}
        </SquareMediaFrame>

        <Chip
          size="sm"
          color="primary"
          variant="solid"
          sx={{ position: 'absolute', top: 8, right: 8, boxShadow: 'sm', pointerEvents: 'none' }}
        >
          {templateItem.quantity}
        </Chip>

        {!templateItem.fileAvailable && (
          <Chip
            size="sm"
            color="danger"
            variant="soft"
            sx={{ position: 'absolute', left: 8, right: 8, bottom: 8, justifyContent: 'center', pointerEvents: 'none' }}
          >
            {tr('orders.shared.missing')}
          </Chip>
        )}
      </Box>
    </Tooltip>
  )
}

export function OrderPrintPlateThumb({
  libraryFileId,
  plate,
  fileAvailable,
  projectFilamentOverrides
}: {
  libraryFileId: string | null
  plate: number
  fileAvailable: boolean
  projectFilamentOverrides: Order['prints'][number]['projectFilamentOverrides']
}) {
  const { tr } = useTr()
  if (!libraryFileId || !fileAvailable) {
    return (
      <Sheet
        variant="soft"
        sx={{
          width: 56,
          minWidth: 56,
          height: 56,
          p: 0.75,
          borderRadius: 'md',
          textAlign: 'center',
          alignSelf: 'flex-start',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        <Typography level="title-sm">{plate}</Typography>
      </Sheet>
    )
  }

  return (
    <Box
      sx={{
        position: 'relative',
        width: 56,
        height: 56,
        borderRadius: 'sm',
        border: '1px solid var(--joy-palette-neutral-700)',
        overflow: 'hidden',
        flexShrink: 0,
        alignSelf: 'flex-start'
      }}
    >
      <Box
        component="img"
        src={buildApiUrl(`/api/library/${libraryFileId}/thumbnail?plate=${plate}`)}
        alt={tr('library.plate.number', { number: plate })}
        loading="lazy"
        sx={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          display: 'block'
        }}
      />

      {projectFilamentOverrides && projectFilamentOverrides.length > 0 && (
        <Box
          sx={{
            position: 'absolute',
            right: 3,
            bottom: 3,
            zIndex: 1,
            borderRadius: '999px',
            px: 0.5,
            py: 0.25,
            backgroundColor: 'rgba(7, 10, 16, 0.62)',
            backdropFilter: 'blur(6px)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            transform: 'scale(0.72)',
            transformOrigin: 'bottom right'
          }}
        >
          <Stack direction="row" spacing={0.5} alignItems="center">
            {projectFilamentOverrides.map((filament) => (
              <Tooltip
                key={`${filament.id}-${filament.color ?? 'none'}`}
                variant="outlined"
                placement="top"
                arrow
                title={formatProjectFilamentLabel(filament)}
              >
                <Box
                  sx={{
                    width: 10,
                    height: 10,
                    borderRadius: '999px',
                    flexShrink: 0,
                    backgroundColor: filament.color ?? 'var(--joy-palette-neutral-500)',
                    boxShadow: '0 0 0 1px rgba(255, 255, 255, 0.18)'
                  }}
                />
              </Tooltip>
            ))}
          </Stack>
        </Box>
      )}
    </Box>
  )
}

export function OrderPrintPlateName({
  libraryFileId,
  plate,
  fileAvailable
}: {
  libraryFileId: string | null
  plate: number
  fileAvailable: boolean
}) {
  const label = useLibraryPlateLabel(libraryFileId, plate, fileAvailable)

  return (
    <Typography
      noWrap
      level="body-xs"
      textColor="text.tertiary"
      title={label}
      sx={{
        display: 'block',
        minWidth: 0,
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap'
      }}
    >
      {label}
    </Typography>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useLibraryPlateLabel(libraryFileId: string | null, plate: number, fileAvailable: boolean): string {
  const { tr } = useTr()
  const platesQuery = useQuery<ThreeMfIndex>({
    queryKey: ['library-plates', libraryFileId],
    queryFn: ({ signal }) => apiFetch<ThreeMfIndex>(`/api/library/${libraryFileId}/plates`, { signal }),
    enabled: Boolean(libraryFileId && fileAvailable),
    staleTime: 60_000
  })

  const resolvedPlate = platesQuery.data?.plates.find((entry) => entry.index === plate)
  return resolvedPlate?.name?.trim() || tr('library.plate.number', { number: plate })
}

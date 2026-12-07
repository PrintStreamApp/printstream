/**
 * Route-level components for the orders plugin.
 *
 * Owns the three section routes mounted by `OrdersView`, the orders list
 * (`OrdersListRoute`), the templates list (`TemplatesListRoute`), and the
 * single-order detail (`OrderDetailRoute`), plus the shared `OrdersTableSection`
 * that renders an active/completed orders table (toolbar, pagination, and order
 * cards). These compose the shared leaves from `./OrderShared`, the cards from
 * `./OrderCards`, and the pure transforms from `../ordersViewHelpers`.
 *
 * Neither list route renders a heading for the route itself: `OrdersView` owns
 * the page heading, the Orders/Templates switch, and the create action for
 * whichever route is showing. What these routes title is their own sections.
 */
import {
  Button,
  Chip,
  FormControl,
  Input,
  Option,
  Select,
  Stack
} from '@mui/joy'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import PendingActionsRoundedIcon from '@mui/icons-material/PendingActionsRounded'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'
import type { LibraryFile, Order, OrderTemplate } from '@printstream/shared'
import { type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { type DirectorySortDirection } from '../../../components/DirectoryControls'
import { DirectoryPrimaryToolbar } from '../../../components/DirectoryToolbar'
import { NestedViewHeader } from '../../../components/NestedViewHeader'
import { PageSectionHeading, pageSectionStackSpacing } from '../../../components/dashboard/PageSectionHeading'
import { PaginatedSection } from '../../../components/PaginationFooter'
import { formatDateTime } from '../../../lib/time'
import { useTr } from '../../../localization/i18n'
import {
  LIST_PAGE_SIZE_OPTIONS,
  orderSortOptions,
  type OrderListPrintLauncher,
  type OrderSortValue
} from '../ordersViewHelpers'
import {
  DetailHeader,
  DetailNotFound,
  EmptyBlock,
  SectionEmptyState
} from './OrderShared'
import { OrderCard, OrderListCard, TemplateDetailCard } from './OrderCards'

export function OrdersListRoute({
  orders,
  openOrders,
  completedOrders,
  filteredOpenOrders,
  visibleOpenOrders,
  safeActiveOrdersPage,
  activeOrdersPageCount,
  activeOrdersPageSize,
  activeOrderSearch,
  onActiveOrderSearchChange,
  onActiveOrdersPageChange,
  onActiveOrdersPageSizeChange,
  activeSortDirection,
  activeSortValue,
  onActiveSortDirectionChange,
  onActiveSortValueChange,
  filteredCompletedOrders,
  visibleCompletedOrders,
  safeCompletedOrdersPage,
  completedOrdersPageCount,
  completedOrdersPageSize,
  completedOrderSearch,
  onCompletedOrderSearchChange,
  onCompletedOrdersPageChange,
  onCompletedOrdersPageSizeChange,
  completedSortDirection,
  completedSortValue,
  onCompletedSortDirectionChange,
  onCompletedSortValueChange,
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
  canStartOrderPrint,
  loading
}: {
  orders: Order[]
  openOrders: Order[]
  completedOrders: Order[]
  filteredOpenOrders: Order[]
  visibleOpenOrders: Order[]
  safeActiveOrdersPage: number
  activeOrdersPageCount: number
  activeOrdersPageSize: number
  activeOrderSearch: string
  onActiveOrderSearchChange: (value: string) => void
  onActiveOrdersPageChange: (page: number) => void
  onActiveOrdersPageSizeChange: (value: number) => void
  activeSortDirection: DirectorySortDirection
  activeSortValue: OrderSortValue
  onActiveSortDirectionChange: (direction: DirectorySortDirection) => void
  onActiveSortValueChange: (value: OrderSortValue) => void
  filteredCompletedOrders: Order[]
  visibleCompletedOrders: Order[]
  safeCompletedOrdersPage: number
  completedOrdersPageCount: number
  completedOrdersPageSize: number
  completedOrderSearch: string
  onCompletedOrderSearchChange: (value: string) => void
  onCompletedOrdersPageChange: (page: number) => void
  onCompletedOrdersPageSizeChange: (value: number) => void
  completedSortDirection: DirectorySortDirection
  completedSortValue: OrderSortValue
  onCompletedSortDirectionChange: (direction: DirectorySortDirection) => void
  onCompletedSortValueChange: (value: OrderSortValue) => void
  filesById: Map<string, LibraryFile>
  onOpenOrder: (orderId: string) => void
  onStartPrint: OrderListPrintLauncher
  onConfirmPrint: (orderId: string, printId: string) => void
  onManualComplete: (orderId: string, printId: string) => void
  onReopenPrint: (orderId: string, printId: string) => void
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
  loading: boolean
}) {
  const { tr } = useTr()
  return (
    // No wrapper heading above the two tables: the page heading plus the Orders/Templates switch
    // already name this route, and the open/completed counts it used to restate now sit on the
    // sections themselves. The "New order" action lives beside the page heading (`OrdersView`).
    <Stack spacing={pageSectionStackSpacing}>
      {orders.length === 0 && !loading ? (
        <EmptyBlock
          title={tr('orders.routes.no-orders-title')}
          message={tr('orders.routes.no-orders-message')}
        />
      ) : (
        <Stack spacing={pageSectionStackSpacing}>
          <OrdersTableSection
            icon={<PendingActionsRoundedIcon />}
            title={tr('orders.routes.active-title')}
            description={tr('orders.routes.active-description')}
            count={openOrders.length}
            orders={filteredOpenOrders}
            visibleOrders={visibleOpenOrders}
            page={safeActiveOrdersPage}
            pageCount={activeOrdersPageCount}
            pageSize={activeOrdersPageSize}
            searchValue={activeOrderSearch}
            searchPlaceholder={tr('orders.routes.active-search-placeholder')}
            emptyMessage={tr('orders.routes.active-empty')}
            filteredEmptyMessage={tr('orders.routes.active-filtered-empty')}
            onSearchChange={onActiveOrderSearchChange}
            onPageChange={onActiveOrdersPageChange}
            onPageSizeChange={onActiveOrdersPageSizeChange}
            sortValue={activeSortValue}
            sortDirection={activeSortDirection}
            onSortValueChange={onActiveSortValueChange}
            onSortDirectionChange={onActiveSortDirectionChange}
            filesById={filesById}
            onOpenOrder={onOpenOrder}
            onStartPrint={onStartPrint}
            onConfirmPrint={onConfirmPrint}
            onManualComplete={onManualComplete}
            onReopenPrint={onReopenPrint}
            onEditOrder={onEditOrder}
            onDeleteOrder={onDeleteOrder}
            onToggleOrderStatus={onToggleOrderStatus}
            pendingConfirmPrintId={pendingConfirmPrintId}
            pendingManualPrintId={pendingManualPrintId}
            pendingReopenPrintId={pendingReopenPrintId}
            pendingDeleteOrderId={pendingDeleteOrderId}
            pendingEditOrderId={pendingEditOrderId}
            pendingOrderId={pendingOrderId}
            canManageOrders={canManageOrders}
            canStartOrderPrint={canStartOrderPrint}
          />
          <OrdersTableSection
            icon={<TaskAltRoundedIcon />}
            title={tr('orders.routes.completed-title')}
            description={tr('orders.routes.completed-description')}
            count={completedOrders.length}
            orders={filteredCompletedOrders}
            visibleOrders={visibleCompletedOrders}
            page={safeCompletedOrdersPage}
            pageCount={completedOrdersPageCount}
            pageSize={completedOrdersPageSize}
            searchValue={completedOrderSearch}
            searchPlaceholder={tr('orders.routes.completed-search-placeholder')}
            emptyMessage={tr('orders.routes.completed-empty')}
            filteredEmptyMessage={tr('orders.routes.completed-filtered-empty')}
            onSearchChange={onCompletedOrderSearchChange}
            onPageChange={onCompletedOrdersPageChange}
            onPageSizeChange={onCompletedOrdersPageSizeChange}
            sortValue={completedSortValue}
            sortDirection={completedSortDirection}
            onSortValueChange={onCompletedSortValueChange}
            onSortDirectionChange={onCompletedSortDirectionChange}
            filesById={filesById}
            onOpenOrder={onOpenOrder}
            onStartPrint={onStartPrint}
            onConfirmPrint={onConfirmPrint}
            onManualComplete={onManualComplete}
            onReopenPrint={onReopenPrint}
            onEditOrder={onEditOrder}
            onDeleteOrder={onDeleteOrder}
            onToggleOrderStatus={onToggleOrderStatus}
            pendingConfirmPrintId={pendingConfirmPrintId}
            pendingManualPrintId={pendingManualPrintId}
            pendingReopenPrintId={pendingReopenPrintId}
            pendingDeleteOrderId={pendingDeleteOrderId}
            pendingEditOrderId={pendingEditOrderId}
            pendingOrderId={pendingOrderId}
            canManageOrders={canManageOrders}
            canStartOrderPrint={canStartOrderPrint}
          />
        </Stack>
      )}
    </Stack>
  )
}

export function TemplatesListRoute({
  templates,
  filteredTemplates,
  visibleTemplates,
  safeTemplatesPage,
  templatesPageCount,
  templatesPageSize,
  templateSearch,
  onTemplateSearchChange,
  onTemplatesPageChange,
  onTemplatesPageSizeChange,
  onBack,
  onCreateTemplate,
  onCreateOrder,
  onEditTemplate,
  onDeleteTemplate,
  pendingDeleteTemplateId,
  canManageOrders,
  loading
}: {
  templates: OrderTemplate[]
  filteredTemplates: OrderTemplate[]
  visibleTemplates: OrderTemplate[]
  safeTemplatesPage: number
  templatesPageCount: number
  templatesPageSize: number
  templateSearch: string
  onTemplateSearchChange: (value: string) => void
  onTemplatesPageChange: (page: number) => void
  onTemplatesPageSizeChange: (value: number) => void
  /** Returns to the orders list, this route is a nested view of it, not a peer tab. */
  onBack: () => void
  onCreateTemplate: () => void
  onCreateOrder: (template: OrderTemplate) => void
  onEditTemplate: (template: OrderTemplate) => void
  onDeleteTemplate: (templateId: string) => void
  pendingDeleteTemplateId: string | null
  canManageOrders: boolean
  loading: boolean
}) {
  const { tr } = useTr()
  return (
    <Stack spacing={1.5}>
      {/* Heads itself: this route is nested under the orders list, so the `Orders /` crumb is the
          way back rather than a peer tab in the page header. */}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'flex-start' }}>
        <NestedViewHeader
          crumbs={[{ label: tr('orders.view.title'), onClick: onBack }, { label: tr('orders.view.templates') }]}
          description={tr('orders.routes.templates-description', { count: templates.length })}
        />
        <Button
          size="sm"
          startDecorator={<AddRoundedIcon />}
          disabled={!canManageOrders}
          onClick={onCreateTemplate}
          sx={{ flexShrink: 0 }}
        >
          {tr('orders.routes.new-template')}
        </Button>
      </Stack>
      {templates.length > 0 && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <FormControl sx={{ flex: 1 }}>
            <Input
              aria-label={tr('orders.routes.templates-search-aria')}
              value={templateSearch}
              onChange={(event) => onTemplateSearchChange(event.target.value)}
              placeholder={tr('orders.routes.templates-search-placeholder')}
            />
          </FormControl>
          <FormControl sx={{ minWidth: { xs: '100%', sm: 180 } }}>
            <Select
              aria-label={tr('orders.routes.templates-page-size-aria')}
              value={templatesPageSize}
              onChange={(_event, value) => {
                if (!value) return
                onTemplatesPageSizeChange(value)
              }}
              renderValue={(option) => tr('orders.routes.rows-per-page-value', { count: option?.value ?? templatesPageSize })}
            >
              {LIST_PAGE_SIZE_OPTIONS.map((value) => (
                <Option key={value} value={value}>{tr('common.rows-per-page', { count: value })}</Option>
              ))}
            </Select>
          </FormControl>
        </Stack>
      )}
      {templates.length === 0 && !loading ? (
        <EmptyBlock
          title={tr('orders.routes.no-templates-title')}
          message={tr('orders.routes.no-templates-message')}
        />
      ) : filteredTemplates.length === 0 ? (
        <SectionEmptyState title={tr('orders.routes.templates-not-found-title')} message={tr('orders.routes.templates-not-found-message')} />
      ) : (
        <PaginatedSection
          showingLabel={tr('common.showing-range', { start: safeTemplatesPage * templatesPageSize + 1, end: Math.min(filteredTemplates.length, (safeTemplatesPage + 1) * templatesPageSize), total: filteredTemplates.length })}
          previousDisabled={safeTemplatesPage === 0}
          nextDisabled={safeTemplatesPage >= templatesPageCount - 1}
          onPrevious={() => onTemplatesPageChange(Math.max(0, safeTemplatesPage - 1))}
          onNext={() => onTemplatesPageChange(Math.min(templatesPageCount - 1, safeTemplatesPage + 1))}
        >
          <Stack spacing={1.25}>
            {visibleTemplates.map((template) => (
              <TemplateDetailCard
                key={template.id}
                template={template}
                onCreateOrder={() => onCreateOrder(template)}
                onEdit={() => onEditTemplate(template)}
                onDelete={() => onDeleteTemplate(template.id)}
                pendingDelete={pendingDeleteTemplateId === template.id}
                canManageOrders={canManageOrders}
              />
            ))}
          </Stack>
        </PaginatedSection>
      )}
    </Stack>
  )
}

export function OrderDetailRoute({
  orders,
  filesById,
  onBack,
  onStartPrint,
  onConfirmPrint,
  onManualComplete,
  onReopenPrint,
  onEditOrder,
  onToggleOrderStatus,
  onDeleteOrder,
  pendingConfirmPrintId,
  pendingManualPrintId,
  pendingReopenPrintId,
  pendingDeleteOrderId,
  pendingEditOrderId,
  pendingOrderId,
  canManageOrders,
  canStartOrderPrint,
  loading
}: {
  orders: Order[]
  filesById: Map<string, LibraryFile>
  onBack: () => void
  onStartPrint: OrderListPrintLauncher
  onConfirmPrint: (orderId: string, printId: string) => void
  onManualComplete: (orderId: string, printId: string) => void
  onReopenPrint: (orderId: string, printId: string) => void
  onEditOrder: (order: Order) => void
  onToggleOrderStatus: (orderId: string, status: 'active' | 'completed') => void
  onDeleteOrder: (orderId: string) => void
  pendingConfirmPrintId: string | null
  pendingManualPrintId: string | null
  pendingReopenPrintId: string | null
  pendingDeleteOrderId: string | null
  pendingEditOrderId: string | null
  pendingOrderId: string | null
  canManageOrders: boolean
  canStartOrderPrint: boolean
  loading: boolean
}) {
  const { tr } = useTr()
  const { orderId } = useParams<{ orderId: string }>()
  const order = orders.find((entry) => entry.id === orderId) ?? null

  if (!order) {
    return <DetailNotFound kind="order" loading={loading} onBack={onBack} />
  }

  return (
    <Stack spacing={1.5}>
      <DetailHeader kind="Order" title={order.name} subtitle={tr('orders.routes.from-template', { name: order.templateName })} onBack={onBack} />
      <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }}>
        <Chip size="sm" variant="soft">{tr('orders.routes.created-at', { date: formatDateTime(order.createdAt) })}</Chip>
        <Chip size="sm" variant="soft">{tr('orders.routes.updated-at', { date: formatDateTime(order.updatedAt) })}</Chip>
        {order.completedAt && <Chip size="sm" color="success" variant="soft">{tr('orders.routes.completed-at', { date: formatDateTime(order.completedAt) })}</Chip>}
      </Stack>
      <OrderCard
        order={order}
        filesById={filesById}
        onStartPrint={(file, printId, plate, projectFilamentOverrides) => onStartPrint(order.id, file, printId, plate, projectFilamentOverrides)}
        onConfirmPrint={(printId) => onConfirmPrint(order.id, printId)}
        onManualComplete={(printId) => onManualComplete(order.id, printId)}
        onReopenPrint={(printId) => onReopenPrint(order.id, printId)}
        onEdit={() => onEditOrder(order)}
        onToggleComplete={(status) => onToggleOrderStatus(order.id, status)}
        onDelete={() => onDeleteOrder(order.id)}
        pendingConfirmPrintId={pendingConfirmPrintId}
        pendingManualPrintId={pendingManualPrintId}
        pendingReopenPrintId={pendingReopenPrintId}
        pendingDeleteOrderId={pendingDeleteOrderId}
        pendingEditOrderId={pendingEditOrderId}
        pendingOrderId={pendingOrderId}
        canManageOrders={canManageOrders}
        canStartOrderPrint={canStartOrderPrint}
        hideIdentityHeading
      />
    </Stack>
  )
}

export function OrdersTableSection({
  icon,
  title,
  description,
  count,
  orders,
  visibleOrders,
  page,
  pageCount,
  pageSize,
  searchValue,
  searchPlaceholder,
  emptyMessage,
  filteredEmptyMessage,
  onSearchChange,
  onPageChange,
  onPageSizeChange,
  sortValue,
  sortDirection,
  onSortValueChange,
  onSortDirectionChange,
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
  icon: ReactNode
  title: string
  description: string
  /** Total orders in this bucket, unfiltered: the search/sort state below is not part of the label. */
  count: number
  orders: Order[]
  visibleOrders: Order[]
  page: number
  pageCount: number
  pageSize: number
  searchValue: string
  searchPlaceholder: string
  emptyMessage: string
  filteredEmptyMessage: string
  onSearchChange: (value: string) => void
  onPageChange: (page: number) => void
  onPageSizeChange: (value: number) => void
  sortValue: OrderSortValue
  sortDirection: DirectorySortDirection
  onSortValueChange: (value: OrderSortValue) => void
  onSortDirectionChange: (direction: DirectorySortDirection) => void
  filesById: Map<string, LibraryFile>
  onOpenOrder: (orderId: string) => void
  onStartPrint: OrderListPrintLauncher
  onConfirmPrint: (orderId: string, printId: string) => void
  onManualComplete: (orderId: string, printId: string) => void
  onReopenPrint: (orderId: string, printId: string) => void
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
  return (
    <Stack spacing={1}>
      <PageSectionHeading icon={icon} title={title} description={description} count={count} />
      <DirectoryPrimaryToolbar
        pinStorageKey="orders"
        searchValue={searchValue}
        onSearchChange={onSearchChange}
        searchPlaceholder={searchPlaceholder}
        searchAriaLabel={tr('orders.routes.search-aria')}
        pageSizeValue={pageSize}
        pageSizeOptions={LIST_PAGE_SIZE_OPTIONS.map((value) => ({ value, label: tr('common.rows-per-page', { count: value }) }))}
        onPageSizeChange={onPageSizeChange}
        pageSizeAriaLabel={tr('orders.routes.page-size-aria')}
        pageSizeRenderValue={(value) => tr('common.per-page', { count: value })}
        sortValue={sortValue}
        sortOptions={orderSortOptions()}
        onSortValueChange={(value) => {
          onPageChange(0)
          onSortValueChange(value as OrderSortValue)
        }}
        sortDirection={sortDirection}
        onSortDirectionChange={(direction) => {
          onPageChange(0)
          onSortDirectionChange(direction)
        }}
        sortAriaLabel={tr('orders.routes.sort-aria')}
      />

      {orders.length === 0 ? (
        <SectionEmptyState
          title={searchValue.trim() ? tr('orders.routes.no-matching-orders') : tr('orders.routes.nothing-yet')}
          message={searchValue.trim() ? filteredEmptyMessage : emptyMessage}
        />
      ) : (
        <PaginatedSection
          showingLabel={tr('common.showing-range', { start: page * pageSize + 1, end: Math.min(orders.length, (page + 1) * pageSize), total: orders.length })}
          previousDisabled={page === 0}
          nextDisabled={page >= pageCount - 1}
          onPrevious={() => onPageChange(Math.max(0, page - 1))}
          onNext={() => onPageChange(Math.min(pageCount - 1, page + 1))}
        >
          <Stack spacing={1.25}>
            {visibleOrders.map((order) => (
              <OrderListCard
                key={order.id}
                order={order}
                filesById={filesById}
                onOpenOrder={onOpenOrder}
                onStartPrint={(file, printId, plate, projectFilamentOverrides) => onStartPrint(order.id, file, printId, plate, projectFilamentOverrides)}
                onConfirmPrint={(printId) => onConfirmPrint(order.id, printId)}
                onManualComplete={(printId) => onManualComplete(order.id, printId)}
                onReopenPrint={(printId) => onReopenPrint(order.id, printId)}
                onEditOrder={onEditOrder}
                onDeleteOrder={onDeleteOrder}
                onToggleOrderStatus={onToggleOrderStatus}
                pendingConfirmPrintId={pendingConfirmPrintId}
                pendingManualPrintId={pendingManualPrintId}
                pendingReopenPrintId={pendingReopenPrintId}
                pendingDeleteOrderId={pendingDeleteOrderId}
                pendingEditOrderId={pendingEditOrderId}
                pendingOrderId={pendingOrderId}
                canManageOrders={canManageOrders}
                canStartOrderPrint={canStartOrderPrint}
              />
            ))}
          </Stack>
        </PaginatedSection>
      )}
    </Stack>
  )
}

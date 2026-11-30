/**
 * The Queue view's primary toolbar (search + status filter + status grouping + page
 * size), wrapping the shared `DirectoryPrimaryToolbar` so it reads like every other
 * directory toolbar. Sort is locked to a single "Manual order" option because the
 * backlog is hand-ordered (drag / move up-down).
 */
import { FormControl, FormLabel, Select } from '@mui/joy'
import { DirectoryPrimaryToolbar } from '../../components/DirectoryToolbar'
import { MultiSelectOption } from '../../components/MultiSelectOption'
import { useTr } from '../../localization/i18n'
import {
  QUEUE_PAGE_SIZE_OPTIONS,
  QUEUE_STATUS_LABELS,
  queueGroupOptions,
  queueSortOptions,
  type QueueDirectory
} from './useQueueDirectory'

export function QueueDirectoryToolbar({ directory }: { directory: QueueDirectory }) {
  const { tr } = useTr()
  const pageSizeOptions = QUEUE_PAGE_SIZE_OPTIONS.map((value) => ({ value, label: tr('common.per-page', { count: value }) }))
  return (
    <DirectoryPrimaryToolbar
      pinStorageKey="print-queue"
      searchValue={directory.search}
      onSearchChange={directory.setSearch}
      searchPlaceholder={tr('queue.toolbar.search-placeholder')}
      searchAriaLabel={tr('queue.toolbar.search-aria')}
      filters={directory.statusFacets.length > 0 ? {
        activeCount: directory.activeFilterCount,
        onClear: directory.clearFilters,
        clearDisabled: directory.activeFilterCount === 0,
        children: (
          <FormControl>
            <FormLabel>{tr('queue.toolbar.status')}</FormLabel>
            <Select
              multiple
              value={directory.statuses}
              onChange={(_event, value) => directory.setStatuses(value)}
              placeholder={tr('queue.toolbar.all-statuses')}
              renderValue={() => directory.statuses.length === 0 ? null : directory.statuses.map((status) => QUEUE_STATUS_LABELS[status]()).join(', ')}
              slotProps={{ listbox: { disablePortal: true } }}
            >
              {directory.statusFacets.map((status) => (
                <MultiSelectOption key={status} value={status} selected={directory.statuses.includes(status)}>
                  {QUEUE_STATUS_LABELS[status]()}
                </MultiSelectOption>
              ))}
            </Select>
          </FormControl>
        )
      } : undefined}
      grouping={{ value: directory.group, options: queueGroupOptions(), onChange: directory.setGroup }}
      pageSizeValue={directory.pageSize}
      pageSizeOptions={pageSizeOptions}
      onPageSizeChange={directory.setPageSize}
      pageSizeAriaLabel={tr('queue.toolbar.page-size-aria')}
      pageSizeRenderValue={(value) => tr('common.per-page', { count: value })}
      sortValue="manual"
      sortOptions={queueSortOptions()}
      onSortValueChange={() => undefined}
      sortDirection="asc"
      onSortDirectionChange={() => undefined}
      sortAriaLabel={tr('queue.toolbar.sort-aria')}
    />
  )
}

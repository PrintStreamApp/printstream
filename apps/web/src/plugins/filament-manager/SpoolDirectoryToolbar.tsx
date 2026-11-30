/**
 * The spool library's primary toolbar (search + sort + grouping + filters + page
 * size + view modes), wrapping the shared `DirectoryPrimaryToolbar`. Shared by
 * the Filament tab and the AMS-slot spool picker so both expose the same
 * controls. The three facet filters (material, brand, status) are multi-select.
 */
import { FormControl, FormLabel, Select } from '@mui/joy'
import type { FilamentSpoolStatus } from '@printstream/shared'
import { DirectoryPrimaryToolbar, type DirectorySelectionConfig } from '../../components/DirectoryToolbar'
import { MultiSelectOption } from '../../components/MultiSelectOption'
import { PAGE_SIZE_OPTIONS } from './constants'
import { spoolGroupOptions, spoolSortOptions, STATUS_LABELS } from './filters'
import { tr, useTr } from '../../localization/i18n'
import type { SpoolDirectory } from './useSpoolDirectory'

const ALL_STATUSES: FilamentSpoolStatus[] = ['available', 'loaded', 'low', 'empty', 'archived']

export function SpoolDirectoryToolbar({
  directory,
  searchPlaceholder = tr('spools.search-placeholder'),
  searchAriaLabel = tr('spools.search-label'),
  selection,
  compactControls = false,
  pinnable = true
}: {
  directory: SpoolDirectory
  searchPlaceholder?: string
  searchAriaLabel?: string
  selection?: DirectorySelectionConfig
  compactControls?: boolean
  pinnable?: boolean
}) {
  const { tr } = useTr()
  const { filters, setFilters, facets } = directory
  return (
    <DirectoryPrimaryToolbar
      pinStorageKey="filament"
      tagFilter={directory.tagFilter}
      searchValue={directory.search}
      onSearchChange={directory.setSearch}
      searchPlaceholder={searchPlaceholder}
      searchAriaLabel={searchAriaLabel}
      selection={selection}
      filters={{
        activeCount: directory.activeFilterCount,
        onClear: directory.clearFilters,
        clearDisabled: directory.activeFilterCount === 0,
        children: (
          <>
            <FormControl>
              <FormLabel>{tr('spools.field.material-type')}</FormLabel>
              <Select multiple value={filters.types} onChange={(_e, value) => setFilters((p) => ({ ...p, types: value }))} placeholder={tr('spools.filter.all-material-types')} renderValue={() => filters.types.length === 0 ? null : filters.types.join(', ')} slotProps={{ listbox: { disablePortal: true } }}>
                {facets.types.map((type) => <MultiSelectOption key={type} value={type} selected={filters.types.includes(type)}>{type}</MultiSelectOption>)}
              </Select>
            </FormControl>
            <FormControl>
              <FormLabel>{tr('spools.field.brand')}</FormLabel>
              <Select multiple value={filters.brands} onChange={(_e, value) => setFilters((p) => ({ ...p, brands: value }))} placeholder={tr('spools.filter.all-brands')} renderValue={() => filters.brands.length === 0 ? null : filters.brands.join(', ')} slotProps={{ listbox: { disablePortal: true } }}>
                {facets.brands.map((brand) => <MultiSelectOption key={brand} value={brand} selected={filters.brands.includes(brand)}>{brand}</MultiSelectOption>)}
              </Select>
            </FormControl>
            <FormControl>
              <FormLabel>{tr('spools.field.status')}</FormLabel>
              <Select multiple value={filters.statuses} onChange={(_e, value) => setFilters((p) => ({ ...p, statuses: value }))} placeholder={tr('spools.filter.all-statuses')} renderValue={() => filters.statuses.length === 0 ? null : filters.statuses.map((status) => STATUS_LABELS[status]()).join(', ')} slotProps={{ listbox: { disablePortal: true } }}>
                {ALL_STATUSES.map((status) => <MultiSelectOption key={status} value={status} selected={filters.statuses.includes(status)}>{STATUS_LABELS[status]()}</MultiSelectOption>)}
              </Select>
            </FormControl>
          </>
        )
      }}
      grouping={{ value: directory.group, options: spoolGroupOptions(), onChange: directory.setGroup }}
      pageSizeValue={directory.pageSize}
      pageSizeOptions={PAGE_SIZE_OPTIONS.map(({ value }) => ({ value, label: tr('common.per-page', { count: value }) }))}
      onPageSizeChange={directory.setPageSize}
      pageSizeAriaLabel={tr('spools.page-size-label')}
      pageSizeRenderValue={(value) => tr('common.per-page', { count: value })}
      sortValue={directory.sort}
      sortOptions={spoolSortOptions()}
      onSortValueChange={directory.setSort}
      sortDirection={directory.direction}
      onSortDirectionChange={directory.setDirection}
      sortAriaLabel={tr('spools.sort-label')}
      {...(directory.isMobile
        // On phones the table is unusable, so spools are forced to icon view and
        // the view-mode toggle is hidden.
        ? {}
        : { viewMode: directory.viewMode, onViewModeChange: directory.setViewMode })}
      compactControls={compactControls}
      pinnable={pinnable}
    />
  )
}

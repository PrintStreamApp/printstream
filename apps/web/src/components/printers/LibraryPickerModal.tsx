/**
 * Lightweight library picker used by the printer card's "Print" button.
 *
 * Mirrors {@link LibraryView}'s folder navigation (root listing + drill-in) and
 * reuses the same toolbar (`DirectoryPrimaryToolbar`), filters
 * (`useLibraryFilters` + `LibraryMetadataFilters`), grouping, and pagination
 * (`PaginatedLibraryBrowser`) so the picker is inline with the Library page. It
 * only surfaces direct-printable files. Model mismatches remain selectable because
 * {@link PrintModal} owns the explicit warning and audited per-dispatch override.
 */
import { useTagFilter } from '../../hooks/useTagFilter'
import { useDeferredValue, useMemo, useState, type ReactNode } from 'react'
import { Box, Button, CircularProgress, ModalClose, Stack, Typography } from '@mui/joy'
import Inventory2RoundedIcon from '@mui/icons-material/Inventory2Rounded'
import { useQuery } from '@tanstack/react-query'
import { EmptyState } from '../../components/EmptyState'
import { LibraryBreadcrumb, LibraryBreadcrumbRow } from '../../components/LibraryBreadcrumb'
import { LibraryPickerEmptyState } from '../../components/LibraryPickerEmptyState'
import { isDirectPrintableFileName, type LibraryBrowseResponse, type LibraryFile, type LibraryFolder } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { buildLibraryBreadcrumb, isBridgeFolderId, fromBridgeFolderId, toBridgeFolderId } from '../../lib/libraryNavigation'
import { isUnslicedThreeMfFile } from '../../lib/libraryFileTags'
import { BackAwareModal as Modal } from '../../components/BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../../components/ScrollableDialog'
import { DialogSection } from '../../components/DialogSection'
import { DirectoryPrimaryToolbar } from '../../components/DirectoryToolbar'
import { SearchScopeToggle } from '../../components/library/SearchScopeToggle'
import { LibraryMetadataFilters } from '../../components/library/LibraryMetadataFilters'
import { PaginatedLibraryBrowser } from '../../components/library/PaginatedLibraryBrowser'
import { LibraryBrowser, type LibrarySort, type LibraryViewMode } from '../../components/LibraryBrowser'
import { libraryFacetsEmpty, useLibraryFilters } from '../../hooks/useLibraryFilters'
import { useLocalStorageState } from '../../hooks/useLocalStorageState'
import { libraryGroupOptions, type LibraryGroupBy } from '../../lib/libraryDirectory'
import { parseLibraryViewMode, parseLibrarySort } from '../../lib/printersViewHelpers'
import { LIBRARY_PAGE_SIZE_OPTIONS, librarySortOptions, parseLibraryGroup } from '../../lib/libraryViewHelpers'
import { libraryGroupKey, librarySortKey, libraryViewModeKey } from '../../lib/storageKeys'
import { useTr } from '../../localization/i18n'

export function LibraryPickerModal({
  printerName,
  canSlice,
  onPick,
  onClose
}: {
  /** Optional printer name shown in the dialog title. Omit when the
   * caller has not yet chosen a printer (e.g. the page-level Print
   * button): the user picks the printer in the subsequent PrintModal. */
  printerName?: string
  canSlice: boolean
  onPick: (file: LibraryFile) => void
  onClose: () => void
}) {
  // List mode is a narrow column; icon mode grows wider so the responsive tile grid
  // can fit more thumbnails per row (the grid auto-fills columns to the width).
  const PICKER_LIST_DIALOG_MAX_WIDTH = 640
  const PICKER_ICON_DIALOG_MAX_WIDTH = 'min(960px, 96vw)'
  const { tr } = useTr()
  const [folderId, setFolderId] = useState<string | null>(null)
  const [bridgeId, setBridgeId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  const [searchAllFolders, setSearchAllFolders] = useState(false)
  const allFolderSearch = searchAllFolders ? deferredSearch.trim() : ''
  const [viewMode, setViewMode] = useLocalStorageState<LibraryViewMode>(
    libraryViewModeKey,
    'list',
    parseLibraryViewMode,
    String
  )
  const [sort, setSort] = useLocalStorageState<LibrarySort>(
    librarySortKey,
    { key: 'name', dir: 'asc' },
    parseLibrarySort
  )
  const [group, setGroup] = useLocalStorageState<LibraryGroupBy>(libraryGroupKey, 'none', parseLibraryGroup, String)
  const [favoritesOnly, setFavoritesOnly] = useState(false)

  const tagFilter = useTagFilter('file', 'library')
  const browseQuery = useQuery({
    queryKey: ['library-browse', 'printer-picker', folderId ?? 'root', bridgeId ?? 'none', allFolderSearch, favoritesOnly, tagFilter.value],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (tagFilter.value.length) params.set('tagIds', tagFilter.value.join(','))
      if (folderId) params.set('folderId', folderId)
      if (bridgeId) params.set('bridgeId', bridgeId)
      if (allFolderSearch) params.set('search', allFolderSearch)
      if (favoritesOnly) params.set('favoritesOnly', 'true')
      const query = params.toString()
      return apiFetch<LibraryBrowseResponse>(`/api/library/browse${query ? `?${query}` : ''}`, { signal })
    }
  })
  const browseData = browseQuery.data
  const resolvedBridgeId = browseData?.activeBridgeId ?? bridgeId
  const foldersQuery = useQuery({
    queryKey: ['library-folders', 'printer-picker', resolvedBridgeId ?? 'none'],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (resolvedBridgeId) params.set('bridgeId', resolvedBridgeId)
      const search = params.toString()
      return apiFetch<{ folders: LibraryFolder[] }>(`/api/library/folders${search ? `?${search}` : ''}`, { signal })
    }
  })
  const bridgeRootMode = browseData?.mode === 'bridge-root'
  const bridgeEntries = useMemo(() => browseData?.bridgeEntries ?? [], [browseData?.bridgeEntries])
  const bridgeFolders = useMemo(
    () => bridgeEntries.map((bridge) => ({ id: toBridgeFolderId(bridge.id), name: bridge.name, parentId: null } satisfies LibraryFolder)),
    [bridgeEntries]
  )
  const allFolders = foldersQuery.data?.folders ?? []
  const pickerFiles = useMemo(
    () => (browseData?.files ?? []).filter((file) => isDirectPrintableFileName(file.name) || (canSlice && isUnslicedThreeMfFile(file))),
    [browseData?.files, canSlice]
  )
  const childFolders = useMemo(
    () => (bridgeRootMode ? bridgeFolders : (browseData?.folders ?? [])),
    [bridgeFolders, bridgeRootMode, browseData?.folders]
  )

  const filters = useLibraryFilters({ tagFilter,
    visibleFiles: pickerFiles,
    childFolders,
    currentFolderId: folderId,
    requestedBridgeId: resolvedBridgeId,
    deferredSearch,
    sort,
    favoritesOnly
  })

  const activeBridgeName = resolvedBridgeId ? bridgeEntries.find((bridge) => bridge.id === resolvedBridgeId)?.name ?? null : null
  const breadcrumb = buildLibraryBreadcrumb(allFolders, folderId, resolvedBridgeId, activeBridgeName, {
    showRoot: bridgeEntries.length !== 1
  })

  /**
   * Single entry point for folder moves (browser rows/tiles and the breadcrumb alike).
   * Clearing the search is what makes a searched-for folder reachable: in "All folders"
   * scope the API ignores `folderId` while `search` is set and re-returns the same flat
   * whole-bridge list, so the click would otherwise appear to do nothing.
   */
  const navigateToFolder = (folderEntryId: string | null) => {
    setSearch('')
    if (folderEntryId === null) {
      setFolderId(null)
      setBridgeId(null)
      return
    }
    if (isBridgeFolderId(folderEntryId)) {
      setBridgeId(fromBridgeFolderId(folderEntryId))
      setFolderId(null)
      return
    }
    setFolderId(folderEntryId)
  }

  const pickerEmptyState = favoritesOnly
    ? <LibraryPickerEmptyState favoritesOnly />
    : deferredSearch.trim()
      ? <LibraryPickerEmptyState searching />
      : (
          <EmptyState
            icon={<Inventory2RoundedIcon />}
            title={bridgeRootMode ? tr('printer.picker.no-bridges-title') : tr('printer.picker.no-files-title')}
            description={
              filters.activeMetadataFilterCount > 0
                ? tr('printer.picker.no-files-match-filters')
                : bridgeRootMode
                  ? tr('printer.picker.connect-bridge-to-browse')
                  : canSlice ? tr('printer.picker.no-printable-or-slicable-files') : tr('printer.picker.no-printable-files')
            }
          />
        )

  const renderBrowser = (folders: LibraryFolder[], files: LibraryFile[], emptyStateNode?: ReactNode) => {
    return (
      <LibraryBrowser
        folders={folders}
        files={files}
        viewMode={viewMode}
        sort={sort}
        surfaceStyle="dialog"
        hideFilamentSwatches
        emptyState={emptyStateNode}
        onFolderOpen={(folder) => navigateToFolder(folder.id)}
        onFilePick={onPick}
        isFilePickable={(file) => {
          // Keep mismatched G-code selectable. The locked PrintModal opened next owns the
          // explicit model warning and audited per-dispatch confirmation.
          if (isDirectPrintableFileName(file.name)) return true
          return canSlice && isUnslicedThreeMfFile(file)
        }}
        getFileDisabledReason={(file) => {
          if (isDirectPrintableFileName(file.name)) return null
          if (isUnslicedThreeMfFile(file) && !canSlice) {
            return tr('printer.picker.slice-permission-needed')
          }
          return null
        }}
      />
    )
  }

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog
        sx={{
          maxWidth: viewMode === 'icon' ? PICKER_ICON_DIALOG_MAX_WIDTH : PICKER_LIST_DIALOG_MAX_WIDTH,
          width: '100%'
        }}
      >
        <ModalClose />
        <Typography level="h4">{printerName ? tr('printer.picker.print-on', { name: printerName }) : tr('printer.picker.print-from-library')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
        <Typography level="body-sm" textColor="text.tertiary" sx={{ mb: 1 }}>
          {tr('printer.picker.choose-file')}
        </Typography>

        <Stack spacing={2} sx={{ width: '100%', minWidth: 0 }}>
          <DialogSection title={tr('printer.picker.location')}>
              <LibraryBreadcrumbRow favoritesOnly={favoritesOnly} onFavoritesOnlyChange={setFavoritesOnly}>
                <LibraryBreadcrumb
                  crumbs={breadcrumb}
                  onNavigate={navigateToFolder}
                />
              </LibraryBreadcrumbRow>
          </DialogSection>

          <DialogSection title={tr('printer.picker.files')}>
              <Stack spacing={1}>
                <DirectoryPrimaryToolbar
                  pinnable={false}
                  searchValue={search}
                  onSearchChange={setSearch}
                  searchPlaceholder={tr('printer.picker.search-placeholder')}
                  searchAriaLabel={tr('printer.picker.search-label')}
                  searchEndDecorator={(fit) => <SearchScopeToggle allFolders={searchAllFolders} onChange={setSearchAllFolders} fit={fit} />}
                  filters={{
                    activeCount: filters.activeMetadataFilterCount,
                    onClear: filters.clearMetadataFilters,
                    clearDisabled: filters.activeMetadataFilterCount === 0,
                    disabled: libraryFacetsEmpty(filters),
                    children: <LibraryMetadataFilters filters={filters} />
                  }}
                  grouping={{ value: group, options: libraryGroupOptions(), onChange: setGroup }}
                  pageSizeValue={filters.pageSize}
                  pageSizeOptions={LIBRARY_PAGE_SIZE_OPTIONS.map((value) => ({ value, label: tr('printer.picker.per-page', { count: value }) }))}
                  onPageSizeChange={(value) => filters.setPageSize(value as (typeof LIBRARY_PAGE_SIZE_OPTIONS)[number])}
                  pageSizeAriaLabel={tr('printer.picker.items-per-page')}
                  pageSizeRenderValue={(value) => tr('printer.picker.per-page', { count: Number(value) })}
                  sortValue={sort.key}
                  sortOptions={librarySortOptions()}
                  onSortValueChange={(key) => setSort({ ...sort, key })}
                  sortDirection={sort.dir}
                  onSortDirectionChange={(dir) => setSort({ ...sort, dir })}
                  sortAriaLabel={tr('printer.picker.sort-label')}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  compactControls
                />

                <Box sx={{ width: '100%', maxWidth: '100%' }}>
                  <PaginatedLibraryBrowser
                    loading={browseQuery.isLoading}
                    loadingNode={
                      <Stack spacing={1} alignItems="center" sx={{ py: 4 }}>
                        <CircularProgress size="sm" />
                        <Typography level="body-sm" textColor="text.tertiary">{tr('printer.picker.loading-library')}</Typography>
                      </Stack>
                    }
                    group={group}
                    sort={sort}
                    filteredFolders={filters.filteredFolders}
                    filteredFiles={filters.filteredFiles}
                    filteredItemCount={filters.filteredItemCount}
                    pagedFolders={filters.pagedFolders}
                    pagedFiles={filters.pagedFiles}
                    pagination={{
                      showingLabel: filters.showingLabel,
                      currentPage: filters.currentPage,
                      pageCount: filters.pageCount,
                      onPageChange: filters.setPage
                    }}
                    emptyState={pickerEmptyState}
                    renderBrowser={renderBrowser}
                  />
                </Box>
              </Stack>
          </DialogSection>
        </Stack>
        </ScrollableDialogBody>

        <Stack direction="row" justifyContent="flex-end" sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}

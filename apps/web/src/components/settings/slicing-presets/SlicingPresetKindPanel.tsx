/**
 * The list of custom presets for ONE profile kind: search, that kind's filter facets, sorting,
 * selection, paging and delete.
 *
 * One panel is mounted per tab, and Joy unmounts the inactive ones, which is what keeps a
 * selection, a page index or a filter from a printer tab leaking into the material tab. Sort
 * order and page size are the deliberate exceptions: page size is shared, while each kind keeps
 * its own sort field because its metadata differs (for example, only Material has Brand).
 */
import React, { lazy } from 'react'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import CompareArrowsRoundedIcon from '@mui/icons-material/CompareArrowsRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import { Alert, Button, FormControl, FormLabel, Select, Sheet, Stack, Tooltip, Typography } from '@mui/joy'
import { extractErrorMessage, MAX_EXPORTABLE_SLICING_PRESETS, type SlicingCapabilities, type SlicingPresetSummary } from '@printstream/shared'
import { useMutation, useQuery } from '@tanstack/react-query'
import { apiFetch } from '../../../lib/apiClient'
import { apiFetchRaw, readApiErrorMessage } from '../../../lib/apiFetchRaw'
import { downloadBlob } from '../../../lib/downloadBlob'
import {
  DEFAULT_SLICING_PRESET_SORT_DIRECTION,
  DEFAULT_SLICING_PRESET_SORT_VALUE,
  defaultSlicingPresetSources,
  formatSlicingPresetSource,
  setAllFilteredSlicingPresetsSelected,
  slicingPresetSourcesAreDefault,
  sortSlicingPresets,
  toggleSlicingPresetSelection,
  type SlicingPresetKind,
  type SlicingPresetSortValue,
  type SlicingPresetSource
} from '../../../lib/slicingPresetDirectory'
import {
  SLICING_PRESET_FACETS,
  SLICING_PRESET_SOURCE_FACET,
  collectSlicingPresetFacetOptions,
  countActiveSlicingPresetFacets,
  filterSlicingPresetsForKind,
  findSlicingPresetFacet,
  groupSlicingPresetsByFacet,
  sortSlicingPresetsByFacet,
  type SlicingPresetFacetSelections
} from '../../../lib/slicingPresetFacets'
import { type DirectorySortDirection, type DirectorySortOption } from '../../DirectoryControls'
import { DirectoryPrimaryToolbar, type ModalSafeStickyTop } from '../../DirectoryToolbar'
import { EmptyState } from '../../EmptyState'
import { BulkSelectionActions } from '../../BulkSelectionActions'
import { LazyDialogBoundary } from '../../LazyDialogBoundary'

// Code-split like every other host of these dialogs: they pull in the whole settings catalog.
const ProcessSettingsDialog = lazy(() => import('../../ProcessSettingsDialog'))
const FilamentSettingsDialog = lazy(() => import('../../library/FilamentSettingsDialog'))
const MachineSettingsDialog = lazy(() => import('../MachineSettingsDialog'))
// Code-split for the same reason: it loads whichever catalog the compared presets belong to.
const ComparePresetsDialog = lazy(() => import('./ComparePresetsDialog'))
import { MultiSelectOption } from '../../MultiSelectOption'
import { PaginatedSection } from '../../PaginationFooter'
import { usePromptDialog } from '../../PromptDialogProvider'
import { usePersistentState } from '../../../hooks/usePersistentState'
import { SlicingPresetRow } from './SlicingPresetRow'
import { useRefreshSlicingPresets } from '../useRefreshSlicingPresets'
import { slicingPresetPageSizeKey, slicingPresetSortDirKey, slicingPresetSortKey } from '../../../lib/storageKeys'
import { tr, useTr } from '../../../localization/i18n'

const SLICING_PRESET_PAGE_SIZE_OPTIONS = [10, 25, 50] as const
type SlicingPresetPageSize = (typeof SLICING_PRESET_PAGE_SIZE_OPTIONS)[number]


// 'kind' is gone from the sort options: every row in a panel is the same kind now.
function baseSlicingPresetSortOptions(): ReadonlyArray<DirectorySortOption<SlicingPresetSortValue>> {
  return [
    { value: 'updatedAt', label: tr('settings.presets.sort-updated') },
    { value: 'name', label: tr('settings.presets.sort-name') },
    { value: 'source', label: tr('settings.presets.source') }
  ]
}

const FACET_SORT_PREFIX = 'facet:'
type SlicingPresetPanelSortValue = SlicingPresetSortValue | `${typeof FACET_SORT_PREFIX}${string}`

function slicingPresetSortOptions(
  kind: SlicingPresetKind
): ReadonlyArray<DirectorySortOption<SlicingPresetPanelSortValue>> {
  return [
    ...baseSlicingPresetSortOptions(),
    ...SLICING_PRESET_FACETS[kind].map((facet) => ({
      value: `${FACET_SORT_PREFIX}${facet.id}` as SlicingPresetPanelSortValue,
      label: facet.label
    }))
  ]
}

type SlicingPresetSortPreferences = Record<SlicingPresetKind, SlicingPresetPanelSortValue>

const DEFAULT_SLICING_PRESET_SORT_PREFERENCES: SlicingPresetSortPreferences = {
  machine: DEFAULT_SLICING_PRESET_SORT_VALUE,
  process: DEFAULT_SLICING_PRESET_SORT_VALUE,
  filament: DEFAULT_SLICING_PRESET_SORT_VALUE
}

/** Sentinel for the grouping control's "off" state; every other value is a facet id. */
const NO_GROUPING = 'none'

/**
 * Coerces stored sort preferences into one valid value per tab.
 *
 * The old representation was one string shared by every tab. Reading it into each tab preserves
 * existing preferences while allowing kind-specific fields such as Brand from now on.
 */
function sanitizeSlicingPresetSort(value: unknown): SlicingPresetSortPreferences {
  const stored = typeof value === 'object' && value !== null
    ? value as Partial<Record<SlicingPresetKind, unknown>>
    : null

  return (Object.keys(SLICING_PRESET_FACETS) as SlicingPresetKind[]).reduce<SlicingPresetSortPreferences>(
    (preferences, kind) => {
      const candidate = stored?.[kind] ?? value
      const validValues = slicingPresetSortOptions(kind).map((option) => option.value)
      preferences[kind] = validValues.includes(candidate as SlicingPresetPanelSortValue)
        ? candidate as SlicingPresetPanelSortValue
        : DEFAULT_SLICING_PRESET_SORT_VALUE
      return preferences
    },
    { ...DEFAULT_SLICING_PRESET_SORT_PREFERENCES }
  )
}

function sanitizeSlicingPresetSortDirection(value: unknown): DirectorySortDirection {
  return value === 'asc' || value === 'desc' ? value : DEFAULT_SLICING_PRESET_SORT_DIRECTION
}

function sanitizeSlicingPresetPageSize(value: unknown): SlicingPresetPageSize {
  return (SLICING_PRESET_PAGE_SIZE_OPTIONS as readonly number[]).includes(value as number)
    ? (value as SlicingPresetPageSize)
    : SLICING_PRESET_PAGE_SIZE_OPTIONS[0]
}

export function SlicingPresetKindPanel({ kind, profiles, emptyDescription, stickyTop, stickySurface }: {
  kind: SlicingPresetKind
  /** Every custom profile of this kind, unfiltered. */
  profiles: SlicingPresetSummary[]
  /** Shown when this kind has no custom presets at all (as opposed to none matching). */
  emptyDescription: string
  stickyTop?: ModalSafeStickyTop
  stickySurface?: string
}): JSX.Element {
  const { tr } = useTr()
  const facets = SLICING_PRESET_FACETS[kind]
  const sortOptions = slicingPresetSortOptions(kind)
  const refreshPresets = useRefreshSlicingPresets()
  const { confirm } = usePromptDialog()
  const [search, setSearch] = React.useState('')
  const [facetSelections, setFacetSelections] = React.useState<SlicingPresetFacetSelections>({})
  // Built-ins outnumber a workspace's own presets by orders of magnitude (thousands of filament
  // profiles), so the manager opens on YOUR presets and browsing the built-ins is one filter away.
  // Kept as a filter rather than a tab or section so the toolbar's search/sort/grouping/paging
  // serves both without being duplicated.
  // Null until the user picks, so the default can follow the data: the list arrives after mount, and
  // seeding state from an empty list would lock in the wrong default for the whole session.
  const [sourceSelection, setSourceSelection] = React.useState<SlicingPresetSource[] | null>(null)
  const [openProfile, setOpenProfile] = React.useState<SlicingPresetSummary | null>(null)
  // A preset's values are resolved against a slicer engine, so the editor needs a target. The
  // manager has no project to take one from, so it uses the capabilities' default.
  const capabilitiesQuery = useQuery({
    queryKey: ['slicing-capabilities'],
    queryFn: ({ signal }) => apiFetch<SlicingCapabilities>('/api/slicing/capabilities', { signal }),
    staleTime: 60_000
  })
  const slicerTargetId = capabilitiesQuery.data?.defaultTargetId ?? capabilitiesQuery.data?.targets[0]?.id ?? ''
  // Facet id to group by, or 'none'. Per-kind like the filters (the options differ per kind), so
  // it resets with the panel rather than persisting across tabs.
  const [groupFacetId, setGroupFacetId] = React.useState<string>(NO_GROUPING)
  const [sortPreferences, setSortPreferences] = usePersistentState<SlicingPresetSortPreferences>(
    slicingPresetSortKey,
    DEFAULT_SLICING_PRESET_SORT_PREFERENCES,
    sanitizeSlicingPresetSort
  )
  const sortValue = sortPreferences[kind]
  const [sortDirection, setSortDirection] = usePersistentState<DirectorySortDirection>(slicingPresetSortDirKey, DEFAULT_SLICING_PRESET_SORT_DIRECTION, sanitizeSlicingPresetSortDirection)
  const [pageSize, setPageSize] = usePersistentState<SlicingPresetPageSize>(slicingPresetPageSizeKey, SLICING_PRESET_PAGE_SIZE_OPTIONS[0], sanitizeSlicingPresetPageSize)
  const [page, setPage] = React.useState(0)
  const [selectionMode, setSelectionMode] = React.useState(false)
  const [selectedProfileIds, setSelectedProfileIds] = React.useState<string[]>([])

  const deleteProfiles = useMutation({
    mutationFn: async (profileIds: string[]) => {
      for (const profileId of profileIds) {
        await apiFetch<void>(`/api/slicing/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' })
      }
    },
    onSuccess: async (_data, deletedProfileIds) => {
      setSelectedProfileIds((current) => current.filter((profileId) => !deletedProfileIds.includes(profileId)))
      await refreshPresets()
    }
  })
  const deleteError = deleteProfiles.error ? extractErrorMessage(deleteProfiles.error) : null

  /**
   * Download the selected custom presets as a BambuStudio bundle.
   *
   * `apiFetchRaw` rather than `apiFetch`, which parses JSON: the response is a ZIP. The shared
   * helper is what carries the credentials, the workspace-context header and the build-id staleness
   * observation, so this cannot drift from what `apiFetch` sends the way the hand-rolled copies did.
   *
   * The file NAME comes from the server's `Content-Disposition` because the server is what decided
   * the bundle type, and therefore whether this is a `.bbscfg` or a `.bbsflmt`; re-deriving it here
   * would be a second copy of that rule, and the two would disagree the moment either changed.
   */
  const exportPresets = useMutation({
    mutationFn: async (profileIds: string[]) => {
      const response = await apiFetchRaw('/api/slicing/profiles/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: profileIds })
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, tr('settings.presets.export-failed', { status: response.status })))
      }
      const disposition = response.headers.get('Content-Disposition') ?? ''
      const encoded = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'presets.bbscfg'
      downloadBlob(await response.blob(), decodeURIComponent(encoded))
    }
  })
  const exportError = exportPresets.error ? extractErrorMessage(exportPresets.error) : null

  // Options come from the unfiltered list so picking one filter never empties the other's menu.
  const facetOptions = React.useMemo(() => collectSlicingPresetFacetOptions(profiles, facets), [facets, profiles])
  const defaultSources = React.useMemo(() => defaultSlicingPresetSources(profiles), [profiles])
  const sources = sourceSelection ?? defaultSources
  // Counted against the DEFAULT, not against "showing everything". The panel opens on the
  // workspace's own presets, so counting that as an active filter lit up "Filters (1)" on a
  // list nobody had filtered yet, and since Clear returns to that same default, clearing
  // left the badge at 1 and read as a button that does nothing.
  const activeFilterCount = countActiveSlicingPresetFacets(facetSelections) + (slicingPresetSourcesAreDefault(sources, defaultSources) ? 0 : 1)
  const selectedProfileIdSet = React.useMemo(() => new Set(selectedProfileIds), [selectedProfileIds])

  const filteredProfiles = React.useMemo(
    () => filterSlicingPresetsForKind(
      sources.length === 0 ? profiles : profiles.filter((profile) => sources.includes(profile.source === 'builtin' ? 'builtin' : 'custom')),
      kind, search, facetSelections
    ),
    [facetSelections, kind, profiles, search, sources]
  )
  const sortFacet = sortValue.startsWith(FACET_SORT_PREFIX)
    ? findSlicingPresetFacet(kind, sortValue.slice(FACET_SORT_PREFIX.length))
    : null
  const sortedProfiles = React.useMemo(() => (
    sortFacet
      ? sortSlicingPresetsByFacet(filteredProfiles, sortFacet, sortDirection)
      : sortSlicingPresets(filteredProfiles, sortValue as SlicingPresetSortValue, sortDirection)
  ), [filteredProfiles, sortDirection, sortFacet, sortValue])

  const groupFacet = groupFacetId === SLICING_PRESET_SOURCE_FACET.id
    ? SLICING_PRESET_SOURCE_FACET
    : findSlicingPresetFacet(kind, groupFacetId)
  // Grouped mode shows every match under its group heading and drops paging, matching the spool
  // library (`plugins/filament-manager/SpoolResults.tsx`): paging a grouped list would cut
  // groups in half.
  const groups = React.useMemo(
    () => groupFacet ? groupSlicingPresetsByFacet(sortedProfiles, groupFacet) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `tr` changes with the language; the "Unspecified" heading built here reads it.
    [groupFacet, sortedProfiles, tr]
  )

  const pageCount = Math.max(1, Math.ceil(sortedProfiles.length / pageSize))
  const safePage = Math.min(page, pageCount - 1)
  const visibleProfiles = React.useMemo(() => {
    const start = safePage * pageSize
    return sortedProfiles.slice(start, start + pageSize)
  }, [pageSize, safePage, sortedProfiles])

  const selectedProfiles = React.useMemo(
    () => profiles.filter((profile) => selectedProfileIdSet.has(profile.id)),
    [profiles, selectedProfileIdSet]
  )
  /**
   * Only the workspace's OWN presets can be exported: a builtin's content belongs to the slicer
   * image, so handing back a copy would give the user a preset that silently stops tracking the
   * engine it came from. The button counts these rather than the whole selection, so a mixed
   * selection says what it will actually produce instead of dropping the rest without a word.
   */
  const exportableProfiles = React.useMemo(
    () => selectedProfiles.filter((profile) => profile.source === 'custom'),
    [selectedProfiles]
  )
  /** Built-ins can be compared but remain owned by the slicer and cannot be deleted. */
  const deletableProfiles = exportableProfiles
  const [comparing, setComparing] = React.useState<[SlicingPresetSummary, SlicingPresetSummary] | null>(null)
  /**
   * Compare needs EXACTLY two presets, and every panel holds one kind, so a selection of two here
   * is always comparable. The pair is captured when the button is pressed rather than read live:
   * the dialog outlives a selection change, and re-reading would swap a column mid-read.
   */
  const comparablePair = selectedProfiles.length === 2 && selectedProfiles[0] && selectedProfiles[1]
    ? ([selectedProfiles[0], selectedProfiles[1]] as const)
    : null
  const overExportCap = exportableProfiles.length > MAX_EXPORTABLE_SLICING_PRESETS
  /**
   * Why Export is unavailable, or null when it is.
   *
   * "Nothing exportable" is the commoner case than the cap and needs the reason MORE: a selection of
   * built-ins renders a bare disabled "Export" (the count suffix is suppressed at zero), which is
   * indistinguishable from having selected nothing at all.
   */
  const exportDisabledReason = selectedProfiles.length === 0
    ? tr('settings.presets.export-select')
    : exportableProfiles.length === 0
      ? tr('settings.presets.export-builtin')
      : overExportCap
        ? tr('settings.presets.export-cap', { max: MAX_EXPORTABLE_SLICING_PRESETS })
        : null
  const selectedFilteredCount = filteredProfiles.filter((profile) => selectedProfileIdSet.has(profile.id)).length
  const allFilteredProfilesSelected = filteredProfiles.length > 0 && selectedFilteredCount === filteredProfiles.length
  const singleDeletingProfileId = deleteProfiles.isPending && deleteProfiles.variables?.length === 1
    ? deleteProfiles.variables[0] ?? null
    : null

  // A deleted profile must not linger in the selection, and an emptied list must not stay in
  // selection mode with no way out.
  React.useEffect(() => {
    const profileIdSet = new Set(profiles.map((profile) => profile.id))
    setSelectedProfileIds((current) => {
      const next = current.filter((profileId) => profileIdSet.has(profileId))
      return next.length === current.length ? current : next
    })
    if (profiles.length === 0) setSelectionMode(false)
  }, [profiles])

  function setFacetValues(facetId: string, values: string[]) {
    setPage(0)
    setFacetSelections((current) => ({ ...current, [facetId]: values }))
  }

  function clearFilters() {
    setPage(0)
    setFacetSelections({})
    // Back to the default view, not to "everything": clearing should return the manager to what it
    // opens as, whichever default that kind resolved to.
    setSourceSelection(null)
  }

  async function handleDeleteProfile(profile: SlicingPresetSummary) {
    const confirmed = await confirm({
      title: tr('settings.presets.delete-title'),
      description: tr('settings.presets.delete-description', { name: profile.name }),
      confirmLabel: tr('settings.presets.delete-confirm'),
      color: 'danger'
    })
    if (!confirmed) return
    deleteProfiles.mutate([profile.id])
  }

  async function handleExportSelectedProfiles() {
    if (exportableProfiles.length === 0) return
    await exportPresets.mutateAsync(exportableProfiles.map((profile) => profile.id))
  }

  /**
   * Leaving selection mode clears the export error with it.
   *
   * The banner names a failure for a selection that no longer exists, and nothing else resets the
   * mutation, so it otherwise sat on the panel until a later export succeeded or the tab remounted.
   */
  function exitSelectionMode() {
    setSelectionMode(false)
    setSelectedProfileIds([])
    exportPresets.reset()
  }

  async function handleDeleteSelectedProfiles() {
    if (deletableProfiles.length === 0) return
    const confirmed = await confirm({
      title: tr('settings.presets.delete-selected-title'),
      description: deletableProfiles.length === 1
        ? tr('settings.presets.delete-description', { name: deletableProfiles[0]?.name ?? tr('settings.presets.this-preset') })
        : tr('settings.presets.delete-selected-description', { count: deletableProfiles.length }),
      confirmLabel: tr('printer.storage.delete-selected'),
      color: 'danger'
    })
    if (!confirmed) return
    await deleteProfiles.mutateAsync(deletableProfiles.map((profile) => profile.id))
    exitSelectionMode()
  }

  // Shared by both result modes. In grouped mode a profile can render in several groups; keying
  // on the id stays valid because a facet's values are deduped, so it appears once per group.
  function renderProfileRow(profile: SlicingPresetSummary) {
    return (
      <SlicingPresetRow
        key={profile.id}
        profile={profile}
        selectionMode={selectionMode}
        selected={selectedProfileIdSet.has(profile.id)}
        deleting={singleDeletingProfileId === profile.id}
        onToggleSelected={() => setSelectedProfileIds((current) => toggleSlicingPresetSelection(current, profile.id))}
        onDelete={() => void handleDeleteProfile(profile)}
        // Every kind has an editor; a preset's values still have to be resolved against a slicer
        // engine, so with no target there is nothing to open.
        onOpen={!slicerTargetId ? undefined : () => setOpenProfile(profile)}
      />
    )
  }

  const editor = openProfile && (
    <LazyDialogBoundary name="preset" pendingLabel={tr('settings.presets.lazy.opening-preset')} failureTitle={tr('settings.presets.lazy.failed-preset')} onClose={() => setOpenProfile(null)}>
      {openProfile.kind === 'filament' ? (
      <FilamentSettingsDialog
        open
        onClose={() => setOpenProfile(null)}
        slicerTargetId={slicerTargetId}
        filamentProfileId={openProfile.id}
        filamentProfileName={openProfile.name}
        sourceFileId={null}
        // Null, not 0: there is no project slot here, and the request schema requires a POSITIVE
        // slot index: 0 failed validation and the dialog opened empty with "Number must be
        // greater than 0".
        projectFilamentId={null}
        initialOverrides={{}}
        applyScope="preset"
        // A built-in is editable but can only be saved as a NEW user preset, the way BambuStudio
        // treats a system preset; the workspace's own can be updated in place.
        canEditOriginal={openProfile.source === 'custom'}
      />
      ) : openProfile.kind === 'process' ? (
      <ProcessSettingsDialog
        open
        onClose={() => setOpenProfile(null)}
        slicerTargetId={slicerTargetId}
        processProfileId={openProfile.id}
        processProfileName={openProfile.name}
        sourceFileId={null}
        initialOverrides={{}}
        applyScope="preset"
        canEditOriginal={openProfile.source === 'custom'}
      />
      ) : (
      // No `sourceFileId` or overrides: a 3MF names its printer rather than embedding it, so a
      // machine preset is always an installed one and there is no slice to apply it to.
      <MachineSettingsDialog
        open
        onClose={() => setOpenProfile(null)}
        slicerTargetId={slicerTargetId}
        machineProfileId={openProfile.id}
        machineProfileName={openProfile.name}
        canEditOriginal={openProfile.source === 'custom'}
      />
      )}
    </LazyDialogBoundary>
  )

  const selectionActions = selectionMode ? (
    <BulkSelectionActions onCancel={exitSelectionMode} cancelDisabled={deleteProfiles.isPending}>
      <Tooltip title={comparablePair
        ? tr('settings.presets.compare-tooltip')
        : tr('settings.presets.compare-select-two')}
      >
        <span>
          <Button
            size="sm"
            variant="soft"
            startDecorator={<CompareArrowsRoundedIcon />}
            disabled={!comparablePair}
            onClick={() => { if (comparablePair) setComparing([comparablePair[0], comparablePair[1]]) }}
          >
            {tr('settings.presets.compare')}
          </Button>
        </span>
      </Tooltip>
      <Tooltip title={exportDisabledReason ?? tr('settings.presets.export-tooltip')}>
        <span>
          <Button
            size="sm"
            variant="soft"
            startDecorator={<DownloadRoundedIcon />}
            // Built-ins belong to the slicer image rather than the workspace, so exporting one
            // would hand back a copy that stops tracking the engine it came from. The count
            // names what WILL be exported so a mixed selection does not read as a silent drop.
            // Past the cap the button says so rather than letting the route reject the post:
            // the server's Zod message ("Array must contain at most 200 element(s)") is not
            // something a user can act on.
            disabled={exportDisabledReason != null || exportPresets.isPending}
            loading={exportPresets.isPending}
            onClick={() => void handleExportSelectedProfiles()}
          >
            {exportableProfiles.length > 0 ? tr('settings.presets.export-count', { count: exportableProfiles.length }) : tr('settings.presets.export')}
          </Button>
        </span>
      </Tooltip>
      <Button
        size="sm"
        color="danger"
        startDecorator={<DeleteRoundedIcon />}
        disabled={deletableProfiles.length === 0}
        loading={deleteProfiles.isPending && (deleteProfiles.variables?.length ?? 0) > 1}
        onClick={() => void handleDeleteSelectedProfiles()}
      >
        {deletableProfiles.length > 0 ? tr('settings.presets.delete-count', { count: deletableProfiles.length }) : tr('common.delete')}
      </Button>
    </BulkSelectionActions>
  ) : null

  // The kind has no presets at all, not even built-ins, so the slicer has nothing installed.
  if (profiles.length === 0) {
    return <EmptyState compact icon={<SearchRoundedIcon />} title={tr('settings.presets.empty')} description={emptyDescription} />
  }

  return (
    <Stack spacing={1.25}>
      {deleteError && <Alert color="danger">{deleteError}</Alert>}
      {exportError && <Alert color="danger">{exportError}</Alert>}

      <DirectoryPrimaryToolbar
        stickyTop={stickyTop}
        stickySurface={stickySurface}
        pinStorageKey={`settings.slicingPresets.${kind}`}
        searchValue={search}
        onSearchChange={(value) => {
          setPage(0)
          setSearch(value)
        }}
        searchPlaceholder={tr('settings.presets.search-placeholder')}
        searchAriaLabel={tr('settings.presets.search-label')}
        selection={filteredProfiles.length > 0 || selectionMode ? {
          active: selectionMode,
          checked: allFilteredProfilesSelected,
          indeterminate: selectedFilteredCount > 0 && !allFilteredProfilesSelected,
          disabled: filteredProfiles.length === 0 || deleteProfiles.isPending,
          onActivate: () => setSelectionMode(true),
          onChange: (selected) => setSelectedProfileIds((current) => (
            setAllFilteredSlicingPresetsSelected(current, filteredProfiles, selected)
          )),
          ariaLabel: !selectionMode
            ? tr('settings.presets.select')
            : allFilteredProfilesSelected ? tr('settings.presets.clear-filtered') : tr('settings.presets.select-filtered')
        } : undefined}
        filters={{
          activeCount: activeFilterCount,
          onClear: clearFilters,
          clearDisabled: activeFilterCount === 0,
          children: [
            <FormControl key="__source">
              <FormLabel>{tr('settings.presets.source')}</FormLabel>
              <Select
                multiple
                size="sm"
                value={sources}
                onChange={(_event, value) => { setPage(0); setSourceSelection((value ?? []) as SlicingPresetSource[]) }}
                placeholder={tr('settings.presets.all-sources')}
                renderValue={() => sources.length === 0 ? null : sources.map(formatSlicingPresetSource).join(', ')}
                slotProps={{ listbox: { disablePortal: true } }}
              >
                <MultiSelectOption value="custom" selected={sources.includes('custom')}>{tr('library.presets.source-user')}</MultiSelectOption>
                <MultiSelectOption value="builtin" selected={sources.includes('builtin')}>{tr('library.presets.source-builtin')}</MultiSelectOption>
              </Select>
            </FormControl>,
            ...facets.map((facet) => {
            const options = facetOptions[facet.id] ?? []
            const selected = facetSelections[facet.id] ?? []
            return (
              <FormControl key={facet.id}>
                <FormLabel>{facet.label}</FormLabel>
                <Select
                  multiple
                  size="sm"
                  value={selected}
                  onChange={(_event, value) => setFacetValues(facet.id, value ?? [])}
                  placeholder={facet.placeholder}
                  disabled={options.length === 0}
                  renderValue={() => selected.length === 0 ? null : selected.join(', ')}
                  slotProps={{ listbox: { disablePortal: true } }}
                >
                  {options.map((option) => (
                    <MultiSelectOption key={option} value={option} selected={selected.includes(option)}>
                      {option}
                    </MultiSelectOption>
                  ))}
                </Select>
              </FormControl>
            )
            })
          ]
        }}
        // Source and the kind's facets are both filterable and groupable.
        grouping={{
          value: groupFacetId,
          options: [
            { value: NO_GROUPING, label: tr('library.group.none') },
            { value: SLICING_PRESET_SOURCE_FACET.id, label: SLICING_PRESET_SOURCE_FACET.label },
            ...facets.map((facet) => ({ value: facet.id, label: facet.label }))
          ],
          onChange: (value) => {
            setPage(0)
            setGroupFacetId(value)
          }
        }}
        pageSizeValue={pageSize}
        pageSizeOptions={SLICING_PRESET_PAGE_SIZE_OPTIONS.map((value) => ({ value, label: tr('common.per-page', { count: value }) }))}
        onPageSizeChange={(value) => {
          setPage(0)
          setPageSize(value as SlicingPresetPageSize)
        }}
        pageSizeAriaLabel={tr('settings.presets.per-page-label')}
        pageSizeRenderValue={(value) => tr('common.per-page', { count: Number(value) })}
        sortValue={sortValue}
        sortOptions={sortOptions}
        onSortValueChange={(value) => {
          setPage(0)
          setSortPreferences((current) => ({
            ...current,
            [kind]: value as SlicingPresetPanelSortValue
          }))
        }}
        sortDirection={sortDirection}
        onSortDirectionChange={(direction) => {
          setPage(0)
          setSortDirection(direction)
        }}
        sortAriaLabel={tr('settings.presets.sort-label')}
      />

      {filteredProfiles.length === 0 ? (
        <Stack spacing={1.25}>
          {selectionActions}
          <EmptyState
            compact
            icon={<SearchRoundedIcon />}
            title={tr('settings.presets.no-match')}
            description={tr('settings.presets.no-match-description')}
          />
        </Stack>
      ) : groups ? (
        <Stack spacing={1.5}>
          {selectionActions}
          {groups.map((group) => (
            <Stack key={group.key} spacing={0.75}>
              <Typography level="title-sm" textColor="text.tertiary">{group.label} · {group.profiles.length}</Typography>
              <PresetRowList>{group.profiles.map(renderProfileRow)}</PresetRowList>
            </Stack>
          ))}
        </Stack>
      ) : (
        <Stack spacing={1.25}>
          {selectionActions}
          <PaginatedSection
            showingLabel={tr('common.showing-range', { start: safePage * pageSize + 1, end: Math.min(sortedProfiles.length, (safePage + 1) * pageSize), total: sortedProfiles.length })}
            previousDisabled={safePage === 0}
            nextDisabled={safePage >= pageCount - 1}
            onPrevious={() => setPage((current) => Math.max(0, current - 1))}
            onNext={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
            spacing={1.25}
          >
            <PresetRowList>{visibleProfiles.map(renderProfileRow)}</PresetRowList>
          </PaginatedSection>
        </Stack>
      )}
      {editor}
      {comparing && (
        <LazyDialogBoundary name="preset comparison" pendingLabel={tr('settings.presets.lazy.opening-comparison')} failureTitle={tr('settings.presets.lazy.failed-comparison')} onClose={() => setComparing(null)}>
          <ComparePresetsDialog
            kind={kind}
            left={comparing[0]}
            right={comparing[1]}
            slicerTargetId={slicerTargetId}
            onClose={() => setComparing(null)}
          />
        </LazyDialogBoundary>
      )}
    </Stack>
  )
}

/**
 * The frame around a run of preset rows.
 *
 * The rows are hairline-separated with no surface of their own, which reads correctly only when
 * something is already painted behind them. That held while this manager lived solely in a dialog
 * (`ScrollableModalDialog` supplies `background.surface`), but Settings, then Slicing puts it on
 * the page, where the rows landed straight on the app's background gradient with nothing framing
 * them, an unbounded list beside sibling blocks that are all outlined cards.
 *
 * Framed here rather than by the settings host so both hosts get one list, and so the frame cannot
 * drift from the rows it belongs to. `overflow: hidden` is what keeps the first and last row's
 * hover fill inside the rounded corners.
 */
function PresetRowList({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <Sheet variant="outlined" sx={{ borderRadius: 'sm', overflow: 'hidden' }}>
      <Stack spacing={0}>{children}</Stack>
    </Sheet>
  )
}

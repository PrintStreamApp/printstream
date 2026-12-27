/**
 * The printer picker's remembered view: sort, grouping, page size and the model and nozzle
 * filters, so a farm operator who narrows or orders the picker once finds it that way the next
 * time it opens and after a reload (the list-surface persistence rule in ui-conventions).
 *
 * The search text and the page index stay in the dialog and reset on every opening, as they do
 * on every other directory surface. The tag filter persists through `useTagFilter`, so this hook
 * leaves it alone; the dialog offers no pin.
 *
 * Lives beside `PrinterPickerDialog` rather than in `hooks/` because it exists only to feed that
 * dialog, like `useDirectorySortState` beside the toolbar.
 */
import { useCallback, useMemo } from 'react'
import type { DirectorySortOption } from './DirectoryControls'
import { useDirectorySortState } from './useDirectorySortState'
import { useLocalStorageState } from '../hooks/useLocalStorageState'
import { parseStoredStringArray } from '../lib/printersViewHelpers'
import {
  printerPickerGroupKey,
  printerPickerModelFilterKeys,
  printerPickerNozzleFilterKeys,
  printerPickerPageSizeKey,
  printerPickerRankedSortDirKey,
  printerPickerRankedSortKey,
  printerPickerSortDirKey,
  printerPickerSortKey
} from '../lib/storageKeys'
import { readCurrentWorkspaceScopeKey } from '../lib/workspaceScope'

export type PrinterPickerSort = 'match' | 'name' | 'model'
export type PrinterPickerGroup = 'none' | 'model'

/** The rows-per-page choices the picker's page-size menu offers; a stored value must be one. */
export const PRINTER_PICKER_PAGE_SIZES = [10, 25, 50] as const
const DEFAULT_PAGE_SIZE = 25
/** A stable empty selection, so the storage read is not re-keyed every render. */
const EMPTY: string[] = []

/** Accepts only a page size the menu offers, so a stale or hand-edited entry cannot stick. */
function parsePageSize(raw: string): number | null {
  const value = Number(raw)
  return (PRINTER_PICKER_PAGE_SIZES as readonly number[]).includes(value) ? value : null
}

function parseGroup(raw: string): PrinterPickerGroup | null {
  return raw === 'model' || raw === 'none' ? raw : null
}

/**
 * A stored facet selection, narrowed to what the current surface can show, and its setter.
 *
 * Callers pass different machines (the slice settings only offer compatible ones), so a saved
 * "Model: X1C" can open where no X1C is listed. Applied as stored, it would empty the list, and
 * when a surface has one facet or none the toolbar does not render the filter at all, leaving no
 * Clear control. So a selection applies only while its control is shown, and only its values that
 * are present.
 *
 * The values this surface cannot show are still right for the next one, so they are never
 * rewritten here: an edit replaces only the values this surface lists and keeps the rest.
 * (Clearing the filters is the exception; the dialog clears the stored selection outright.)
 */
function useFacetSelection(
  stored: string[],
  setStored: (value: string[]) => void,
  facets: readonly string[]
): [string[], (value: string[]) => void] {
  // Keyed on the facet VALUES: the nozzle facets are rebuilt on every status update, and a new
  // array each time would hand the dialog a new selection and reset its page on every tick.
  const facetKey = facets.join('\n')

  const effective = useMemo(() => {
    const present = facetKey === '' ? [] : facetKey.split('\n')
    if (present.length <= 1) return EMPTY
    const next = stored.filter((value) => present.includes(value))
    // Same identity when nothing was dropped, for the same reason.
    return next.length === stored.length ? stored : next
  }, [stored, facetKey])

  const setEffective = useCallback((value: string[]) => {
    const present = facetKey === '' ? [] : facetKey.split('\n')
    const hiddenHere = stored.filter((saved) => !present.includes(saved))
    setStored([...hiddenHere, ...value])
  }, [stored, setStored, facetKey])

  return [effective, setEffective]
}

/**
 * The picker's persisted view state, already narrowed to what this opening can display.
 *
 * @param hasRanks whether the caller ranks its entries; it chooses the sort key (a ranking
 *   surface remembers its own sort, default "Best match") and the default sort.
 * @param sortOptions the sort menu's options; a stored sort is validated against them.
 * @param modelFacets the model labels present in this opening's entries.
 * @param nozzleFacets the nozzle labels present in this opening's entries.
 * @returns the effective values the dialog renders, their setters, and `sortProps` to spread onto
 *   `DirectoryPrimaryToolbar`. The dialog resets its page itself when any of them change.
 */
export function usePrinterPickerPreferences({
  hasRanks,
  sortOptions,
  sortAriaLabel,
  modelFacets,
  nozzleFacets
}: {
  hasRanks: boolean
  sortOptions: ReadonlyArray<DirectorySortOption<PrinterPickerSort>>
  sortAriaLabel: string
  modelFacets: readonly string[]
  nozzleFacets: readonly string[]
}) {
  // Sort: one pair of keys per kind of surface. The ranked set always includes "match" and the
  // plain set never does, so each key is only ever validated against the same options and an
  // opening of one kind can never overwrite the other's saved order.
  const { sortBy, sortDirection, sortProps } = useDirectorySortState<PrinterPickerSort>({
    sortByKey: hasRanks ? printerPickerRankedSortKey : printerPickerSortKey,
    sortDirectionKey: hasRanks ? printerPickerRankedSortDirKey : printerPickerSortDirKey,
    options: sortOptions,
    defaultSortBy: hasRanks ? 'match' : 'name',
    defaultDirection: 'asc',
    ariaLabel: sortAriaLabel
  })

  // Ungrouped by default: every row carries its own model chip, so the group headings add
  // little until a farm is large enough that the user reaches for them deliberately.
  const [storedGroup, setGroup] = useLocalStorageState<PrinterPickerGroup>(printerPickerGroupKey, 'none', parseGroup, String)
  const [pageSize, setPageSize] = useLocalStorageState<number>(printerPickerPageSizeKey, DEFAULT_PAGE_SIZE, parsePageSize, String)

  // Facet filters hold workspace data, so they are kept per workspace route scope.
  const scope = readCurrentWorkspaceScopeKey()
  const [storedModels, setStoredModels] = useLocalStorageState<string[]>(
    printerPickerModelFilterKeys.at(scope),
    EMPTY,
    parseStoredStringArray
  )
  const [storedNozzleSizes, setStoredNozzleSizes] = useLocalStorageState<string[]>(
    printerPickerNozzleFilterKeys.at(scope),
    EMPTY,
    parseStoredStringArray
  )
  const [models, setModels] = useFacetSelection(storedModels, setStoredModels, modelFacets)
  const [nozzleSizes, setNozzleSizes] = useFacetSelection(storedNozzleSizes, setStoredNozzleSizes, nozzleFacets)

  // Grouping by model is only offered when there is more than one model; a saved "by model"
  // must not group (and drop every row's model chip) where the control to undo it is hidden.
  const groupingAvailable = modelFacets.length > 1
  const group: PrinterPickerGroup = groupingAvailable ? storedGroup : 'none'

  // Clearing means "show every machine", so it drops the saved values other surfaces would have
  // applied too; otherwise a cleared filter would reappear on the next surface that lists them.
  const clearFilters = useCallback(() => {
    setStoredModels([])
    setStoredNozzleSizes([])
  }, [setStoredModels, setStoredNozzleSizes])

  return {
    sortBy,
    sortDirection,
    sortProps,
    group,
    groupingAvailable,
    setGroup,
    pageSize,
    setPageSize,
    models,
    setModels,
    nozzleSizes,
    setNozzleSizes,
    clearFilters
  }
}

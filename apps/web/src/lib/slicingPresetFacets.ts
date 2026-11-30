/**
 * Per-kind filter facets for the slicing-profile manager.
 *
 * The three profile kinds carry genuinely different metadata, a nozzle diameter means nothing to
 * a filament preset, a material type means nothing to a printer preset, so the manager shows one
 * kind at a time (a tab per kind) with only the facets that apply to it. This module owns which
 * facets each kind has and how a profile's values are read; the UI only renders what it is given.
 *
 * Facet values are display-ready strings on purpose: the option list and the match test then use
 * the exact same value, so there is no formatter to keep in sync between them.
 *
 * Counterpart: `apps/web/src/components/settings/slicing-presets/` renders these; the profile
 * metadata itself comes from `slicingPresetSummarySchema` in `@printstream/shared`.
 */
import type { SlicingPresetSummary } from '@printstream/shared'
import {
  filterSlicingPresets,
  formatSlicingPresetSource,
  type SlicingPresetKind,
  type SlicingPresetSortDirection
} from './slicingPresetDirectory'
import { resolveProfileLayerHeight } from './slicingPresetSelection'
import { tr } from '../localization/i18n'

/** Selected values per facet id. A facet absent (or empty) constrains nothing. */
export type SlicingPresetFacetSelections = Record<string, string[]>

export interface SlicingPresetFacet {
  id: string
  /** Field label, e.g. "Printer model", in the shown language (a getter, read when rendered). */
  readonly label: string
  /** Select placeholder shown when nothing is picked, e.g. "All printer models", in the shown language. */
  readonly placeholder: string
  /** The profile's display-ready values for this facet; empty means it matches no selection. */
  valuesOf: (profile: SlicingPresetSummary) => string[]
}

function uniqueStrings(values: ReadonlyArray<string | undefined | null>): string[] {
  return Array.from(new Set(values.filter((value): value is string => Boolean(value && value.trim()))))
}

const MACHINE_FACETS: ReadonlyArray<SlicingPresetFacet> = [
  {
    id: 'printerModel',
    get label() { return tr('settings.presets.facet.printer-model') },
    get placeholder() { return tr('settings.presets.facet.all-printer-models') },
    valuesOf: (profile) => uniqueStrings(profile.printerModels ?? [])
  },
  {
    id: 'nozzle',
    get label() { return tr('settings.presets.facet.nozzle') },
    get placeholder() { return tr('settings.presets.facet.all-nozzles') },
    // Rendered with its unit so the option reads as a nozzle size rather than a bare number.
    valuesOf: (profile) => uniqueStrings((profile.nozzleDiameters ?? []).map((diameter) => `${diameter} mm`))
  }
]

const PROCESS_FACETS: ReadonlyArray<SlicingPresetFacet> = [
  {
    id: 'compatiblePrinter',
    get label() { return tr('settings.presets.facet.compatible-printer') },
    get placeholder() { return tr('settings.presets.facet.all-printers') },
    valuesOf: (profile) => uniqueStrings(profile.compatiblePrinters ?? [])
  },
  {
    id: 'layerHeight',
    get label() { return tr('settings.presets.facet.layer-height') },
    get placeholder() { return tr('settings.presets.facet.all-layer-heights') },
    // The preset's real `layer_height`, falling back to the name token for presets
    // that carry none (3MF project profiles): same rule as the slice picker.
    valuesOf: (profile) => uniqueStrings([resolveProfileLayerHeight(profile)])
  }
]

const FILAMENT_FACETS: ReadonlyArray<SlicingPresetFacet> = [
  {
    id: 'filamentType',
    get label() { return tr('settings.presets.facet.material-type') },
    get placeholder() { return tr('settings.presets.facet.all-material-types') },
    valuesOf: (profile) => uniqueStrings([profile.filamentType])
  },
  {
    id: 'filamentVendor',
    get label() { return tr('settings.presets.facet.brand') },
    get placeholder() { return tr('settings.presets.facet.all-brands') },
    valuesOf: (profile) => uniqueStrings([profile.filamentVendor])
  },
  {
    id: 'compatiblePrinter',
    get label() { return tr('settings.presets.facet.compatible-printer') },
    get placeholder() { return tr('settings.presets.facet.all-printers') },
    valuesOf: (profile) => uniqueStrings(profile.compatiblePrinters ?? [])
  }
]

export const SLICING_PRESET_FACETS: Record<SlicingPresetKind, ReadonlyArray<SlicingPresetFacet>> = {
  machine: MACHINE_FACETS,
  process: PROCESS_FACETS,
  filament: FILAMENT_FACETS
}

/** Source is filtered separately because its default follows the data, but it remains groupable. */
export const SLICING_PRESET_SOURCE_FACET: SlicingPresetFacet = {
  id: 'source',
  get label() { return tr('settings.presets.source') },
  get placeholder() { return tr('settings.presets.all-sources') },
  valuesOf: (profile) => [formatSlicingPresetSource(profile.source)]
}

/**
 * The values actually present in `profiles`, per facet, sorted for display. Only offering values
 * that exist keeps a tab from listing filters that can only ever return nothing.
 */
export function collectSlicingPresetFacetOptions(
  profiles: ReadonlyArray<SlicingPresetSummary>,
  facets: ReadonlyArray<SlicingPresetFacet>
): Record<string, string[]> {
  const options: Record<string, string[]> = {}
  for (const facet of facets) {
    const values = new Set<string>()
    for (const profile of profiles) {
      for (const value of facet.valuesOf(profile)) values.add(value)
    }
    options[facet.id] = Array.from(values).sort((left, right) =>
      left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }))
  }
  return options
}

/** How many facets currently constrain the list; drives the toolbar's active-filter badge. */
export function countActiveSlicingPresetFacets(selections: SlicingPresetFacetSelections): number {
  return Object.values(selections).filter((values) => values.length > 0).length
}

/** The facet `facetId` of `kind`, or null when it does not apply (e.g. a stale stored value). */
export function findSlicingPresetFacet(kind: SlicingPresetKind, facetId: string): SlicingPresetFacet | null {
  return SLICING_PRESET_FACETS[kind].find((facet) => facet.id === facetId) ?? null
}

export interface SlicingPresetGroup {
  key: string
  label: string
  profiles: SlicingPresetSummary[]
}

/** Key of the bucket for profiles carrying no value for the grouped facet; always sorted last. */
const UNGROUPED_KEY = ''

/**
 * Buckets `profiles` by a facet's values.
 *
 * A profile with SEVERAL values for the facet appears under each of them, a quality preset
 * compatible with six printers shows up under all six, which is the point of grouping by
 * compatible printer ("what can I use on the X1C?"). Rows are therefore not a partition of the
 * list, and the group counts can exceed the total. Selection is by profile id, so a profile
 * selected in one group reads as selected in the others too.
 */
export function groupSlicingPresetsByFacet(
  profiles: ReadonlyArray<SlicingPresetSummary>,
  facet: SlicingPresetFacet
): SlicingPresetGroup[] {
  const buckets = new Map<string, SlicingPresetGroup>()
  for (const profile of profiles) {
    const values = facet.valuesOf(profile)
    for (const value of values.length > 0 ? values : [null]) {
      // Keyed by the value, or by the empty key for no value, never by the shown "Unspecified".
      const key = value === null ? UNGROUPED_KEY : value.toLowerCase()
      const label = value ?? tr('settings.presets.facet.unspecified')
      const bucket = buckets.get(key) ?? { key, label, profiles: [] }
      bucket.profiles.push(profile)
      buckets.set(key, bucket)
    }
  }
  return Array.from(buckets.values()).sort((left, right) => {
    if (left.key === UNGROUPED_KEY) return 1
    if (right.key === UNGROUPED_KEY) return -1
    return left.label.localeCompare(right.label, undefined, { numeric: true, sensitivity: 'base' })
  })
}

/**
 * Sorts profiles by the first display value of a facet, with missing values kept at the end.
 * Multi-valued facets use their alphabetically first value so the order is deterministic; grouping
 * remains the better tool when someone needs to see a row under every compatible printer.
 */
export function sortSlicingPresetsByFacet(
  profiles: ReadonlyArray<SlicingPresetSummary>,
  facet: SlicingPresetFacet,
  sortDirection: SlicingPresetSortDirection
): SlicingPresetSummary[] {
  const directionMultiplier = sortDirection === 'asc' ? 1 : -1
  const compare = (left: string, right: string) => left.localeCompare(
    right,
    undefined,
    { numeric: true, sensitivity: 'base' }
  )
  const firstValue = (profile: SlicingPresetSummary): string | null => {
    const values = [...facet.valuesOf(profile)].sort(compare)
    return values[0] ?? null
  }

  return [...profiles].sort((left, right) => {
    const leftValue = firstValue(left)
    const rightValue = firstValue(right)
    if (leftValue === null && rightValue !== null) return 1
    if (rightValue === null && leftValue !== null) return -1

    const comparison = leftValue !== null && rightValue !== null
      ? compare(leftValue, rightValue)
      : 0
    const withNameFallback = comparison === 0 ? compare(left.name, right.name) : comparison
    return withNameFallback * directionMultiplier
  })
}

/**
 * Profiles of `kind` matching the search text and every constrained facet. Facets combine with
 * AND (each must match) while values within one facet combine with OR, which is what a
 * multi-select filter row reads as.
 */
export function filterSlicingPresetsForKind(
  profiles: ReadonlyArray<SlicingPresetSummary>,
  kind: SlicingPresetKind,
  search: string,
  selections: SlicingPresetFacetSelections
): SlicingPresetSummary[] {
  const facets = SLICING_PRESET_FACETS[kind]
  return filterSlicingPresets([...profiles], search, [kind]).filter((profile) =>
    facets.every((facet) => {
      const selected = selections[facet.id] ?? []
      if (selected.length === 0) return true
      return facet.valuesOf(profile).some((value) => selected.includes(value))
    }))
}

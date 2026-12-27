/**
 * Pure search / filter / sort / group logic and display helpers for the spool
 * library. Kept out of the view so it stays testable and the components stay
 * focused on rendering.
 */
import { amsUnitLetter, isAmsHtUnitId, isExternalTrayIndex, isRackAmsUnitId, printerModelHasDualNozzles, printerModelHasMultipleExternalSpools, type FilamentSpool, type FilamentSpoolStatus } from '@printstream/shared'
import { amsSlotName } from '../../lib/printerTrayMapping'
import { filamentColorDisplayName, resolveProjectFilamentColorName } from '../../lib/filamentColor'
import { tr } from '../../localization/i18n'

export type SpoolSort = 'used' | 'remaining' | 'brand' | 'type' | 'name'
export type SpoolGroupBy = 'none' | 'type' | 'brand' | 'color' | 'status'

export type SpoolFilterState = {
  search: string
  types: string[]
  brands: string[]
  statuses: FilamentSpoolStatus[]
}

export const EMPTY_FILTERS: SpoolFilterState = { search: '', types: [], brands: [], statuses: [] }

export function spoolSortOptions(): ReadonlyArray<{ value: SpoolSort; label: string }> {
  return [
    { value: 'used', label: tr('spools.sort.recently-used') },
    { value: 'remaining', label: tr('spools.sort.remaining') },
    { value: 'brand', label: tr('spools.field.brand') },
    { value: 'type', label: tr('spools.field.material-type') },
    { value: 'name', label: tr('spools.sort.name') }
  ]
}

export function spoolGroupOptions(): ReadonlyArray<{ value: SpoolGroupBy; label: string }> {
  return [
    { value: 'none', label: tr('spools.group.none') },
    { value: 'type', label: tr('spools.field.material-type') },
    { value: 'brand', label: tr('spools.field.brand') },
    { value: 'color', label: tr('spools.field.colour') },
    { value: 'status', label: tr('spools.field.status') }
  ]
}

export const STATUS_LABELS: Record<FilamentSpoolStatus, () => string> = {
  available: () => tr('spools.status.available'),
  loaded: () => tr('spools.status.loaded'),
  low: () => tr('spools.status.low'),
  empty: () => tr('spools.status.empty'),
  archived: () => tr('spools.status.archived')
}

export const STATUS_COLORS: Record<FilamentSpoolStatus, 'success' | 'primary' | 'warning' | 'danger' | 'neutral'> = {
  available: 'success',
  loaded: 'primary',
  low: 'warning',
  empty: 'danger',
  archived: 'neutral'
}

/**
 * The spool's colour name as stored or resolved, in English: its own name, else the Bambu palette
 * name (Bambu-branded spools) or the common name for an exactly known hex, else null. This is the
 * value for grouping keys and other data uses; show it through {@link spoolColorLabel}.
 */
export function spoolColorName(spool: Pick<FilamentSpool, 'colorName' | 'colorHex' | 'filamentType' | 'brand'>): string | null {
  if (spool.colorName) return spool.colorName
  // Resolve Bambu's palette names (e.g. "Jade White") only for Bambu-branded spools; a custom
  // spool reads as its plain common name ("White"). The brand, not a slicing preset that can be
  // attached to any filament, is the source of truth, so it is passed as the resolver's name.
  return resolveProjectFilamentColorName({ color: spool.colorHex, filamentName: spool.brand, filamentType: spool.filamentType })
}

/** The spool's colour name, or its hex when nothing names it, in English (a grouping key). */
export function friendlyColorName(spool: Pick<FilamentSpool, 'colorName' | 'colorHex' | 'filamentType' | 'brand'>): string | null {
  return spoolColorName(spool) ?? spool.colorHex
}

/** The spool's colour as shown: a common name in the shown language, else as {@link friendlyColorName}. */
export function spoolColorLabel(spool: Pick<FilamentSpool, 'colorName' | 'colorHex' | 'filamentType' | 'brand'>): string | null {
  return filamentColorDisplayName(friendlyColorName(spool))
}

/**
 * Human title for a spool, e.g. "Bambu PLA Basic: Scarlet Red". A colour nothing names (an
 * off-palette hex) is left out rather than shown as a raw hex: the spool's swatch already shows it.
 */
export function spoolTitle(spool: FilamentSpool): string {
  const material = spool.materialSubtype ?? spool.filamentType
  const left = [spool.brand, material].filter(Boolean).join(' ') || material
  const color = filamentColorDisplayName(spoolColorName(spool))
  return color ? tr('spools.title.with-colour', { material: left, color }) : left
}

/** Brand + material identity for a loaded spool, e.g. "Michael's PLA" (no colour; the AMS tooltip
 * already shows the colour separately). Falls back to the bare material when brand is unset. */
export function spoolIdentityLabel(spool: Pick<FilamentSpool, 'brand' | 'filamentType' | 'materialSubtype'>): string {
  const material = spool.materialSubtype ?? spool.filamentType
  return [spool.brand, material].filter(Boolean).join(' ') || material
}

/**
 * Find the spool the filament-manager has recorded as loaded into a specific AMS slot or external
 * tray, matched by loaded LOCATION (not RFID) so a manually-assigned custom spool is found too.
 * `slotId` is null for external trays. Returns the first match, or null.
 */
export function findLoadedSpoolForSlot(
  spools: readonly FilamentSpool[] | undefined | null,
  target: { printerId: string | null | undefined; amsId: number | null | undefined; slotId: number | null | undefined }
): FilamentSpool | null {
  if (!spools || !target.printerId || target.amsId == null) return null
  const targetSlot = target.slotId ?? null
  return spools.find((spool) =>
    spool.loadedPrinterId === target.printerId
    && spool.loadedAmsId === target.amsId
    && (spool.loadedSlotId ?? null) === targetSlot
  ) ?? null
}

/** Where a spool is loaded, split into the printer and the slot on it, for layouts that show them on separate lines. */
export interface LoadedLocationParts {
  /** The printer's name, or the "unknown printer" label when the spool's printer is gone. */
  printer: string
  /** The slot on that printer, e.g. "AMS A slot 2" or "External spool", or null when not recorded. */
  slot: string | null
}

/** Where a spool is currently loaded, as its printer and slot, or null when it is not loaded. */
export function loadedLocationParts(spool: FilamentSpool): LoadedLocationParts | null {
  if (spool.loadedAmsId == null && !spool.loadedPrinterId) return null
  let slot: string | null = null
  const printerModel = spool.loadedPrinterModel ?? ''
  if (spool.loadedAmsId != null && isExternalTrayIndex(spool.loadedAmsId)) {
    // Only dual-nozzle machines have two external spools; a side label on a
    // single-nozzle (or unknown-model) printer would be noise. A nozzle rack has one per hotend.
    if (!printerModelHasDualNozzles(printerModel) && printerModelHasMultipleExternalSpools(printerModel)) {
      slot = tr('printer.external-spool.numbered', { number: 256 - spool.loadedAmsId })
    } else if (!printerModelHasDualNozzles(printerModel)) slot = tr('spools.location.external')
    else slot = spool.loadedAmsId === 255 ? tr('spools.location.external-right') : tr('spools.location.external-left')
  } else if (spool.loadedAmsId != null && (isAmsHtUnitId(spool.loadedAmsId) || isRackAmsUnitId(spool.loadedAmsId))) {
    // An AMS HT is "HT-A" and a rack's own AMS "AMS-3H", never "AMS" and a letter.
    slot = amsSlotName(spool.loadedAmsId, spool.loadedSlotId ?? 0)
  } else if (spool.loadedAmsId != null) {
    const unit = amsUnitLetter(spool.loadedAmsId)
    slot = spool.loadedSlotId != null
      ? tr('spools.location.ams-slot', { unit, slot: spool.loadedSlotId + 1 })
      : tr('spools.location.ams', { unit })
  }
  return { printer: spool.loadedPrinterName ?? tr('spools.location.unknown-printer'), slot }
}

/** Where a spool is currently loaded, e.g. "X1C · AMS A slot 2", or null. */
export function formatLoadedLocation(spool: FilamentSpool): string | null {
  const parts = loadedLocationParts(spool)
  if (!parts) return null
  if (spool.loadedPrinterName == null) {
    return parts.slot ? tr('spools.location.unknown-printer-with-slot', { slot: parts.slot }) : parts.printer
  }
  return parts.slot ? tr('spools.location.printer-with-slot', { printer: parts.printer, slot: parts.slot }) : parts.printer
}

export function deriveFacets(spools: FilamentSpool[]): { types: string[]; brands: string[] } {
  const types = new Set<string>()
  const brands = new Set<string>()
  for (const spool of spools) {
    if (spool.filamentType) types.add(spool.filamentType)
    if (spool.brand) brands.add(spool.brand)
  }
  return {
    types: [...types].sort((a, b) => a.localeCompare(b)),
    brands: [...brands].sort((a, b) => a.localeCompare(b))
  }
}

export function countActiveFilters(filters: SpoolFilterState): number {
  return filters.types.length + filters.brands.length + filters.statuses.length
}

function matchesSearch(spool: FilamentSpool, query: string): boolean {
  if (!query) return true
  const haystack = [
    spool.brand, spool.filamentType, spool.materialSubtype, friendlyColorName(spool), spoolColorLabel(spool),
    spool.vendor, spool.serial, spool.notes, spool.loadedPrinterName
  ].filter(Boolean).join(' ').toLowerCase()
  return haystack.includes(query.toLowerCase())
}

export function applyFilters(spools: FilamentSpool[], filters: SpoolFilterState, extraSearchText?: (id: string) => string): FilamentSpool[] {
  return spools.filter((spool) => {
    if (!matchesSearch(spool, filters.search.trim()) && !(extraSearchText?.(spool.id).toLowerCase().includes(filters.search.trim().toLowerCase()) ?? false)) return false
    if (filters.types.length > 0 && !filters.types.includes(spool.filamentType)) return false
    if (filters.brands.length > 0 && !(spool.brand && filters.brands.includes(spool.brand))) return false
    if (filters.statuses.length > 0 && !filters.statuses.includes(spool.status)) return false
    return true
  })
}

export function sortSpools(spools: FilamentSpool[], sort: SpoolSort, direction: 'asc' | 'desc'): FilamentSpool[] {
  const factor = direction === 'asc' ? 1 : -1
  const compare = (a: FilamentSpool, b: FilamentSpool): number => {
    switch (sort) {
      case 'remaining':
        return (a.remainingGrams - b.remainingGrams) * factor
      case 'brand':
        return (a.brand ?? '').localeCompare(b.brand ?? '') * factor
      case 'type':
        return a.filamentType.localeCompare(b.filamentType) * factor
      case 'name':
        return spoolTitle(a).localeCompare(spoolTitle(b)) * factor
      case 'used':
      default: {
        // "Recently used" = last seen loaded in a slot, falling back to the last edit.
        const av = a.lastSeenAt ?? a.updatedAt
        const bv = b.lastSeenAt ?? b.updatedAt
        return (av < bv ? -1 : av > bv ? 1 : 0) * factor
      }
    }
  }
  return [...spools].sort(compare)
}

export type SpoolGroup = { key: string; label: string; spools: FilamentSpool[] }

export function groupSpools(spools: FilamentSpool[], group: SpoolGroupBy): SpoolGroup[] {
  if (group === 'none') return [{ key: 'all', label: '', spools }]
  const buckets = new Map<string, SpoolGroup>()
  for (const spool of spools) {
    // The bucket key comes from the value, never the shown label: a missing brand or color has its
    // own key, so a brand literally named like the translated "Unbranded" stays a separate group.
    let label: string
    let key: string
    switch (group) {
      case 'type': label = spool.filamentType; key = `value:${label.toLowerCase()}`; break
      case 'brand': {
        label = spool.brand ?? tr('spools.group.unbranded')
        key = spool.brand ? `value:${spool.brand.toLowerCase()}` : 'none'
        break
      }
      case 'color': {
        // Keyed by the English value, labelled in the shown language.
        const color = friendlyColorName(spool)
        label = spoolColorLabel(spool) ?? tr('spools.group.no-colour')
        key = color ? `value:${color.toLowerCase()}` : 'none'
        break
      }
      case 'status': label = STATUS_LABELS[spool.status](); key = `status:${spool.status}`; break
      default: label = ''; key = ''
    }
    const bucket = buckets.get(key) ?? { key, label, spools: [] }
    bucket.spools.push(spool)
    buckets.set(key, bucket)
  }
  return [...buckets.values()].sort((a, b) => a.label.localeCompare(b.label))
}

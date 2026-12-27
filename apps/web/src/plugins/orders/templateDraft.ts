import { randomUUID, type OrderTemplate, type OrderTemplateVariantInput } from '@printstream/shared'
import { tr } from '../../localization/i18n'

/**
 * Helpers for the orders template editor's grouped per-file draft state.
 */
export interface TemplateDraftPlateQuantity {
  plate: number
  quantity: number
}

export interface TemplateDraftItem {
  /**
   * Stable client-generated id, used as the React list key. Insertion and
   * mid-list deletion are supported, so an array-index key would migrate a row's
   * local state (file picker, plates query) onto the wrong remaining row.
   */
  id: string
  libraryFileId: string
  libraryFileName: string
  notes: string
  plateQuantities: TemplateDraftPlateQuantity[]
}

export interface TemplateDraftVariant {
  /** Stable client-generated id for the React list key (see TemplateDraftItem). */
  id: string
  name: string
  /**
   * The template's default variant: the one a new template starts with. An order that selects
   * only one copy of it does not name the variant, so its name can be in any language.
   */
  isDefault: boolean
  items: TemplateDraftItem[]
}

/** An empty, non-default variant with the given name, for the editor's "add variant" action. */
export function createEmptyTemplateDraftVariant(name: string): TemplateDraftVariant {
  return {
    id: randomUUID(),
    name,
    isDefault: false,
    items: [createEmptyTemplateDraftItem()]
  }
}

/** The variant a new template starts with: the default, named in the shown language. */
export function createDefaultTemplateDraftVariant(): TemplateDraftVariant {
  return {
    ...createEmptyTemplateDraftVariant(tr('orders.template-dialog.default-variant')),
    isDefault: true
  }
}

export function createEmptyTemplateDraftItem(): TemplateDraftItem {
  return {
    id: randomUUID(),
    libraryFileId: '',
    libraryFileName: '',
    notes: '',
    plateQuantities: [{ plate: 1, quantity: 1 }]
  }
}

export function groupTemplateItems(items: OrderTemplate['items']): TemplateDraftItem[] {
  const grouped = new Map<string, { item: Omit<TemplateDraftItem, 'plateQuantities' | 'id'>; plateTotals: Map<number, number> }>()

  for (const entry of items) {
    const key = [entry.libraryFileId ?? '', entry.libraryFileName, entry.notes ?? ''].join('\u0000')
    const existing = grouped.get(key)
    if (!existing) {
      grouped.set(key, {
        item: {
          libraryFileId: entry.libraryFileId ?? '',
          libraryFileName: entry.libraryFileName,
          notes: entry.notes ?? ''
        },
        plateTotals: new Map([[normalizePlate(entry.plate), normalizeQuantity(entry.quantity)]])
      })
      continue
    }

    const plate = normalizePlate(entry.plate)
    existing.plateTotals.set(plate, (existing.plateTotals.get(plate) ?? 0) + normalizeQuantity(entry.quantity))
  }

  return Array.from(grouped.values(), ({ item, plateTotals }) => ({
    id: randomUUID(),
    ...item,
    plateQuantities: Array.from(plateTotals.entries())
      .map(([plate, quantity]) => ({ plate, quantity }))
      .sort((left, right) => left.plate - right.plate)
  }))
}

export function groupTemplateVariants(variants: OrderTemplate['variants']): TemplateDraftVariant[] {
  if (variants.length === 0) {
    return [createDefaultTemplateDraftVariant()]
  }

  return variants.map((variant) => ({
    id: randomUUID(),
    name: variant.name,
    isDefault: variant.isDefault,
    items: groupTemplateItems(variant.items)
  }))
}

export function flattenTemplateDraftItems(items: TemplateDraftItem[]): OrderTemplateVariantInput['items'] {
  return items.flatMap((item) => item.plateQuantities
    .map((entry) => ({
      libraryFileId: item.libraryFileId,
      plate: normalizePlate(entry.plate),
      quantity: normalizeQuantity(entry.quantity),
      notes: item.notes || null
    }))
    .filter((entry) => entry.quantity > 0))
}

export function flattenTemplateDraftVariants(variants: TemplateDraftVariant[]): OrderTemplateVariantInput[] {
  return variants.map((variant) => ({
    name: variant.name.trim(),
    // Always sent, so the server never falls back to recognizing the default by its English name.
    isDefault: variant.isDefault,
    items: flattenTemplateDraftItems(variant.items)
  }))
}

export function getTemplateDraftItemQuantity(item: TemplateDraftItem, plate: number): number {
  return item.plateQuantities.find((entry) => entry.plate === normalizePlate(plate))?.quantity ?? 0
}

export function getTemplateDraftItemTotalQuantity(item: TemplateDraftItem): number {
  return item.plateQuantities.reduce((total, entry) => total + normalizeQuantity(entry.quantity), 0)
}

export function setTemplateDraftItemPlateQuantity(item: TemplateDraftItem, plate: number, quantity: number): TemplateDraftItem {
  const normalizedPlate = normalizePlate(plate)
  const normalizedQuantity = normalizeQuantity(quantity)
  const next = item.plateQuantities.filter((entry) => entry.plate !== normalizedPlate)
  if (normalizedQuantity > 0) {
    next.push({ plate: normalizedPlate, quantity: normalizedQuantity })
  }
  return {
    ...item,
    plateQuantities: next.sort((left, right) => left.plate - right.plate)
  }
}

export function renameTemplateDraftItemPlate(item: TemplateDraftItem, previousPlate: number, nextPlate: number): TemplateDraftItem {
  const previous = normalizePlate(previousPlate)
  const next = normalizePlate(nextPlate)
  if (previous === next) return item

  const movingQuantity = getTemplateDraftItemQuantity(item, previous)
  const withoutPrevious = removeTemplateDraftItemPlate(item, previous)
  if (movingQuantity <= 0) return withoutPrevious

  return setTemplateDraftItemPlateQuantity(
    withoutPrevious,
    next,
    getTemplateDraftItemQuantity(withoutPrevious, next) + movingQuantity
  )
}

export function addTemplateDraftItemPlate(item: TemplateDraftItem): TemplateDraftItem {
  const existing = new Set(item.plateQuantities.map((entry) => entry.plate))
  let nextPlate = 1
  while (existing.has(nextPlate)) {
    nextPlate += 1
  }
  return setTemplateDraftItemPlateQuantity(item, nextPlate, 1)
}

/**
 * Point a draft item at a newly picked file, with no plate chosen yet. Which plates exist is only
 * known once the file's index loads, so {@link startTemplateDraftItemPlates} chooses then; until
 * it does, the item's total is zero and the template cannot be saved.
 */
export function pickTemplateDraftItemFile(
  item: TemplateDraftItem,
  file: { id: string; name: string }
): TemplateDraftItem {
  return { ...item, libraryFileId: file.id, libraryFileName: file.name, plateQuantities: [] }
}

/**
 * Give a newly picked file its starting quantity: one copy of its first plate. A file exported
 * from one plate of a larger project keeps that plate's original number, so the first plate is
 * not always plate 1. `plateIndexes` is empty when the file has no readable index, and then
 * plate 1 is the only sensible guess.
 *
 * Returns the item unchanged when it has moved on to another file or already has quantities, so
 * a slow index read never overwrites a later choice.
 */
export function startTemplateDraftItemPlates(
  item: TemplateDraftItem,
  libraryFileId: string,
  plateIndexes: number[]
): TemplateDraftItem {
  if (item.libraryFileId !== libraryFileId || item.plateQuantities.length > 0) return item
  return setTemplateDraftItemPlateQuantity(item, plateIndexes[0] ?? 1, 1)
}

/**
 * Set one plate's quantity in a file whose plates are known, dropping any quantity held for a
 * plate the file does not have (it may have been replaced since the template was saved). The
 * editor lists only existing plates, so a leftover would be saved without ever being shown.
 */
export function setIndexedTemplateDraftItemPlateQuantity(
  item: TemplateDraftItem,
  plate: number,
  quantity: number,
  plateIndexes: number[]
): TemplateDraftItem {
  const existingPlates = item.plateQuantities.filter((entry) => plateIndexes.includes(entry.plate))
  return setTemplateDraftItemPlateQuantity({ ...item, plateQuantities: existingPlates }, plate, quantity)
}

export function removeTemplateDraftItemPlate(item: TemplateDraftItem, plate: number): TemplateDraftItem {
  const normalizedPlate = normalizePlate(plate)
  return {
    ...item,
    plateQuantities: item.plateQuantities.filter((entry) => entry.plate !== normalizedPlate)
  }
}

function normalizePlate(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(1, Math.trunc(value))
}

function normalizeQuantity(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(999, Math.trunc(value)))
}
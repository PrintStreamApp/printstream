/**
 * Plans "Sync materials with AMS" in BambuStudio's two modes (`SyncAmsDialog`).
 *
 * Mapping gives each material the project uses the best loaded one, so the model keeps its colours
 * whatever order the AMS holds them in. Direct Override replaces the list with the slots, in order.
 */
import {
  evaluateQueueMatch,
  isRackAmsUnitId,
  MAX_PHYSICAL_FILAMENTS,
  mixedNozzleMinEngineVersion,
  studioColorDistance,
  type QueueLoadedSlot,
  type QueueRequiredFilament,
  trayIndexToAmsSlot
} from '@printstream/shared'
import type { SliceMaterialOption } from '../../lib/slicingPresetMatching'
import { slicingPresetAlias } from '../../lib/slicingPresetSelection'
import type { AddedMaterialChoice, MaterialSyncEntry } from './useMaterialSlots'

/** A project material to find a loaded one for. */
export interface MappableMaterial {
  projectFilamentId: number
  /** Its place in the list, from 1. */
  number: number
  type: string
  color: string
  presetName: string | null
  /** Its product, from {@link productOf}; null when not known. */
  product: MaterialProduct | null
}

/** The chosen AMS slot per project material, or null for one that stays as it is. */
export type AmsMapping = Readonly<Record<number, number | null>>

function loadedSlot(option: SliceMaterialOption): QueueLoadedSlot {
  return {
    trayIndex: option.trayId!,
    filamentType: option.materialType,
    color: option.color,
    remainPercent: option.remainPercent,
    remainingGrams: option.remainingGrams,
    occupied: true,
    // The sync moves the material to its slot's nozzle, so no slot is out of reach.
    nozzleId: null
  }
}

/**
 * The slot each material starts on, as BambuStudio's mapper picks it (`DevMapping.cpp`). Only a slot of
 * the same kind of material counts; with none loaded a material stays as it is.
 *
 * On most printers the closest pair of material and slot goes first and takes its slot, so two reds in
 * the project do not become one while another slot is free (`_run_legacy_greedy_ams_mapping`). A slot
 * in use serves a second material only in exactly its colour, or when nothing else of its kind is left.
 * On a rack that feeds each hotend directly every material picks for itself and slots may be shared
 * (`_run_hotend_rack_color_mapping`).
 *
 * A slot of the same product beats every slot of another one, whatever its colour: PLA Basic in blue
 * before PLA Matte in red for a red PLA Basic. Only on printers that can mix nozzle sizes does the
 * colour come first, as in BambuStudio (`SyncAmsDialog::auto_map`, `multi_nozzle_rules.json`).
 *
 * @param printerModel The printer sliced for.
 */
export function matchMaterialsToAms(
  materials: readonly MappableMaterial[],
  options: readonly SliceMaterialOption[],
  printerModel: string
): Record<number, number | null> {
  const isColorFirst = mixedNozzleMinEngineVersion(printerModel) !== null
  const slots = options.map((option): ProductSlot => ({ ...loadedSlot(option), product: productOf(option) }))
  const open = new Map(materials.map((material): [number, Requirement] => [
    material.projectFilamentId, { ...requirementOf(material), product: isColorFirst ? null : material.product }
  ]))
  const mapping: Record<number, number | null> = {}

  if (!slots.some(isRackAmsSlot)) {
    const taken = new Set<ProductSlot>()
    for (;;) {
      const closest = closestPair(open, slots, taken)
      if (!closest) break
      mapping[closest.materialId] = closest.slot.trayIndex
      taken.add(closest.slot)
      open.delete(closest.materialId)
    }
  }

  // What is left has no slot of its own to take, and shares the nearest.
  for (const [materialId, required] of open) mapping[materialId] = bestSlot(required, slots)?.slot.trayIndex ?? null
  return mapping
}

/** What tells one product from another, such as PLA Basic from PLA Matte. */
export interface MaterialProduct {
  /** The Bambu filament id, which a tray reports and an installed preset carries. */
  filamentId: string | null
  /** Its preset's name without the printer part, for a preset a project brought along without an id. */
  presetName: string | null
}

/** Which product a material choice is; null when it names neither a filament id nor a preset. */
export function productOf(option: Pick<SliceMaterialOption, 'filamentId' | 'profileId' | 'material' | 'source' | 'spoolId'>): MaterialProduct | null {
  const filamentId = option.filamentId ?? null
  // A spool or tray without a preset has only text in `material`.
  const namesPreset = option.profileId !== null || (option.source === 'manual' && !option.spoolId)
  const presetName = namesPreset && option.material ? slicingPresetAlias({ name: option.material }) : null
  return filamentId || presetName ? { filamentId, presetName } : null
}

/** Whether two materials are one product. The ids decide when both are known, as in BambuStudio. */
function isSameProduct(left: MaterialProduct, right: MaterialProduct | null): boolean {
  if (left.filamentId && right?.filamentId) return left.filamentId === right.filamentId
  return left.presetName !== null && left.presetName === right?.presetName
}

/** A loaded slot with its product. */
type ProductSlot = QueueLoadedSlot & { product: MaterialProduct | null }

/** A material to place. The product is null when it is unknown or does not count on this printer. */
type Requirement = QueueRequiredFilament & { product: MaterialProduct | null }

/** Added to the colour distance of a slot with another product, and larger than any such distance. */
const OTHER_PRODUCT_DISTANCE = 10_000

/** A project material in the terms of the shared matcher. */
function requirementOf(material: MappableMaterial): QueueRequiredFilament {
  return { id: 1, filamentType: material.type, color: material.color, filamentName: material.presetName }
}

/** Whether a slot belongs to the AMS built into an H3C's or P3C's rack. */
function isRackAmsSlot(slot: QueueLoadedSlot): boolean {
  const unitId = trayIndexToAmsSlot(slot.trayIndex)?.amsId
  return unitId !== undefined && isRackAmsUnitId(unitId)
}

interface SlotChoice {
  slot: ProductSlot
  /** Colour distance, and the product's share of it. */
  distance: number
}

/** The open material and slot that suit each other best, or null when no open material has a slot to take. */
function closestPair(
  open: ReadonlyMap<number, Requirement>,
  slots: readonly ProductSlot[],
  taken: ReadonlySet<ProductSlot>
): (SlotChoice & { materialId: number }) | null {
  let closest: (SlotChoice & { materialId: number }) | null = null
  for (const [materialId, required] of open) {
    const free = slots.filter((slot) => !taken.has(slot) || studioColorDistance(required.color, slot.color) === 0)
    const choice = bestSlot(required, free)
    if (choice && (!closest || choice.distance < closest.distance)) closest = { ...choice, materialId }
  }
  return closest
}

/**
 * The slot of the same material that suits best: its product where that counts, then its colour. Among
 * slots in exactly the right colour the print dialog's matcher knows which spool to use.
 */
function bestSlot(required: Requirement, slots: readonly ProductSlot[]): SlotChoice | null {
  const candidates = slots
    .filter((slot) => evaluateQueueMatch([required], [slot], { allowTypeOnlyMatch: true }).matched)
    .map((slot) => ({ slot, distance: slotDistance(required, slot) }))
    .sort((a, b) => a.distance - b.distance)
  const isOfProduct = (choice: SlotChoice) => choice.distance < OTHER_PRODUCT_DISTANCE
  const favoured = candidates.some(isOfProduct) ? candidates.filter(isOfProduct) : candidates

  const [exact = -1] = evaluateQueueMatch([required], favoured.map(({ slot }) => slot), { allowTypeOnlyMatch: false }).amsMapping
  return favoured.find(({ slot }) => slot.trayIndex === exact) ?? favoured[0] ?? null
}

/** How far a slot is from a material. A product nobody knows is not held against any slot. */
function slotDistance(required: Requirement, slot: ProductSlot): number {
  const isOtherProduct = required.product !== null && !isSameProduct(required.product, slot.product)
  // Studio's own colour distance, which ranks pairs differently from the one the rest of the app uses.
  return studioColorDistance(required.color, slot.color) + (isOtherProduct ? OTHER_PRODUCT_DISTANCE : 0)
}

/** The loaded materials no project material takes, as far as the list has room for them. */
export function unusedAmsOptions(
  mapping: AmsMapping,
  options: readonly SliceMaterialOption[],
  materialCount: number
): SliceMaterialOption[] {
  const taken = new Set(Object.values(mapping))
  return options.filter((option) => !taken.has(option.trayId)).slice(0, Math.max(0, MAX_PHYSICAL_FILAMENTS - materialCount))
}

/** The new material list for Mapping: each used material in its place, then any added ones. */
export function mappingSyncEntries(
  materials: readonly MappableMaterial[],
  mapping: AmsMapping,
  options: readonly SliceMaterialOption[],
  added: readonly SliceMaterialOption[],
  choiceOf: (option: SliceMaterialOption) => AddedMaterialChoice
): MaterialSyncEntry[] {
  const optionFor = (trayId: number | null | undefined) => options.find((option) => trayId != null && option.trayId === trayId)
  return [
    ...materials.map((material): MaterialSyncEntry => {
      const option = optionFor(mapping[material.projectFilamentId])
      return { projectFilamentId: material.projectFilamentId, choice: option ? choiceOf(option) : null }
    }),
    ...added.map((option): MaterialSyncEntry => ({ projectFilamentId: null, choice: choiceOf(option) }))
  ]
}

/** The new material list for Direct Override: the slots in order, over the materials in order. */
export function overrideSyncEntries(
  physicalIds: readonly number[],
  options: readonly SliceMaterialOption[],
  choiceOf: (option: SliceMaterialOption) => AddedMaterialChoice
): MaterialSyncEntry[] {
  return options.map((option, index) => ({ projectFilamentId: physicalIds[index] ?? null, choice: choiceOf(option) }))
}

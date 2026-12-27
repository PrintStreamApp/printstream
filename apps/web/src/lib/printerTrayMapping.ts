/**
 * Shared, behavior-identical helpers for the printer "tray / filament mapping"
 * pickers used by both the library print dialog (`pages/LibraryView.tsx`) and
 * the printer-storage print dialog (`components/PrinterStorageModal.tsx`).
 *
 * Only the pieces that were byte-for-byte identical between the two call sites
 * live here:
 *   - the `PrinterTrayGroup<T>` shape (a labelled bucket of tray options),
 *   - `filterTrayGroupsForFilament` (drop trays whose nozzle can't feed a
 *     filament, then drop emptied groups),
 *   - `sanitizeTrayMapping` (trim trailing unset entries off a mapping array),
 *   - `amsUnitLetter` (0-based AMS unit id -> spreadsheet-style letter), now
 *     re-exported from `@printstream/shared`'s `ams-tray-index` so the labelling
 *     (including the AMS HT 128+ band) stays in one place, plus the unit and slot
 *     names built on it, which name an AMS HT "HT-A" as BambuStudio does.
 *
 * The global tray index a slot maps to for `ams_mapping` is NOT computed here:
 * use `amsTrayIndex()` from `@printstream/shared` (the single source of truth,
 * mirroring BambuStudio's `GetTrayIndexMap`) rather than `unitId * 4 + slotId`,
 * which is wrong for AMS HT (N3S) units.
 *
 * The tray-group BUILDERS, the default-mapping seeding, the compatibility-issue
 * computation, and the picker COMPONENTS still differ between the two sites and
 * are deliberately NOT shared here: see the dedup notes in those files.
 *
 * The group type is generic over the tray-option element so the two sites can
 * keep their own (drifted) tray-option shapes while still sharing this logic;
 * the only fields touched here are `group.trays` and `tray.nozzleId`.
 */

import { amsSlotLabelText, amsUnitLetter, amsUnitNameText, isAmsHtUnitId, isRackAmsUnitId } from '@printstream/shared'
import { tr, trText } from '../localization/i18n'

/** Minimal tray-option contract this module needs (nozzle the slot feeds). */
export interface TrayNozzleInfo {
  nozzleId: number | null
}

/** A labelled bucket of tray options (an AMS unit or the external-spool group). */
export interface PrinterTrayGroup<T extends TrayNozzleInfo> {
  key: string
  label: string
  trays: T[]
}

/**
 * Restrict tray groups to slots that can feed a filament's required nozzle.
 * Trays with no known nozzle (`null`) stay eligible; groups that end up empty
 * are dropped. A `null` requirement leaves the groups untouched.
 */
export function filterTrayGroupsForFilament<T extends TrayNozzleInfo>(
  groups: PrinterTrayGroup<T>[],
  requiredNozzleId: number | null
): PrinterTrayGroup<T>[] {
  if (requiredNozzleId == null) return groups
  return groups
    .map((group) => ({
      ...group,
      trays: group.trays.filter((tray) => tray.nozzleId == null || tray.nozzleId === requiredNozzleId)
    }))
    .filter((group) => group.trays.length > 0)
}

/**
 * Trim trailing unset entries off a mapping array. Every used filament must
 * already have a chosen slot before this is called (the submit button is gated
 * on the mapping being complete), so any remaining `-1` is for an unused
 * filament and is safe to drop or clamp to 0. Returns `undefined` when nothing
 * is mapped.
 */
export function sanitizeTrayMapping(mapping: number[] | undefined): number[] | undefined {
  if (!mapping || mapping.length === 0) return undefined
  let lastSet = -1
  for (let i = 0; i < mapping.length; i++) {
    if ((mapping[i] ?? -1) >= 0) lastSet = i
  }
  if (lastSet === -1) return undefined
  return mapping.slice(0, lastSet + 1).map((value) => (value < 0 ? 0 : value))
}

/**
 * Spreadsheet-style letter for a 0-based AMS unit id (0->A, 25->Z, 26->AA, ...),
 * with AMS HT (N3S) units in the 128+ band folded back to A-Y. Re-exported from
 * the shared `ams-tray-index` module so the labelling stays in one place; kept
 * exported here because many web components import it from this module.
 *
 * The letter alone never names an AMS HT: that unit is "HT-A", not "AMS A". Use
 * `amsSlotBadge` for a slot badge, the name helpers below for standalone labels,
 * and the sentence helpers at the end, which switch to each sentence's HT variant
 * ("Refresh HT-A") so "AMS" is never put in front of an HT unit.
 */
export { amsSlotBadge, amsUnitLetter } from '@printstream/shared'

/** Whether a unit goes by its own full name ("HT-A", "AMS-3H") rather than "AMS" and a letter. */
function hasOwnUnitName(unitId: number): boolean {
  return isAmsHtUnitId(unitId) || isRackAmsUnitId(unitId)
}

/** A unit's name in the shown language: "AMS A", "HT-A" for an AMS HT, "AMS-3H" for a rack's own. */
export function amsUnitName(unitId: number): string {
  return trText(amsUnitNameText(unitId))
}

/** A slot's name in the shown language: "AMS A slot 1", or "HT-A" for an AMS HT's single slot. */
export function amsSlotName(unitId: number, slotIndex: number): string {
  return trText(amsSlotLabelText(unitId, slotIndex))
}

/** A slot's compact title: "AMS A1", or "HT-A" for an AMS HT's single slot. */
export function amsSlotTitle(unitId: number, slotIndex: number): string {
  if (hasOwnUnitName(unitId)) return amsSlotName(unitId, slotIndex)
  return tr('ams.slot.title', { unit: amsUnitLetter(unitId), slot: slotIndex + 1 })
}

/**
 * A slot named with the material loaded in it, for menus: "AMS A slot 1 (PLA)", or "HT-A · PLA"
 * for an AMS HT's single slot. Without a material it is just the slot's name.
 */
export function amsSlotMenuLabel(unitId: number, slotIndex: number, filamentType?: string | null): string {
  if (hasOwnUnitName(unitId)) {
    const name = amsSlotName(unitId, slotIndex)
    return filamentType ? tr('ams.slot.title-with-type', { slot: name, type: filamentType }) : name
  }
  const letter = amsUnitLetter(unitId)
  return filamentType
    ? tr('printer.ams.slot-label-with-type', { letter, slot: slotIndex + 1, type: filamentType })
    : tr('printer.ams.slot-label', { letter, slot: slotIndex + 1 })
}

/**
 * A slot as the calibration flows name it: "AMS A slot 1 (PLA)", or "HT-A · PLA" for an AMS HT's
 * single slot, which is named by the unit alone.
 */
export function amsCalibrationSlotLabel(unitId: number, slotIndex: number, filamentType?: string | null): string {
  if (hasOwnUnitName(unitId)) return amsSlotMenuLabel(unitId, slotIndex, filamentType)
  const unit = amsUnitLetter(unitId)
  return filamentType
    ? tr('ams.slot.calibration-label-with-type', { unit, slot: slotIndex + 1, type: filamentType })
    : tr('ams.slot.calibration-label', { unit, slot: slotIndex + 1 })
}

/** The AMS drying dialog's title: "AMS A drying", or "HT-A drying" for an AMS HT. */
export function amsUnitDryingTitle(unitId: number): string {
  if (hasOwnUnitName(unitId)) return tr('ams.drying.dialog-title-ht', { unit: amsUnitName(unitId) })
  return tr('ams.drying.dialog-title', { unit: amsUnitLetter(unitId) })
}

/** The printer card's drying button label: view a running cycle or start one, named for the unit. */
export function amsUnitDryingActionLabel(unitId: number, dryingActive: boolean): string {
  const ownName = hasOwnUnitName(unitId) ? amsUnitName(unitId) : null
  if (dryingActive) {
    return ownName
      ? tr('printer.ams.view-unit-drying-ht', { letter: ownName })
      : tr('printer.ams.view-unit-drying', { letter: amsUnitLetter(unitId) })
  }
  return ownName
    ? tr('printer.ams.start-unit-drying-ht', { letter: ownName })
    : tr('printer.ams.start-unit-drying', { letter: amsUnitLetter(unitId) })
}

/** The printer card's refresh button label: "Refresh AMS A", or "Refresh HT-A" for an AMS HT. */
export function amsUnitRefreshLabel(unitId: number): string {
  if (hasOwnUnitName(unitId)) return tr('printer.ams.refresh-unit-ht', { letter: amsUnitName(unitId) })
  return tr('printer.ams.refresh-unit', { letter: amsUnitLetter(unitId) })
}

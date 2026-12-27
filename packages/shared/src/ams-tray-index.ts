/**
 * AMS tray-index math: the single source of truth for converting between a
 * physical AMS slot (`unitId` + `slotId`) and the "global tray index" Bambu uses
 * in the `ams_mapping` print payload.
 *
 * This mirrors BambuStudio's `DevFilaSystem::GetTrayIndexMap`
 * (`src/slic3r/GUI/DeviceCore/DevFilaSystem.cpp`). Bambu numbers global trays
 * differently per AMS generation:
 *
 *   - AMS / AMS Lite / AMS 2 Pro (N3F): `trayIndex = unitId * 4 + slotId`
 *     (4 slots per unit; the classic 4-unit layout spans 0-15).
 *   - AMS HT (N3S, a single high-temp slot): `trayIndex = unitId`, where the
 *     unit id itself is in the 128-152 band. The slot id is always 0.
 *   - AMS Lite Mixed (N9 only): `trayIndex = 24 + slotId`.
 *   - AMS-3H (`28 + slotId`, 9 slots) and AMS-3P (`37 + slotId`, 7 slots): the units built into the
 *     H3C's and P3C's nozzle rack, one slot per hotend. Their unit ids are fixed at 32 and 33.
 *   - External-spool virtual trays: 254 (deputy/left) and 255 (main/right), or on a machine whose
 *     rack feeds each hotend directly, one per hotend counting down from 255 (H3C 247-255).
 *     Those are represented by `virtualTrayAmsIdSchema`, not by this module's
 *     physical-range helpers, but `trayIndexToAmsSlot` still round-trips them.
 *
 * Why this module exists: the classic `unitId * 4 + slotId` formula tops out at
 * 15 for a 4-unit layout, and an old `max(15)` wire cap silently rejected every
 * H2/H2D/H2S print that touched an AMS HT unit (indices 128+). Keeping the ranges
 * and the forward/reverse math in ONE place means the wire schema
 * (`printerTrayMappingSchema`), the MQTT status parser (`bambu-report-parser`),
 * and consumption tracking (`filament-manager`) can never drift apart again.
 *
 * These are pure functions with no Zod dependency so they can be reused from the
 * parser hot path, the web tray-group builders, and validators alike.
 */

/**
 * AMS generation, derived from the DevAmsType code in the MQTT `ams[].info`
 * field (bits 0-3). String values are self-documenting on the wire; keep them in
 * sync with {@link AMS_UNIT_TYPE_BY_CODE}.
 */
export type AmsUnitType =
  | 'ext-spool'
  | 'ams'
  | 'ams-lite'
  | 'ams-2-pro'
  | 'ams-ht'
  | 'ams-lite-mixed'
  | 'ams-3h'
  | 'ams-3p'
  | 'unknown'

/** All valid {@link AmsUnitType} values; used to build the Zod enum. */
export const AMS_UNIT_TYPES: readonly AmsUnitType[] = [
  'ext-spool',
  'ams',
  'ams-lite',
  'ams-2-pro',
  'ams-ht',
  'ams-lite-mixed',
  'ams-3h',
  'ams-3p',
  'unknown'
]

/**
 * Bambu's `DevAmsType` enum (see `DevDefs.h`), keyed by the numeric code read
 * from `ams[].info` bits 0-3.
 */
const AMS_UNIT_TYPE_BY_CODE: Record<number, AmsUnitType> = {
  0: 'ext-spool',
  1: 'ams',
  2: 'ams-lite',
  3: 'ams-2-pro', // N3F
  4: 'ams-ht', // N3S
  5: 'ams-lite-mixed',
  6: 'ams-3h', // ZMULTI_A
  7: 'ams-3p' // ZMULTI_B
}

/** Map a raw DevAmsType code (or `null`/unknown) to an {@link AmsUnitType}. */
export function amsUnitTypeFromCode(code: number | null | undefined): AmsUnitType {
  if (code == null) return 'unknown'
  return AMS_UNIT_TYPE_BY_CODE[code] ?? 'unknown'
}

/** Offset applied to AMS Lite Mixed (N9) slot ids to form the global tray index. */
export const AMS_LITE_MIXED_TRAY_INDEX_OFFSET = 24

/** The unit id of the AMS built into an H3C's rack (AMS-3H). */
export const AMS_3H_UNIT_ID = 32

/**
 * The AMS units built into a nozzle rack, by type. Slot `n` always feeds hotend `n`.
 *
 * Their tray indices sit inside the range the classic formula gives units 7 to 10. No Bambu machine
 * numbers a unit that way, so the reverse lookup reads those indices as the rack unit.
 */
const RACK_AMS_UNITS = {
  'ams-3h': { unitId: AMS_3H_UNIT_ID, trayIndexOffset: 28, slotCount: 9 },
  'ams-3p': { unitId: 33, trayIndexOffset: 37, slotCount: 7 }
} as const

/** Whether an AMS type is built into the nozzle rack, so each slot belongs to one hotend. */
export function isRackAmsType(unitType: AmsUnitType): unitType is keyof typeof RACK_AMS_UNITS {
  return unitType in RACK_AMS_UNITS
}

/** Whether an AMS unit id names a rack-built unit, for callers that hold no type. */
export function isRackAmsUnitId(unitId: number): boolean {
  return Object.values(RACK_AMS_UNITS).some((unit) => unit.unitId === unitId)
}

/** Inclusive band of global tray indices reserved for AMS HT (N3S) units. */
export const AMS_HT_TRAY_INDEX_MIN = 128
export const AMS_HT_TRAY_INDEX_MAX = 152

/**
 * Upper bound of the classic `unitId * 4 + slotId` band. The real hardware
 * ceiling is 15 (four 4-slot units), but we accept up to 127 so extended
 * multi-unit H2 layouts never false-reject, while staying disjoint from the AMS
 * HT band at 128+.
 */
export const AMS_REGULAR_TRAY_INDEX_MAX = 127

/** Bambu virtual external-spool tray ids: main (right) and deputy (left). */
export const VIRTUAL_TRAY_MAIN_ID = 255
export const VIRTUAL_TRAY_DEPUTY_ID = 254

/** Lowest external-spool id: the H3C's ninth hotend (`255 - 8`). */
export const VIRTUAL_TRAY_MIN_ID = 247

/**
 * Whether an id addresses an external spool rather than an AMS slot. Which of these ids a given
 * printer has is the printer's to report: 255 alone, 254 and 255, or one per racked hotend.
 */
export function isExternalTrayIndex(trayIndex: number): boolean {
  return Number.isInteger(trayIndex) && trayIndex >= VIRTUAL_TRAY_MIN_ID && trayIndex <= VIRTUAL_TRAY_MAIN_ID
}

/**
 * Whether a print routes more than one project filament through the same external spool.
 * BambuStudio enables its manual-change assistance only for that case: one filament on an
 * external spool needs no mid-print swap, and one filament on each spool needs no shared-spool
 * swap either.
 */
export function mappingNeedsExternalSpoolChangeAssist(
  mapping: readonly number[] | null | undefined
): boolean {
  const externalTrays = (mapping ?? []).filter(isExternalTrayIndex)
  return new Set(externalTrays).size < externalTrays.length
}

/**
 * `ams_mapping[i]` for a filament index with NO tray: not a tray id, the absence of one.
 *
 * `ams_mapping` is POSITIONAL over the whole project's filament list, so a plate that uses
 * a subset still has to say something at the indices it does not use, and this is what
 * BambuStudio says. Its send loop pre-seeds `int tray_id = -1` per project filament and
 * pushes it unchanged when the plate's mapping result has no entry for that index
 * (`SelectMachine.cpp`, `SelectMachineDialog::get_ams_mapping_result`); the same loop then
 * down-converts a mapped EXTERNAL spool (255/254) to -1 as well, so -1 is overloaded on the
 * wire and only `ams_mapping2` tells the two apart ({255,255} unmapped vs {255,0}/{254,0}
 * external). `amsMapping2Entry` in the dispatcher reproduces exactly that.
 *
 * Consequence for validation: -1 is a legitimate ENTRY of a mapping array but never a tray,
 * so `isPhysicalAmsTrayIndex` and `printerTrayMappingSchema` keep rejecting it while
 * `amsMappingEntrySchema` accepts it. Every guard that walks a mapping already skips
 * entries below zero for this reason.
 */
export const AMS_TRAY_UNMAPPED = -1

/**
 * Global tray index for a physical AMS slot, matching Bambu's
 * `GetTrayIndexMap`. Feed the result into `ams_mapping[filamentIndex]`.
 */
export function amsTrayIndex(unitType: AmsUnitType, unitId: number, slotId: number): number {
  switch (unitType) {
    case 'ams-ht':
      // Single high-temp slot: the unit id (128-152) *is* the global tray index.
      return unitId
    case 'ams-lite-mixed':
      return AMS_LITE_MIXED_TRAY_INDEX_OFFSET + slotId
    case 'ams-3h':
    case 'ams-3p':
      return RACK_AMS_UNITS[unitType].trayIndexOffset + slotId
    default:
      return unitId * 4 + slotId
  }
}

/** A physical AMS location. `slotId` is `null` for external virtual trays. */
export interface AmsSlotRef {
  amsId: number
  slotId: number | null
}

/**
 * Reverse of {@link amsTrayIndex}: resolve a global tray index (as stored in a
 * job's `amsMapping`) back to a physical `(amsId, slotId)` pair so consumption
 * tracking can find the loaded spool. Returns `null` for indices outside any
 * known band.
 *
 * Note: AMS Lite Mixed (N9) indices (24-27) are *not* disambiguated here, they
 * fall inside the regular band and reverse-map as regular slots. That printer
 * family is out of scope for consumption tracking; classic AMS and the H2 AMS HT
 * band are handled exactly.
 */
export function trayIndexToAmsSlot(trayIndex: number): AmsSlotRef | null {
  if (isExternalTrayIndex(trayIndex)) return { amsId: trayIndex, slotId: null }
  if (!Number.isInteger(trayIndex) || trayIndex < 0) return null
  if (trayIndex >= AMS_HT_TRAY_INDEX_MIN && trayIndex <= AMS_HT_TRAY_INDEX_MAX) {
    return { amsId: trayIndex, slotId: 0 }
  }
  for (const unit of Object.values(RACK_AMS_UNITS)) {
    const slotId = trayIndex - unit.trayIndexOffset
    if (slotId >= 0 && slotId < unit.slotCount) return { amsId: unit.unitId, slotId }
  }
  if (trayIndex <= AMS_REGULAR_TRAY_INDEX_MAX) {
    return { amsId: Math.floor(trayIndex / 4), slotId: trayIndex % 4 }
  }
  return null
}

/**
 * Whether a value is a valid *physical* AMS tray index (a real slot, not an
 * external virtual tray). Used by `printerTrayMappingSchema` to validate the
 * `ams_mapping` entries a client submits.
 */
export function isPhysicalAmsTrayIndex(trayIndex: number): boolean {
  if (!Number.isInteger(trayIndex) || trayIndex < 0) return false
  if (trayIndex <= AMS_REGULAR_TRAY_INDEX_MAX) return true
  return trayIndex >= AMS_HT_TRAY_INDEX_MIN && trayIndex <= AMS_HT_TRAY_INDEX_MAX
}

/**
 * Whether an AMS unit id is in the AMS HT (N3S) band, 128 and up. Such a unit has one slot and is
 * named "HT-A", "HT-B", ... rather than "AMS A" (BambuStudio `GUI_App::get_ams_id_label`).
 */
export function isAmsHtUnitId(unitId: number): boolean {
  return Number.isInteger(unitId) && unitId >= AMS_HT_TRAY_INDEX_MIN && unitId <= AMS_HT_TRAY_INDEX_MAX
}

/**
 * The short code a unit goes by: its letter ("A") for an AMS, "HT-A" for an AMS HT, and "3H" or
 * "3P" for the one built into a nozzle rack, of which a printer has only one. Use it where a
 * label template already supplies the "AMS" around the letter, so an HT unit still shows its own
 * name. A product code, never translated, like the letter itself.
 */
export function amsUnitCode(unitId: number): string {
  if (isRackAmsUnitId(unitId)) return unitId === RACK_AMS_UNITS['ams-3h'].unitId ? '3H' : '3P'
  const letter = amsUnitLetter(unitId)
  return isAmsHtUnitId(unitId) ? `HT-${letter}` : letter
}

/**
 * The badge naming one slot, as BambuStudio prints it on the tray: "A1" for slot 1 of AMS A, and
 * just "HT-A" for an AMS HT, which has a single slot. A rack-built AMS slot is the plain number of
 * the hotend it feeds. `slotIndex` is zero-based.
 */
export function amsSlotBadge(unitId: number, slotIndex: number): string {
  if (isRackAmsUnitId(unitId)) return String(slotIndex + 1)
  return isAmsHtUnitId(unitId) ? amsUnitCode(unitId) : `${amsUnitLetter(unitId)}${slotIndex + 1}`
}

/**
 * Spreadsheet-style unit letter for an AMS unit id: 0->A, 25->Z, 26->AA, ...
 * AMS HT (N3S) units are numbered from {@link AMS_HT_TRAY_INDEX_MIN} (128); Bambu
 * labels them A-Y by `unitId - 128`, so fold that band back down first.
 */
export function amsUnitLetter(unitId: number): string {
  if (!Number.isFinite(unitId) || unitId < 0) return String(unitId)
  let n = Math.floor(unitId)
  if (n >= AMS_HT_TRAY_INDEX_MIN) n -= AMS_HT_TRAY_INDEX_MIN
  let label = ''
  do {
    label = String.fromCharCode(65 + (n % 26)) + label
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return label
}

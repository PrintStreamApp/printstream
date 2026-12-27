/**
 * The hotends a nozzle-rack printer has installed, as a slice needs them: how many, and the size
 * and flow of each.
 *
 * The slicer engine otherwise assumes a full rack of standard hotends, and may send a material to a
 * hotend the printer does not have. The API reads this from the printer's live status when a slice
 * targets a real printer; `@printstream/shared/three-mf` (`installed-nozzles.ts`) lays it out the
 * way the project's machine counts its extruders.
 *
 * No rack report has been compared with a real printer yet, so anything unclear yields null and the
 * slice runs as it did before this existed. That includes an H2C whose report never says its rack
 * is idle, or never marks its hotends reliable and healthy: the feature then stays off there.
 */
import { isRackAmsUnitId } from './ams-tray-index.js'
import { isRackHotend } from './nozzle-rack.js'
import type { NozzleRackSlot, PrinterStatus } from './printer-contracts.js'
import type { SlicingNozzleInventory } from './slicing.js'

type RackStatus = Pick<PrinterStatus, 'nozzleRack' | 'ams' | 'online'>

/**
 * The installed hotends of a rack printer, or null when it has no rack or the report leaves a doubt.
 *
 * Only a printer that is online, with its rack at rest, describes what a slice will print with: an
 * offline printer keeps showing the hotends it last reported, and a rack in the middle of a swap or
 * a re-read holds a hotend that belongs nowhere yet. BambuStudio fills the same values from a
 * connected printer when the user syncs, so they are never older than the session.
 */
export function printerNozzleInventory(status: RackStatus | null | undefined): SlicingNozzleInventory | null {
  const rack = status?.nozzleRack
  if (!status?.online || !rack || rack.status !== 'idle' || (rack.readingCount ?? 0) > 0) return null
  // Without the printer's own list of which positions are filled, a listed hotend may not be there.
  if (!rack.nozzles.every((slot) => slot.presenceReported === true)) return null

  // A cutter, pen, laser or fan in the rack prints nothing, so the slicer is not told about it.
  const present = rack.nozzles.filter((slot) => slot.present && isRackHotend(slot))
  const nozzles = rack.layout === 'direct' ? directRackNozzles(present) : sharedPathRackNozzles(present)
  if (!nozzles) return null

  const amsNozzleIndex = rack.layout === 'direct' ? amsFedNozzleIndex(status, nozzles.map(({ slot }) => slot)) : null
  const amsNotDescribed = rack.layout === 'direct' && amsNozzleIndex === null && amsUnitsBesideRack(status).size > 0
  return {
    nozzles: nozzles.map(({ extruderId, slot }) => ({ extruderId, diameter: slot.diameter!, flow: slot.flow! })),
    amsNozzleIndex,
    ...(amsNotDescribed ? { amsNotDescribed: true as const } : {})
  }
}

/** The AMS units attached beside a rack rather than built into the printer. */
function amsUnitsBesideRack(status: RackStatus | null | undefined): Set<number> {
  return new Set((status?.ams ?? []).map((unit) => unit.unitId).filter((unitId) => !isRackAmsUnitId(unitId)))
}

interface PlacedHotend {
  extruderId: number
  slot: NozzleRackSlot
}

/**
 * Whether the printer vouches for a hotend's size and flow: it says the reading is reliable and the
 * hotend healthy. Silence on either is a doubt, not a yes.
 */
function isDescribed(slot: NozzleRackSlot): boolean {
  return Boolean(slot.diameter) && slot.flow != null && slot.infoReliable === true && slot.health === 'normal'
}

/** H3C and P3C: one extruder, every hotend at its own rack position. */
function directRackNozzles(present: NozzleRackSlot[]): PlacedHotend[] | null {
  const addresses = new Set(present.map((slot) => slot.address))
  if (present.length === 0 || addresses.has(null) || addresses.size !== present.length) return null
  if (!present.every(isDescribed)) return null

  return [...present]
    .sort((left, right) => left.address! - right.address!)
    .map((slot) => ({ extruderId: 0, slot }))
}

/**
 * H2C: the left nozzle is fixed, and the right extruder prints with the hotend it holds or any
 * parked in the rack. A mounted hotend reports the extruder it is on as its id.
 */
function sharedPathRackNozzles(present: NozzleRackSlot[]): PlacedHotend[] | null {
  const mounted = present.filter((slot) => !slot.onRack)
  const left = mounted.filter((slot) => slot.nozzleId === 1)
  const right = mounted.filter((slot) => slot.nozzleId === 0)
  // Both toolheads hold a hotend. An empty right toolhead is a swap under way, whatever the rack says.
  if (left.length !== 1 || right.length !== 1 || mounted.length !== 2) return null
  if (!present.every(isDescribed)) return null

  const parked = present.filter((slot) => slot.onRack)
  return [
    ...[...right, ...parked].map((slot) => ({ extruderId: 0, slot })),
    { extruderId: 1, slot: left[0]! }
  ]
}

/**
 * The one hotend an AMS beside the rack feeds. The engine can describe a single such hotend, so two
 * of them count as none, which makes it give every material a hotend of its own. Without the
 * printer's own list, BambuStudio's rule applies: the first rack position.
 */
function amsFedNozzleIndex(status: RackStatus | null | undefined, slots: NozzleRackSlot[]): number | null {
  const besideRack = amsUnitsBesideRack(status)
  if (besideRack.size === 0) return null

  const fed = slots.flatMap((slot, index) => (slot.boundAmsIds?.some((unitId) => besideRack.has(unitId)) ? [index] : []))
  if (fed.length > 1) return null
  if (fed.length === 1) return fed[0]!

  const first = slots.findIndex((slot) => slot.address === 0)
  return first >= 0 ? first : null
}

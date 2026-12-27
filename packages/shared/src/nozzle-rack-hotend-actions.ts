/**
 * Whether a hotend may be picked up from, or put back on, a direct-feed nozzle rack (H3C, P3C).
 *
 * Both move the toolhead and the rack, and neither has been tried on a real printer. So this is
 * stricter than BambuStudio's own gate (`build_hotend_menu_actions`, `HotendCard`): every state
 * Studio looks at must have been REPORTED and be good. A field the printer left out refuses, where
 * Studio's defaults would let it through. The API enforces the same rule before sending.
 */
import { text, type LocalizedText } from './messages/catalogs.js'
import { isRackHotend, rackSlotAtAddress } from './nozzle-rack.js'
import { directRackMotionRefusal } from './nozzle-rack-readiness.js'
import { getNozzleRackControlAvailability, type PrinterActionAvailability } from './printer-actions.js'
import type { NozzleRackSlot, PrinterStatus } from './printer-contracts.js'

export type NozzleRackHotendMove = 'pick' | 'place'

type HotendMoveStatus =
  Pick<PrinterStatus, 'online' | 'stage' | 'filamentChange' | 'nozzleRack'>

/** BambuStudio numbers rack positions from 0x10; 0 is the toolhead (`DevNozzle::GetNozzlePosId`). */
export const NOZZLE_RACK_POSITION_ID_BASE = 0x10

function block(reason: LocalizedText): PrinterActionAvailability {
  return { allowed: false, reason }
}

/** The hotend now on the toolhead, when the rack says which position it belongs to. */
export function mountedRackHotend(status: Pick<PrinterStatus, 'nozzleRack'> | null | undefined): NozzleRackSlot | null {
  return status?.nozzleRack?.nozzles.find((slot) => !slot.onRack && slot.present && slot.address !== null) ?? null
}

/**
 * Why this hotend must not be moved, or null when the printer vouches for it.
 *
 * The holder's connection bit is asked of a parked hotend only: it clears once a hotend is on the
 * toolhead (BambuStudio's `PageHotend.cpp` says so), so a mounted one is judged on presence and
 * health alone.
 */
function hotendRefusal(hotend: NozzleRackSlot | null, move: NozzleRackHotendMove): LocalizedText | null {
  if (!hotend || hotend.presenceReported !== true || !hotend.present) return text('printer.action-blocked.hotend-not-there')
  const connectionConfirmed = move === 'place' || hotend.toolConnected === true
  if (!connectionConfirmed || hotend.health !== 'normal') return text('printer.action-blocked.hotend-not-confirmed-healthy')
  return null
}

/**
 * Whether the printer may be asked to pick up the hotend at `address`, or to put the mounted one
 * back there. A print, a filament change, a rack that is not known to be idle, or hotends still
 * being re-read all refuse. Any tool may be moved, not only a hotend, as in BambuStudio.
 */
export function getNozzleRackHotendMoveAvailability(
  status: HotendMoveStatus | null | undefined,
  move: NozzleRackHotendMove,
  address: number
): PrinterActionAvailability {
  if (status?.online !== true) return block(text('printer.action-blocked.nozzle-rack-control-available-printer-connected'))
  if (status.nozzleRack?.layout !== 'direct') return block(text('printer.action-blocked.no-controllable-nozzle-rack'))
  const busy = directRackMotionRefusal(status)
  if (busy) return block(busy)

  const hotend = rackSlotAtAddress(status, address)
  const refusal = hotendRefusal(hotend, move)
  if (refusal) return block(refusal)

  const mounted = mountedRackHotend(status)
  if (move === 'pick' && hotend?.onRack !== true) return block(text('printer.action-blocked.hotend-already-on-toolhead'))
  // Only the mounted hotend's own position is a valid place to put it.
  if (move === 'place' && (hotend?.onRack !== false || mounted?.address !== address)) {
    return block(text('printer.action-blocked.hotend-not-on-toolhead'))
  }
  return { allowed: true, reason: null }
}

/**
 * Whether the printer may be asked to read one hotend's details again, on either rack layout. Held to
 * the same terms as re-reading them all. A hotend that does not answer is refused, as in BambuStudio,
 * and so is a tool that is not a hotend, which `CrtlRackReadNozzle` drops without a word.
 *
 * @param address Zero-based rack position. An H2C reports none, so there it is the parked hotend's id.
 */
export function getNozzleRackHotendReadAvailability(
  status: HotendMoveStatus | null | undefined,
  address: number
): PrinterActionAvailability {
  const control = getNozzleRackControlAvailability(status)
  if (!control.allowed) return control

  const hotend = rackSlotAtAddress(status, address)
  if (!hotend?.present || !isRackHotend(hotend)) return block(text('printer.action-blocked.hotend-not-there'))
  if (hotend.health === 'abnormal') return block(text('printer.action-blocked.hotend-not-confirmed-healthy'))
  return { allowed: true, reason: null }
}

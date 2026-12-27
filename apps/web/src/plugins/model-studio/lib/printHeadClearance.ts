/**
 * How far apart models must stand when a plate prints one at a time, so the print head passes the
 * finished ones. `extruder_clearance_max_radius` and `nozzle_height` in Bambu's printer profiles,
 * applied as BambuStudio's `update_arrange_params` does.
 */
import { canonicalBambuModelKey } from '@printstream/shared'

interface HeadClearance {
  /** The head's reach around the nozzle, in mm. */
  radius: number
  /** How far the nozzle sticks out below the head. Models lower than this pass under it. */
  nozzleHeight: number
}

const CLEARANCE_BY_MODEL: Readonly<Record<string, HeadClearance>> = {
  A1: { radius: 73, nozzleHeight: 4.76 },
  A1mini: { radius: 73, nozzleHeight: 4.76 },
  A2L: { radius: 73, nozzleHeight: 4.76 },
  H2C: { radius: 96, nozzleHeight: 4 },
  H2D: { radius: 96, nozzleHeight: 4 },
  H2DPRO: { radius: 96, nozzleHeight: 4 },
  H2S: { radius: 81, nozzleHeight: 4 },
  H3C: { radius: 95, nozzleHeight: 4 },
  P1P: { radius: 68, nozzleHeight: 4.2 },
  P1S: { radius: 68, nozzleHeight: 4.2 },
  P2S: { radius: 72, nozzleHeight: 4.2 },
  P3C: { radius: 92, nozzleHeight: 4 },
  X1: { radius: 68, nozzleHeight: 4.2 },
  X1C: { radius: 68, nozzleHeight: 4.2 },
  X1E: { radius: 68, nozzleHeight: 4.2 },
  X2D: { radius: 60, nozzleHeight: 4 }
}

/** The widest head, for a printer we have no figures for: too much room never causes a collision. */
const WIDEST: HeadClearance = { radius: 96, nozzleHeight: 4 }

/** Room for the nozzle tip itself between models the head passes over (`MAX_OUTER_NOZZLE_RADIUS`). */
const NOZZLE_TIP_RADIUS = 4

/** @param tallest the height of the tallest model on the plate, in mm */
export function byObjectGap(printerModel: string | null, tallest: number): number {
  const { radius, nozzleHeight } = CLEARANCE_BY_MODEL[canonicalBambuModelKey(printerModel) ?? ''] ?? WIDEST
  return tallest < nozzleHeight ? NOZZLE_TIP_RADIUS : radius
}

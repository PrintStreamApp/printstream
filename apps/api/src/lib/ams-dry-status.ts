/**
 * What the drying status code of an AMS, one of its zones or a drying module means, in one place for
 * `bambu-report-parser.ts`. The codes are BambuStudio's `DevAms::DryStatus` (`DevFilaSystem.h`), and
 * which of them count as drying is its `is_active_dry_status` (`DevFilaSystem.cpp`).
 */
import type { PrinterAmsDryingFault, PrinterAmsDryingPhase } from '@printstream/shared'

/** The state of a drying cycle, as far as its status code says. */
export interface DryStatusMeaning {
  /** Whether a cycle runs: there is something to stop, and no new one can start. */
  active: boolean
  phase: PrinterAmsDryingPhase
  /** What is wrong with the cycle, or null. */
  fault: PrinterAmsDryingFault | null
}

const IDLE: DryStatusMeaning = { active: false, phase: 'idle', fault: null }

/**
 * A fault keeps the phase `unknown`, which every released client shows as "Drying active": a phase of
 * its own would make a browser tab older than the server reject the printer's whole status.
 */
const MEANING_BY_CODE: Readonly<Record<number, DryStatusMeaning>> = {
  0: IDLE,
  1: { active: true, phase: 'starting', fault: null },
  2: { active: true, phase: 'drying', fault: null },
  // Cooling and stopping are no longer drying to BambuStudio. A new cycle may start while it cools.
  3: { active: false, phase: 'cooling', fault: null },
  4: { active: false, phase: 'finishing', fault: null },
  5: { active: true, phase: 'unknown', fault: 'error' },
  6: { active: true, phase: 'unknown', fault: 'heatOutOfControl' }
}

/** Reads a status code. One we do not know, the factory's self test (7) included, is not drying. */
export function dryStatusMeaning(code: number): DryStatusMeaning {
  return MEANING_BY_CODE[code] ?? IDLE
}

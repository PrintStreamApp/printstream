/**
 * Keeps commands that move or feed a nozzle rack from overlapping each other or a print start.
 *
 * The availability rules judge the last report, so two things can slip between reports: a double click
 * or a second user, whose command is judged on the same idle snapshot, and a print that is uploading
 * while the printer still looks idle. This module closes both. It never sees Stop: stopping a change
 * or a print is not a rack command, so nothing here can hold one back.
 *
 * Process-local, like the print dispatcher's queue: one API process owns a printer's connection.
 */
import { feedsHotendsDirectly, text, type LocalizedText, type PrinterCommand, type PrinterStatus } from '@printstream/shared'

/** Longest a sent rack command holds back the next, for a printer that never reports its rack again. */
export const RACK_COMMAND_HOLD_MS = 10_000

/**
 * A rack report this soon after a command may have left the printer before the command reached it, so
 * one that still says "idle" does not end the hold yet. One that shows the rack at work always does:
 * from there the ordinary rules refuse.
 */
export const RACK_COMMAND_SETTLE_MS = 1_500

const RACK_MOVES: ReadonlySet<PrinterCommand['type']> = new Set(['controlNozzleRack', 'moveNozzleRackHotend', 'rereadNozzleRackHotend'])
const SPOOL_CHANGES: ReadonlySet<PrinterCommand['type']> = new Set([
  'loadAmsFilament', 'unloadAmsFilament', 'changeAmsSpools', 'loadExternalSpool', 'unloadExternalSpool'
])

/**
 * Whether a command moves the rack or feeds a hotend in it. A load or unload counts only on a printer
 * with a hotend per slot; on any other it goes out as it always did.
 */
export function isRackCommand(command: PrinterCommand, status: PrinterStatus | undefined): boolean {
  if (RACK_MOVES.has(command.type)) return true
  return SPOOL_CHANGES.has(command.type) && status !== undefined && feedsHotendsDirectly(status)
}

/** Whether a raw report says anything about the rack, and whether it shows the rack at work. */
function readRackActivity(report: unknown): { reported: boolean; busy: boolean } {
  const holder = nestedObject(nestedObject(nestedObject(report, 'print'), 'device'), 'holder')
  if (!holder) return { reported: false, busy: false }
  return { reported: true, busy: Number(holder.stat ?? 0) !== 0 || Number(holder.job ?? 0) !== 0 }
}

function nestedObject(value: unknown, key: string): Record<string, unknown> | null {
  const child = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : null
  return typeof child === 'object' && child !== null ? child as Record<string, unknown> : null
}

/** One printer's hold after a rack command: who it is for is the printer id, and it always ends by itself. */
class RackCommandLatch {
  private readonly heldSince = new Map<string, number>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Hold back further rack commands for this printer. Call right before publishing one. */
  hold(printerId: string): void {
    this.heldSince.set(printerId, this.now())
  }

  /** Drop the hold, for a command that never left the server. */
  release(printerId: string): void {
    this.heldSince.delete(printerId)
  }

  /** Take in a raw printer report, which ends the hold once the printer has answered for its rack. */
  observeReport(printerId: string, report: unknown): void {
    const since = this.heldSince.get(printerId)
    if (since === undefined) return
    const { reported, busy } = readRackActivity(report)
    if (busy || (reported && this.now() - since >= RACK_COMMAND_SETTLE_MS)) this.release(printerId)
  }

  /** Whether a rack command is still waiting for the printer to answer. */
  isHeld(printerId: string): boolean {
    const since = this.heldSince.get(printerId)
    if (since === undefined) return false
    if (this.now() - since < RACK_COMMAND_HOLD_MS) return true
    this.release(printerId)
    return false
  }
}

/** A latch with its own clock, for tests. */
export function createRackCommandLatch(now: () => number): RackCommandLatch {
  return new RackCommandLatch(now)
}

export const rackCommandLatch = new RackCommandLatch()

/** The refusal while an earlier rack command is unanswered, or null. Also asked before a print starts. */
export function pendingRackCommandRefusal(printerId: string): LocalizedText | null {
  return rackCommandLatch.isHeld(printerId) ? text('printer.action-blocked.rack-command-pending') : null
}

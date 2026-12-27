/**
 * One pass of "start all": hands queued items to idle printers, at most one to each.
 *
 * Free of the database and the dispatcher, which the route passes in, so the rules of the pass can be
 * tested by themselves. The route keeps the claim atomic against a second pass at the same time.
 */

/** What the pass needs from its caller. */
export interface QueueSweepHost<Item extends { id: string }, Printer> {
  /** The tray mapping to print with, or null when the printer cannot take the item now. */
  match: (item: Item, printer: Printer) => { amsMapping: number[] | null } | null
  /** Take the item for this pass; false when someone else has it. */
  claim: (item: Item) => Promise<boolean>
  /** Give back a claimed item that did not start. */
  release: (item: Item, printer: Printer) => Promise<void>
  /** Start the print. Call `onAccepted` once it can no longer be taken back. */
  start: (item: Item, printer: Printer, amsMapping: number[] | null, onAccepted: () => void) => Promise<string>
  /** Whether a failed start was this printer refusing this item, so that another may take it. */
  isRefusal: (error: unknown) => boolean
  onFailure: (item: Item, printer: Printer, error: unknown) => void
}

/** One started item. */
export interface QueueSweepStart<Item, Printer> {
  item: Item
  printer: Printer
  jobId: string
}

type Attempt = { outcome: 'started'; jobId: string } | { outcome: 'taken' | 'refused' | 'failed' }

/** Claim one item and try to start it on one printer. */
async function attemptStart<Item extends { id: string }, Printer>(
  host: QueueSweepHost<Item, Printer>,
  item: Item,
  printer: Printer,
  amsMapping: number[] | null
): Promise<Attempt> {
  if (!await host.claim(item)) return { outcome: 'taken' }
  let accepted = false
  try {
    return { outcome: 'started', jobId: await host.start(item, printer, amsMapping, () => { accepted = true }) }
  } catch (error) {
    host.onFailure(item, printer, error)
    if (accepted) return { outcome: 'failed' }
    await host.release(item, printer)
    return { outcome: host.isRefusal(error) ? 'refused' : 'failed' }
  }
}

/**
 * Go through the printers in order and give each the first item it can print.
 *
 * An item a printer refuses stays on offer to the printers after it, and the refusing printer, still
 * idle, goes on to the next item. Any other failure (a file that cannot be read, a bridge that does
 * not answer) would meet every printer alike, so it ends both the item's and the printer's turn.
 */
export async function sweepQueue<Item extends { id: string }, Printer>(
  printers: readonly Printer[],
  items: readonly Item[],
  host: QueueSweepHost<Item, Printer>
): Promise<Array<QueueSweepStart<Item, Printer>>> {
  const done = new Set<string>()
  const started: Array<QueueSweepStart<Item, Printer>> = []

  for (const printer of printers) {
    for (const item of items) {
      const match = done.has(item.id) ? null : host.match(item, printer)
      if (!match) continue

      const attempt = await attemptStart(host, item, printer, match.amsMapping)
      if (attempt.outcome === 'refused') continue
      done.add(item.id)
      if (attempt.outcome === 'started') started.push({ item, printer, jobId: attempt.jobId })
      break
    }
  }
  return started
}

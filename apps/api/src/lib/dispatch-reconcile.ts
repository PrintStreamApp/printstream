/**
 * Startup reconcile + reconnect cleanup for interrupted dispatches.
 *
 * On boot, any dispatch the previous process life left in a pre-publish state is marked
 * `interrupted` in the journal (it provably never started a print). Then, as each printer
 * comes back online, we best-effort delete any orphaned bytes those interrupted uploads
 * left on the printer's SD card and drop the handled journal rows. This is the connectivity-
 * gated half of durable dispatch: the SD delete needs a live bridge/printer link, which
 * isn't available at boot.
 *
 * Safety: only `interrupted` rows are cleaned, and a row only becomes `interrupted` if it
 * never crossed the rob-1 start boundary. That says OUR dispatch never started a print, not
 * that nobody did: the file is deleted by name, and the same file may since have been sent
 * and started from another server, from Bambu Studio or at the printer. So nothing is deleted
 * unless the printer itself has reported that it is idle (`maySweepUploads`); a printer that
 * prints, or has not said, keeps its files and is asked again with its next status. We also
 * skip a printer that has an active dispatch to avoid racing a fresh upload of the same name.
 */
import { isKnownIdleStage, type PrinterStatus } from '@printstream/shared'
import { printerEvents } from './printer-events.js'
import { printerManager } from './printer-manager.js'
import { deletePrinterFile } from './printer-ftp.js'
import { printDispatcher } from './print-dispatcher.js'
import { deleteDispatchJournalRows, listInterruptedDispatchUploads, reconcileInterruptedDispatches } from './dispatch-journal.js'

/** Printers whose orphaned uploads we've already swept this process life. */
const sweptPrinters = new Set<string>()
let started = false

export async function startDispatchReconcile(): Promise<void> {
  if (started) return
  started = true
  sweptPrinters.clear()
  const interrupted = await reconcileInterruptedDispatches().catch((error) => {
    console.error('[dispatch-reconcile] boot reconcile failed', (error as Error).message)
    return 0
  })
  if (interrupted > 0) {
    console.log(`[dispatch-reconcile] marked ${interrupted} interrupted dispatch(es) from a prior server life`)
  }
  printerEvents.on('status', onStatus)
}

export function stopDispatchReconcile(): void {
  if (!started) return
  started = false
  printerEvents.off('status', onStatus)
  sweptPrinters.clear()
}

/**
 * Whether files may be deleted from this printer by name. Only a stage the printer reported as idle
 * allows it: `unknown` may hide a job, and a running job may name its plate rather than its file, so
 * comparing file names could not clear one.
 */
export function maySweepUploads(status: Pick<PrinterStatus, 'online' | 'stage'> | undefined): boolean {
  return status?.online === true && isKnownIdleStage(status.stage)
}

/**
 * Delete the uploads an interrupted dispatch left behind, one at a time.
 *
 * @param mayDelete Asked again before every file, because a print can begin in between. The first
 *   "no" ends the sweep.
 * @returns The ids of the rows that were dealt with. The others keep their row, so a later server
 *   start tries them again.
 */
export async function removeInterruptedUploads(
  orphans: ReadonlyArray<{ id: string; remoteName: string }>,
  mayDelete: () => boolean,
  deleteFile: (path: string) => Promise<void>
): Promise<string[]> {
  const handled: string[] = []
  for (const orphan of orphans) {
    if (!mayDelete()) break
    try {
      await deleteFile(`/${orphan.remoteName}`)
    } catch {
      // Best-effort: the file may never have landed (a queued-origin row) or already be gone.
    }
    handled.push(orphan.id)
  }
  return handled
}

const onStatus = (status: PrinterStatus): void => {
  if (sweptPrinters.has(status.printerId)) return
  if (!status.online) {
    // A printer that drops off keeps the stage it last sent, and comes back with that old stage
    // before it reports its own. Its uploads are left for the next server start.
    if (status.stage !== 'unknown') sweptPrinters.add(status.printerId)
    return
  }
  if (!maySweepUploads(status)) return
  void sweepInterruptedUploads(status.printerId)
}

async function sweepInterruptedUploads(printerId: string): Promise<void> {
  // Don't race a fresh dispatch that may be re-uploading the same remote file name;
  // leave this printer unswept so a later (idle) status retries it.
  if (printDispatcher.hasActiveDispatchForPrinter(printerId)) return
  const printer = printerManager.getPrinter(printerId)
  if (!printer) return
  // Mark before the awaits so a burst of status frames doesn't launch redundant sweeps.
  sweptPrinters.add(printerId)

  const orphans = await listInterruptedDispatchUploads(printerId).catch(() => [])
  if (orphans.length === 0) return
  const handled = await removeInterruptedUploads(
    orphans,
    () => maySweepUploads(printerManager.getStatus(printerId)) && !printDispatcher.hasActiveDispatchForPrinter(printerId),
    (path) => deletePrinterFile(printer, path)
  )
  await deleteDispatchJournalRows(handled)
}

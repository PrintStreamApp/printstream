/**
 * The one way to open a printer slot's editor: the full AMS slot editor or the external-spool
 * editor, fed the slot's live state. The printer card and the print dialog's tray mapping both
 * render it, so setting up a spool (preset, colour, picking or saving a library spool through the
 * filament-manager plugin, load and unload) works the same from either place.
 *
 * Callers gate it on `printers.manage`, the permission the API enforces for every command the
 * editors send.
 */
import type { Printer, PrinterStatus } from '@printstream/shared'
import { AmsSlotEditModal } from './AmsSlotEditModal'
import { ExternalSpoolEditModal } from './ExternalSpoolEditModal'
import { resolveFilamentChangeTargetTemp } from '../../lib/printersViewHelpers'
import { resolveLiveSlotEditTarget, type SlotEditTarget } from '../../lib/slotEditTarget'
import { FALLBACK_FILAMENT_CHANGE_TEMP } from '../../lib/amsSlotCommands'

export function PrinterSlotEditDialog({
  printer,
  status,
  target,
  onClose
}: {
  printer: Pick<Printer, 'id' | 'model'>
  status: PrinterStatus | undefined
  /** The slot as it was when the editor opened; live status replaces it while reported. */
  target: SlotEditTarget
  onClose: () => void
}) {
  const live = resolveLiveSlotEditTarget(status, target)

  if (live.kind === 'external') {
    return (
      <ExternalSpoolEditModal
        printerId={printer.id}
        printerModel={printer.model}
        status={status}
        spool={live.spool}
        spoolCount={status?.externalSpools.length ?? 0}
        defaultNozzleTemp={resolveFilamentChangeTargetTemp(live.spool) ?? FALLBACK_FILAMENT_CHANGE_TEMP}
        onClose={onClose}
      />
    )
  }

  return (
    <AmsSlotEditModal
      printerId={printer.id}
      printerModel={printer.model}
      status={status}
      unit={live.unit}
      slot={live.slot}
      defaultNozzleTemp={resolveFilamentChangeTargetTemp(live.slot) ?? FALLBACK_FILAMENT_CHANGE_TEMP}
      rescanActive={live.slot.isReading ?? false}
      onClose={onClose}
    />
  )
}

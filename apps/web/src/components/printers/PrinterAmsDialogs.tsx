/**
 * The AMS/spool configuration dialogs reachable from a printer card: global AMS settings, the
 * per-unit drying controls, and the slot editor (`PrinterSlotEditDialog`) for an AMS slot or an
 * external spool. All are management-gated; the settings and drying dialogs fire
 * {@link PrinterCommand}s through a single `onCommand`. Grouped out of PrinterCard so its render
 * tree isn't interleaved with the AMS modal configs.
 */
import {
  isPrinterActiveJobStage,
  printerModelSchema,
  supportsAmsSettingsReorder,
  type AmsUnit,
  type Printer,
  type PrinterCommand,
  type PrinterModel,
  type PrinterStatus
} from '@printstream/shared'
import { AmsDryingModal, AmsSettingsModal } from './AmsModals'
import { PrinterSlotEditDialog } from './PrinterSlotEditDialog'
import { usePromptDialog } from '../PromptDialogProvider'
import type { SlotEditTarget } from '../../lib/slotEditTarget'
import { tr } from '../../localization/i18n'

/** A stored model string as a `PrinterModel`; anything unrecognised is `unknown`, never a guess. */
function printerModelOrUnknown(model: string): PrinterModel {
  const parsed = printerModelSchema.safeParse(model)
  return parsed.success ? parsed.data : 'unknown'
}

export interface PrinterAmsDialogsProps {
  printer: Printer
  status: PrinterStatus | undefined
  canManagePrinter: boolean
  submitting: boolean
  onCommand: (command: PrinterCommand) => void
  amsSettingsOpen: boolean
  onCloseAmsSettings: () => void
  dryingUnit: AmsUnit | null
  onCloseDrying: () => void
  /** The AMS slot or external spool whose editor is open, if any. */
  slotEditTarget: SlotEditTarget | null
  onCloseSlotEditor: () => void
}

export function PrinterAmsDialogs({
  printer,
  status,
  canManagePrinter,
  submitting,
  onCommand,
  amsSettingsOpen,
  onCloseAmsSettings,
  dryingUnit,
  onCloseDrying,
  slotEditTarget,
  onCloseSlotEditor
}: PrinterAmsDialogsProps) {
  const { confirm } = usePromptDialog()
  if (!canManagePrinter) return null

  return (
    <>
      {amsSettingsOpen && status && (
        <AmsSettingsModal
          printerName={printer.name}
          settings={status.amsSettings}
          canReorderAmsUnits={supportsAmsSettingsReorder(printerModelOrUnknown(printer.model))}
          submitting={submitting}
          onClose={onCloseAmsSettings}
          onUpdateUserSettings={(settingsCommand) => onCommand(settingsCommand)}
          onUpdateFilamentBackup={(enabled) => onCommand({ type: 'setAmsFilamentBackup', enabled })}
          onResetAmsOrder={async () => {
            const confirmed = await confirm({
              title: tr('printer.ams.reset-order-title'),
              description: tr('printer.ams.reset-order-description'),
              confirmLabel: tr('common.reset'),
              color: 'warning'
            })
            if (confirmed) onCommand({ type: 'resetAmsOrder' })
          }}
        />
      )}
      {dryingUnit && (
        <AmsDryingModal
          printerName={printer.name}
          printing={isPrinterActiveJobStage(status?.stage)}
          unit={dryingUnit}
          submitting={submitting}
          onClose={onCloseDrying}
          onStart={(command) => onCommand(command)}
          onStop={(amsId) => onCommand({ type: 'stopAmsDrying', amsId })}
        />
      )}
      {slotEditTarget && (
        <PrinterSlotEditDialog printer={printer} status={status} target={slotEditTarget} onClose={onCloseSlotEditor} />
      )}
    </>
  )
}

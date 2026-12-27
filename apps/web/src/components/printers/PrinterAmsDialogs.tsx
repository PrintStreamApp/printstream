/**
 * The AMS/spool configuration dialogs reachable from a printer card: global AMS settings, the
 * per-unit drying controls, and the slot editor (`PrinterSlotEditDialog`) for an AMS slot or an
 * external spool. All are management-gated; the settings and drying dialogs fire
 * {@link PrinterCommand}s through a single `onCommand`. Grouped out of PrinterCard so its render
 * tree isn't interleaved with the AMS modal configs.
 */
import { AmsBackupSpoolsDialog } from './AmsBackupSpoolsDialog'
import { useState } from 'react'
import {
  getAmsUnloadFilamentAvailability,
  isPrinterActiveJobStage,
  printerModelSchema,
  supportsAmsSettingsReorder,
  type AmsUnit,
  type Printer,
  type PrinterCommand,
  type PrinterModel,
  type PrinterStatus
} from '@printstream/shared'
import { AmsDryingModal } from './AmsDryingModal'
import { AmsSettingsModal } from './AmsSettingsModal'
import { PrinterSlotEditDialog } from './PrinterSlotEditDialog'
import { amsSlotQuickActionCommand } from '../../lib/amsSlotCommands'
import { usePromptDialog } from '../PromptDialogProvider'
import type { SlotEditTarget } from '../../lib/slotEditTarget'
import { tr } from '../../localization/i18n'

/** A stored model string as a `PrinterModel`; anything unrecognised is `unknown`, never a guess. */
function printerModelOrUnknown(model: string): PrinterModel {
  const parsed = printerModelSchema.safeParse(model)
  return parsed.success ? parsed.data : 'unknown'
}

/**
 * What unloads the filament sitting in a unit's outlet, or null when the printer would not take it.
 * Never for the drying module, whose slots are pulled out by hand, as in BambuStudio.
 */
function outletUnloadCommand(status: PrinterStatus | undefined, unit: AmsUnit): PrinterCommand | null {
  if (unit.dryingModule) return null
  const loaded = unit.slots.find((slot) => getAmsUnloadFilamentAvailability(status, unit.unitId, slot.slot).allowed)
  return loaded ? amsSlotQuickActionCommand('unload', unit, loaded, status) : null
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
  const [choosingBackups, setChoosingBackups] = useState(false)
  if (!canManagePrinter) return null
  const outletUnload = dryingUnit && outletUnloadCommand(status, dryingUnit)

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
          onChooseBackups={() => setChoosingBackups(true)}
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
      {choosingBackups && status && (
        <AmsBackupSpoolsDialog status={status} submitting={submitting} onClose={() => setChoosingBackups(false)} onCommand={onCommand} />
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
          onUnload={outletUnload ? () => onCommand(outletUnload) : undefined}
        />
      )}
      {slotEditTarget && (
        <PrinterSlotEditDialog printer={printer} status={status} target={slotEditTarget} onClose={onCloseSlotEditor} />
      )}
    </>
  )
}

/**
 * The AMS settings dialog of a printer card: a controlled modal that emits printer commands to its
 * caller. Its rows live in `AmsSettingsRows.tsx`, moved there once the sheet held three
 * different row shapes (a toggle, a choice, and a one-shot action) that must still line up as one
 * list.
 */
import { Button, ListDivider, ModalClose, Sheet, Stack, Typography } from '@mui/joy'
import type { PrinterCommand, PrinterStatus } from '@printstream/shared'
import { AmsBackupSpoolsRow, AmsOrderResetRow, AmsSettingsRow } from './AmsSettingsRows'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { useTr } from '../../localization/i18n'

export function AmsSettingsModal({
  printerName,
  settings,
  canReorderAmsUnits,
  submitting,
  onClose,
  onUpdateUserSettings,
  onUpdateFilamentBackup,
  onChooseBackups,
  onResetAmsOrder
}: {
  printerName: string
  settings: PrinterStatus['amsSettings']
  /** From `supportsAmsSettingsReorder`: A2L only, so the row is absent everywhere else. */
  canReorderAmsUnits: boolean
  submitting: boolean
  onClose: () => void
  onUpdateUserSettings: (command: Extract<PrinterCommand, { type: 'setAmsUserSettings' }>) => void
  onUpdateFilamentBackup: (enabled: boolean) => void
  /** Opens the backup spool choices. The row is absent on printers that choose for themselves. */
  onChooseBackups: () => void
  onResetAmsOrder: () => void
}) {
  const { tr } = useTr()
  const userSettingsReady =
    settings.detectOnInsert != null &&
    settings.detectOnPowerup != null &&
    settings.remainEnabled != null

  return (
    <Modal open onClose={() => { if (!submitting) onClose() }}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 640 } }}>
        <ModalClose disabled={submitting} />
        <Typography level="h4">{tr('ams.settings.title')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">
          {printerName}
        </Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={1.5}>
            <Sheet variant="outlined" sx={{ borderRadius: 'md', overflow: 'hidden' }}>
              <Stack divider={<ListDivider inset="gutter" />}>
                {/* Hardware actions go first, where BambuStudio puts them: they describe the
                    hardware that everything below is a setting for. AMS type switching remains
                    hidden until status exposes the filament-in-extruder safety prerequisite. */}
                {canReorderAmsUnits && (
                  <AmsOrderResetRow disabled={submitting} onReset={onResetAmsOrder} />
                )}
                <AmsSettingsRow
                  title={tr('ams.settings.read-on-insert')}
                  description={tr('ams.settings.read-on-insert-description')}
                  value={settings.detectOnInsert}
                  disabled={!userSettingsReady || submitting}
                  onToggle={(nextValue) => {
                    if (!userSettingsReady) return
                    onUpdateUserSettings({
                      type: 'setAmsUserSettings',
                      trayReadOption: nextValue,
                      startupReadOption: settings.detectOnPowerup ?? false,
                      calibrateRemainFlag: settings.remainEnabled ?? false
                    })
                  }}
                />
                <AmsSettingsRow
                  title={tr('ams.settings.read-on-startup')}
                  description={tr('ams.settings.read-on-startup-description')}
                  value={settings.detectOnPowerup}
                  disabled={!userSettingsReady || submitting}
                  onToggle={(nextValue) => {
                    if (!userSettingsReady) return
                    onUpdateUserSettings({
                      type: 'setAmsUserSettings',
                      trayReadOption: settings.detectOnInsert ?? false,
                      startupReadOption: nextValue,
                      calibrateRemainFlag: settings.remainEnabled ?? false
                    })
                  }}
                />
                <AmsSettingsRow
                  title={tr('ams.settings.update-remain')}
                  description={tr('ams.settings.update-remain-description')}
                  value={settings.remainEnabled}
                  disabled={!userSettingsReady || submitting}
                  onToggle={(nextValue) => {
                    if (!userSettingsReady) return
                    onUpdateUserSettings({
                      type: 'setAmsUserSettings',
                      trayReadOption: settings.detectOnInsert ?? false,
                      startupReadOption: settings.detectOnPowerup ?? false,
                      calibrateRemainFlag: nextValue
                    })
                  }}
                />
                <AmsSettingsRow
                  title={tr('ams.settings.filament-backup')}
                  description={tr('ams.settings.filament-backup-description')}
                  value={settings.autoRefill}
                  unsupported={settings.supportFilamentBackup === false}
                  disabled={settings.autoRefill == null || submitting || settings.supportFilamentBackup === false}
                  onToggle={(nextValue) => onUpdateFilamentBackup(nextValue)}
                />
                {(settings.canChooseBackups || settings.backupGroups !== undefined) && (
                  <AmsBackupSpoolsRow editable={settings.canChooseBackups === true} disabled={settings.autoRefill === false || submitting} onChoose={onChooseBackups} />
                )}
              </Stack>
            </Sheet>
          </Stack>
        </ScrollableDialogBody>
        <Stack direction="row" justifyContent="flex-end" spacing={1} sx={{ pt: 1 }}>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={submitting}>{tr('common.close')}</Button>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}

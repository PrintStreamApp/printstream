/**
 * Auto Refill: which spools take over from each other, on printers that report it, and changing that
 * on the ones that let the user decide.
 *
 * Shows the groups the printer reports and nothing else: a change appears only once the printer has
 * accepted it, because it has rules of its own (hotend size, feed path) that we cannot check. A change
 * it does not report in time is said to be unconfirmed.
 */
import { useState } from 'react'
import { Alert, Box, Button, CircularProgress, ModalClose, Stack, Typography } from '@mui/joy'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import {
  amsSlotLabelText,
  getAmsBackupEditAvailability,
  printerExternalSpoolLabelText,
  type AmsSlotAddress,
  type PrinterCommand,
  type PrinterStatus
} from '@printstream/shared'
import { trText, useTr } from '../../localization/i18n'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { AmsBackupGroupCard, type BackupGroupMember } from './AmsBackupGroupCard'
import { AmsBackupPicker } from './AmsBackupPicker'
import { listExternalSpools, listFilledAmsSlots, spoolKey } from './amsSpoolChoices'
import { useBackupGroupChange } from './useBackupGroupChange'

interface AmsBackupSpoolsDialogProps {
  status: PrinterStatus
  submitting: boolean
  onClose: () => void
  onCommand: (command: PrinterCommand) => void
}

export function AmsBackupSpoolsDialog({ status, submitting, onClose, onCommand }: AmsBackupSpoolsDialogProps) {
  const { tr } = useTr()
  /** What is being picked: a backup for the group of this spool, a new group (null), or nothing. */
  const [picking, setPicking] = useState<{ group: AmsSlotAddress | null } | null>(null)
  const change = useBackupGroupChange(status)
  const editable = getAmsBackupEditAvailability(status).allowed
  const disabled = submitting || change.state === 'waiting'

  const spools = [...listFilledAmsSlots(status), ...listExternalSpools(status)]
  const groups = (status.amsSettings.backupGroups ?? []).filter((group) => group.slots.length > 1)
  const memberOf = (slot: AmsSlotAddress & { manual?: boolean }): BackupGroupMember => {
    const spool = spools.find((entry) => entry.key === spoolKey(slot))
    // The spool may be gone from the slot since, so the name comes from the address alone.
    const label = status.ams.some((unit) => unit.unitId === slot.amsId)
      ? amsSlotLabelText(slot.amsId, slot.slotId)
      : printerExternalSpoolLabelText(status, slot.amsId)
    return {
      address: { amsId: slot.amsId, slotId: slot.slotId },
      label: trText(label),
      material: spool?.material ?? null,
      color: spool?.color ?? null,
      manual: slot.manual
    }
  }

  /** A slot of the group that still holds a spool, which the picker compares the others with. */
  const lastFilledSlot = (slots: readonly AmsSlotAddress[]) => slots.findLast((slot) => spools.some((spool) => spool.key === spoolKey(slot)))

  const send = (command: PrinterCommand) => {
    change.begin()
    onCommand(command)
  }

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 480 } }}>
        <ModalClose />
        <Typography level="h4">{tr('ams.backups.title')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">{tr('ams.backups.description')}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5 }}>
          {picking && editable ? (
            <AmsBackupPicker
              status={status}
              group={picking.group}
              onCancel={() => setPicking(null)}
              onPick={(main, backup) => {
                setPicking(null)
                send({ type: 'addAmsBackup', main, backup })
              }}
            />
          ) : (
            <Stack spacing={1.25}>
              {change.state === 'waiting' && (
                <Stack direction="row" spacing={1} alignItems="center" role="status">
                  <CircularProgress size="sm" />
                  <Typography level="body-sm">{tr('ams.backups.waiting')}</Typography>
                </Stack>
              )}
              {change.state === 'unconfirmed' && <Alert size="sm" color="warning" variant="soft">{tr('ams.backups.unconfirmed')}</Alert>}
              {groups.length === 0 && <Typography level="body-sm" textColor="text.tertiary">{tr('ams.backups.empty')}</Typography>}
              {groups.map((group) => (
                <AmsBackupGroupCard
                  key={group.id ?? group.slots.map(spoolKey).join()}
                  groupId={group.id}
                  members={group.slots.map(memberOf)}
                  editable={editable}
                  disabled={disabled}
                  onAdd={() => setPicking({ group: lastFilledSlot(group.slots) ?? null })}
                  onCommand={send}
                />
              ))}
              {editable && (
                <Box>
                  <Button size="sm" variant="soft" startDecorator={<AddRoundedIcon />} disabled={disabled} onClick={() => setPicking({ group: null })}>{tr('ams.backups.new-group')}</Button>
                </Box>
              )}
            </Stack>
          )}
        </ScrollableDialogBody>
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', pt: 1 }}>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.close')}</Button>
        </Box>
      </ScrollableModalDialog>
    </Modal>
  )
}

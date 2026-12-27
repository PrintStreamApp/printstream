/** One group of spools that back each other up, in the order the printer uses them. */
import { Button, IconButton, Sheet, Stack, Tooltip, Typography } from '@mui/joy'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import ArrowDownwardRoundedIcon from '@mui/icons-material/ArrowDownwardRounded'
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import type { AmsSlotAddress, PrinterCommand } from '@printstream/shared'
import { useTr } from '../../localization/i18n'
import { usePromptDialog } from '../PromptDialogProvider'
import { spoolKey } from './amsSpoolChoices'
import { SpoolSwatch } from './SpoolSwatch'

/** A spool of the group, as the card shows it. */
export interface BackupGroupMember {
  address: AmsSlotAddress
  label: string
  material: string | null
  color: string | null
  /** Added by hand; undefined when the printer does not say. */
  manual: boolean | undefined
}

/** The command that puts the spool at `from` in the place of the one at `to`. */
function moveCommand(members: readonly BackupGroupMember[], from: number, to: number): PrinterCommand {
  const others = members.filter((_, index) => index !== from)
  return {
    type: 'moveAmsBackup',
    spool: members[from]!.address,
    member: others[to === 0 ? 0 : to - 1]!.address,
    asFirst: to === 0
  }
}

export function AmsBackupGroupCard({ groupId, members, editable, disabled, onAdd, onCommand }: {
  /** The printer's name for the group; without one it cannot be reset. */
  groupId: string | undefined
  members: readonly BackupGroupMember[]
  editable: boolean
  disabled: boolean
  onAdd: () => void
  onCommand: (command: PrinterCommand) => void
}) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const canReset = groupId !== undefined && members.some((member) => member.manual)
  // The printer groups matching spools by itself and would put one back, so only a spool added by hand
  // can leave. When it does not say which those are, all but the first may.
  const canRemove = (member: BackupGroupMember, index: number) => member.manual ?? index > 0

  const remove = async (member: BackupGroupMember) => {
    const accepted = await confirm({
      title: tr('ams.backups.remove-title', { slot: member.label }),
      description: members.length <= 2 ? tr('ams.backups.remove-last-description') : tr('ams.backups.remove-description'),
      confirmLabel: tr('common.remove'),
      color: 'warning'
    })
    if (accepted) onCommand({ type: 'removeAmsBackup', spool: member.address })
  }
  const reset = async () => {
    if (groupId === undefined) return
    const accepted = await confirm({
      title: tr('ams.backups.reset-title'),
      description: tr('ams.backups.reset-description'),
      confirmLabel: tr('common.remove'),
      color: 'warning'
    })
    if (accepted) onCommand({ type: 'resetAmsBackups', groupId })
  }

  return (
    <Sheet variant="outlined" sx={{ borderRadius: 'sm', px: 1.25, py: 0.75 }}>
      <Stack component="ol" sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {members.map((member, index) => (
          <Stack key={spoolKey(member.address)} component="li" direction="row" alignItems="center" spacing={0.75} sx={{ minHeight: 44 }}>
            <Typography level="body-xs" textColor="text.tertiary" sx={{ width: 16 }}>{index + 1}</Typography>
            <SpoolSwatch color={member.color} />
            <Stack sx={{ flex: 1, minWidth: 0 }}>
              <Typography level="body-sm">{member.label}</Typography>
              <Typography level="body-xs" textColor="text.tertiary">
                {[member.material, member.manual && tr('ams.backups.manual')].filter(Boolean).join(' · ')}
              </Typography>
            </Stack>
            {editable && (
              <Stack direction="row">
                {canRemove(member, index) && (
                  <IconButton size="sm" variant="plain" disabled={disabled} aria-label={tr('ams.backups.remove-title', { slot: member.label })} onClick={() => void remove(member)}>
                    <CloseRoundedIcon />
                  </IconButton>
                )}
                <IconButton size="sm" variant="plain" disabled={disabled || index === 0} aria-label={tr('ams.backups.use-earlier', { slot: member.label })} onClick={() => onCommand(moveCommand(members, index, index - 1))}>
                  <ArrowUpwardRoundedIcon />
                </IconButton>
                <IconButton size="sm" variant="plain" disabled={disabled || index === members.length - 1} aria-label={tr('ams.backups.use-later', { slot: member.label })} onClick={() => onCommand(moveCommand(members, index, index + 1))}>
                  <ArrowDownwardRoundedIcon />
                </IconButton>
              </Stack>
            )}
          </Stack>
        ))}
      </Stack>
      {editable && (
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 0.5 }}>
          <Button size="sm" variant="plain" startDecorator={<AddRoundedIcon />} disabled={disabled} onClick={onAdd} sx={{ ml: -1 }}>{tr('ams.backups.add')}</Button>
          {canReset && (
            <Tooltip title={tr('ams.backups.reset')}>
              <IconButton size="sm" variant="plain" disabled={disabled} aria-label={tr('ams.backups.reset')} onClick={() => void reset()}>
                <RestartAltRoundedIcon />
              </IconButton>
            </Tooltip>
          )}
        </Stack>
      )}
    </Sheet>
  )
}

/**
 * Picks the spools of a backup group, inside the Auto Refill dialog: the spool to back up, when a new
 * group is made, then the one that takes over from it. A spool the printer refuses stays listed with
 * its reason; one it only warns about asks first, as in BambuStudio.
 */
import { useState } from 'react'
import { Box, Button, CircularProgress, List, ListItem, ListItemButton, ListItemContent, ListItemDecorator, Stack, Typography } from '@mui/joy'
import {
  amsBackupGroupOf,
  amsBackupObstacleText,
  hasDirectFeedRack,
  isAmsBackupWarning,
  isSameAmsSlot,
  shareAmsBackupGroup,
  type AmsBackupObstacle,
  type AmsBackupObstacleReason,
  type AmsSlotAddress,
  type PrinterStatus
} from '@printstream/shared'
import { trText, useTr } from '../../localization/i18n'
import { usePromptDialog } from '../PromptDialogProvider'
import { listExternalSpools, listFilledAmsSlots, type FilledAmsSlot } from './amsSpoolChoices'
import { SpoolSwatch } from './SpoolSwatch'
import { useAmsBackupObstacles } from './useAmsBackupObstacles'

interface BackupChoice {
  spool: FilledAmsSlot
  reason: AmsBackupObstacleReason | null
  /** False when the printer refuses it; a warning still leaves it to the user. */
  allowed: boolean
}

/**
 * Every spool that could go behind `main`, or head a group without it, with what stands in its way.
 * The ones that can be chosen come first.
 *
 * @param obstacles The printer's answer; without one we only know that another material cannot follow.
 */
function listBackupChoices(status: PrinterStatus, main: FilledAmsSlot | null, obstacles: readonly AmsBackupObstacle[] | null): BackupChoice[] {
  // Only a printer with a hotend per slot can carry on from an external spool.
  const spools = [...listFilledAmsSlots(status), ...(hasDirectFeedRack(status) ? listExternalSpools(status) : [])]
  const choices = spools
    .filter((spool) => !main || (spool.key !== main.key && !shareAmsBackupGroup(status, main.address, spool.address)))
    .map((spool): BackupChoice => {
      const reason = obstacles?.find((obstacle) => isSameAmsSlot(obstacle, spool.address))?.reason
        ?? (amsBackupGroupOf(status, spool.address) ? 'in-other-group' : null)
        ?? (!obstacles && main && spool.filamentType !== main.filamentType ? 'material-mismatch' : null)
      return { spool, reason, allowed: reason === null || isAmsBackupWarning(reason) }
    })
  return [...choices.filter((choice) => choice.allowed), ...choices.filter((choice) => !choice.allowed)]
}

export function AmsBackupPicker({ status, group, onCancel, onPick }: {
  status: PrinterStatus
  /** A spool of the group being added to; null to start a new group. */
  group: AmsSlotAddress | null
  onCancel: () => void
  onPick: (main: AmsSlotAddress, backup: AmsSlotAddress) => void
}) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const [firstKey, setFirstKey] = useState<string | null>(null)
  const spools = [...listFilledAmsSlots(status), ...listExternalSpools(status)]
  const main = spools.find((spool) => group ? isSameAmsSlot(spool.address, group) : spool.key === firstKey) ?? null
  const { obstacles, asking } = useAmsBackupObstacles(status, main?.address ?? null)

  const choices = listBackupChoices(status, main, obstacles)
  const labelOf = (spool: FilledAmsSlot) => trText(spool.label)

  const pick = async ({ spool, reason }: BackupChoice) => {
    if (reason) {
      const accepted = await confirm({
        title: tr('ams.backups.use-anyway-title', { slot: labelOf(spool) }),
        description: trText(amsBackupObstacleText(reason)),
        confirmLabel: tr('ams.backups.use-anyway'),
        color: 'warning'
      })
      if (!accepted) return
    }
    if (main) onPick(main.address, spool.address)
    else setFirstKey(spool.key)
  }

  return (
    <Stack spacing={1}>
      <Typography level="title-sm">
        {main ? tr('ams.backups.pick-backup', { slot: labelOf(main) }) : tr('ams.backups.pick-first')}
      </Typography>
      {asking ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}><CircularProgress size="sm" aria-label={tr('ams.backups.waiting')} /></Box>
      ) : (
        <>
          {!choices.some((choice) => choice.allowed) && (
            <Typography level="body-sm" textColor="text.tertiary">{tr('ams.backups.pick-none')}</Typography>
          )}
          <List variant="outlined" sx={{ borderRadius: 'sm', py: 0, '--ListItemDecorator-size': '26px' }}>
            {choices.map((choice) => (
              <ListItem key={choice.spool.key}>
                <ListItemButton disabled={!choice.allowed} onClick={() => void pick(choice)} sx={{ borderRadius: 'sm' }}>
                  <ListItemDecorator><SpoolSwatch color={choice.spool.color} /></ListItemDecorator>
                  <ListItemContent>
                    <Typography level="body-sm" textColor="inherit">{labelOf(choice.spool)} · {choice.spool.material}</Typography>
                    {choice.reason && (
                      <Typography level="body-xs" color={choice.allowed ? 'warning' : undefined}>{trText(amsBackupObstacleText(choice.reason))}</Typography>
                    )}
                  </ListItemContent>
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        </>
      )}
      <Box>
        <Button size="sm" variant="plain" color="neutral" onClick={main && !group ? () => setFirstKey(null) : onCancel}>{tr('common.back')}</Button>
      </Box>
    </Stack>
  )
}

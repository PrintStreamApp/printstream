/** Picks several spools, in an AMS or on external holders, to load or unload in one go, on printers with a hotend per slot. */
import { useState } from 'react'
import { Button, Checkbox, DialogActions, ModalClose, Stack, Typography } from '@mui/joy'
import { directRackObstacle, getAmsSpoolsChangeAvailability, getSpoolChangeAvailability, type AmsSlotAddress, type PrinterActionAvailability, type PrinterCommand, type PrinterStatus } from '@printstream/shared'
import { amsSlotQuickActionCommand, externalSpoolChangeCommand } from '../../lib/amsSlotCommands'
import { trText, useTr } from '../../localization/i18n'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { listExternalSpools, listFilledAmsSlots } from './amsSpoolChoices'
import { SpoolSwatch } from './SpoolSwatch'
import { availabilityReason } from './printerActionHelpers'

interface ChangeSpoolsDialogProps {
  action: 'load' | 'unload'
  status: PrinterStatus
  submitting: boolean
  onClose: () => void
  onCommand: (command: PrinterCommand) => void
}

/**
 * The command for the chosen slots. The command for several carries no temperature; a lone slot is
 * sent as its own button sends it, heated for its filament.
 */
function changeCommand(status: PrinterStatus, action: 'load' | 'unload', slots: AmsSlotAddress[]): PrinterCommand {
  const only = slots.length === 1 ? slots[0] : undefined
  const unit = only && status.ams.find((candidate) => candidate.unitId === only.amsId)
  const slot = only && unit?.slots.find((candidate) => candidate.slot === only.slotId)
  if (unit && slot) return amsSlotQuickActionCommand(action, unit, slot, status)
  const external = only && status.externalSpools.find((spool) => spool.amsId === only.amsId)
  if (external) return externalSpoolChangeCommand(action, external, status)
  return { type: 'changeAmsSpools', action, slots }
}

/** The refusals that only say a spool is already how the action would leave it. */
const NOTHING_TO_DO: Readonly<Record<'load' | 'unload', readonly string[]>> = {
  load: ['printer.action-blocked.selected-filament-source-already-loaded'],
  unload: ['printer.action-blocked.hotend-holds-no-filament', 'printer.action-blocked.hotend-loaded-from-other-spool']
}

function needsNothing(action: 'load' | 'unload', availability: PrinterActionAvailability): boolean {
  return availability.reason !== null && NOTHING_TO_DO[action].includes(availability.reason.key)
}

export function ChangeSpoolsDialog({ action, status, submitting, onClose, onCommand }: ChangeSpoolsDialogProps) {
  const { tr } = useTr()
  const [chosenKeys, setChosenKeys] = useState<ReadonlySet<string>>(new Set())
  const isLoad = action === 'load'
  const title = isLoad ? tr('ams.several.load-title') : tr('ams.several.unload-title')

  const spools = [...listFilledAmsSlots(status), ...listExternalSpools(status)].map((spool) => ({
    ...spool,
    availability: getSpoolChangeAvailability(status, action, spool.address)
  }))
  // A busy printer or rack refuses every slot alike, which is said once instead of under each of them.
  const refused = directRackObstacle(status) === null ? undefined : spools.find((spool) => !spool.availability.allowed)
  const sharedReason = refused ? availabilityReason(refused.availability) : null
  // A spool that is loaded already, or not loaded when unloading, needs nothing. On a rack those are
  // most of the list and would bury the others, so a load counts them in one line and an unload leaves
  // them out.
  const listed = sharedReason ? spools : spools.filter((spool) => !needsNothing(action, spool.availability))
  const loadedCount = isLoad ? spools.length - listed.length : 0
  // A slot can become unavailable while the dialog is open, so only what can still be sent counts.
  const chosen = spools.filter((spool) => chosenKeys.has(spool.key) && spool.availability.allowed)
  // Slots that are each fine alone may still clash, such as two that feed one hotend.
  const together = getAmsSpoolsChangeAvailability(status, action, chosen.map((spool) => spool.address))

  const toggle = (key: string) => setChosenKeys((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })
  // An AMS slot and an external spool can feed one hotend, so "all" is as many as can go together.
  const selectable = spools.reduce<typeof spools>((picked, spool) => {
    const addresses = [...picked, spool].map((entry) => entry.address)
    return getAmsSpoolsChangeAvailability(status, action, addresses).allowed ? [...picked, spool] : picked
  }, [])
  const isAllChosen = selectable.length > 0 && selectable.every((spool) => chosenKeys.has(spool.key))
  const toggleAll = () => setChosenKeys(new Set(isAllChosen ? [] : selectable.map((spool) => spool.key)))
  const submit = () => {
    onCommand(changeCommand(status, action, chosen.map((spool) => spool.address)))
    onClose()
  }

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 420 } }}>
        <ModalClose />
        <Typography level="h4">{title}</Typography>
        <ScrollableDialogBody sx={{ mt: 1 }}>
          <Stack spacing={1.25}>
            {spools.length === 0 && <Typography level="body-sm" textColor="text.tertiary">{tr('ams.several.empty')}</Typography>}
            {selectable.length > 1 && (
              <Checkbox
                checked={isAllChosen}
                indeterminate={chosen.length > 0 && !isAllChosen}
                onChange={toggleAll}
                label={tr('common.select-all')}
                sx={{ pb: 1, borderBottom: '1px solid', borderColor: 'divider' }}
              />
            )}
            {listed.map((spool) => (
              <Stack key={spool.key} spacing={0.25}>
                <Checkbox
                  checked={chosenKeys.has(spool.key) && spool.availability.allowed}
                  disabled={!spool.availability.allowed}
                  onChange={() => toggle(spool.key)}
                  label={<Stack component="span" direction="row" spacing={0.75} alignItems="center"><SpoolSwatch color={spool.color} /><span>{trText(spool.label)} · {spool.material}</span></Stack>}
                />
                {!spool.availability.allowed && !sharedReason && (
                  <Typography level="body-xs" textColor="text.tertiary" sx={{ pl: 3.5 }}>{availabilityReason(spool.availability)}</Typography>
                )}
              </Stack>
            ))}
            {!isLoad && spools.length > 0 && listed.length === 0 && <Typography level="body-sm" textColor="text.tertiary">{tr('ams.several.none-loaded')}</Typography>}
            {loadedCount > 0 && (
              <Typography level="body-xs" textColor="text.tertiary">
                {listed.length === 0 ? tr('ams.several.all-loaded') : tr('ams.several.already-loaded', { count: loadedCount })}
              </Typography>
            )}
            {sharedReason && <Typography level="body-xs" textColor="text.tertiary">{sharedReason}</Typography>}
            {!together.allowed && !sharedReason && <Typography level="body-xs" color="danger">{availabilityReason(together)}</Typography>}
          </Stack>
        </ScrollableDialogBody>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button disabled={chosen.length === 0 || !together.allowed || submitting} onClick={submit}>
            {chosen.length === 0
              ? title
              : isLoad
                ? tr('ams.several.load', { count: chosen.length })
                : tr('ams.several.unload', { count: chosen.length })}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

/**
 * A compact overflow button (⋮) holding everything the printer card's slot menu offers for one
 * slot: edit, load, unload, rescan, reset and plugin entries for an AMS slot, edit for an external
 * spool (the card offers only that for one). Used beside the print dialog's tray picker, so a slot
 * can be fixed up without leaving the dialog and without a row of buttons on every line.
 *
 * Owns its own command mutation (fire-and-forget, toasted like the card's). Editing is handed to the
 * host through `onEdit`, which renders the shared `PrinterSlotEditDialog`, so a host with a second
 * entry point to the editor keeps one dialog.
 *
 * Callers gate it on `printers.manage`, the permission the API enforces for these commands.
 */
import { Dropdown, IconButton, ListItemDecorator, Menu, MenuButton, MenuItem, Tooltip } from '@mui/joy'
import MoreVertRoundedIcon from '@mui/icons-material/MoreVertRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import { useMutation } from '@tanstack/react-query'
import {
  getAmsLoadFilamentAvailability,
  getAmsRescanAvailability,
  getAmsUnloadFilamentAvailability,
  type AmsSlot,
  type AmsUnit,
  type Printer,
  type PrinterCommand,
  type PrinterStatus
} from '@printstream/shared'
import { AmsSlotMenuItems } from './AmsSlotMenuItems'
import { availabilityReason } from './printerActionHelpers'
import { apiFetch } from '../../lib/apiClient'
import { toast } from '../../lib/toast'
import { amsSlotQuickActionCommand, amsSlotQuickActionSuccessMessage, type AmsSlotQuickAction } from '../../lib/amsSlotCommands'
import { resolveLiveSlotEditTarget, type SlotEditTarget } from '../../lib/slotEditTarget'
import { useTr } from '../../localization/i18n'

export function PrinterSlotActionsMenu({
  printer,
  status,
  target,
  onEdit
}: {
  printer: Pick<Printer, 'id' | 'model'>
  status: PrinterStatus | undefined
  /** The slot the menu acts on; live status replaces its snapshot while reported. */
  target: SlotEditTarget
  onEdit: (target: SlotEditTarget) => void
}) {
  const { tr } = useTr()
  const live = resolveLiveSlotEditTarget(status, target)

  const sendCommand = useMutation({
    mutationFn: (command: PrinterCommand) =>
      apiFetch(`/api/printers/${printer.id}/command`, { method: 'POST', body: command }),
    onSuccess: (_data, command) => {
      const message = amsSlotQuickActionSuccessMessage(command)
      if (message) toast.success(message)
    },
    onError: (error) => {
      toast.error((error as Error).message)
    }
  })

  /** Renders the AMS slot's full action list, with the availability checks the card uses. */
  const renderAmsItems = (unit: AmsUnit, slot: AmsSlot) => {
    const run = (action: AmsSlotQuickAction) => () => sendCommand.mutate(amsSlotQuickActionCommand(action, unit, slot, status))

    return (
      <AmsSlotMenuItems
        unit={unit}
        slot={slot}
        printerId={printer.id}
        printerModel={printer.model}
        actionsDisabled={sendCommand.isPending}
        onEdit={() => onEdit(live)}
        onLoad={run('load')}
        loadDisabledReason={availabilityReason(getAmsLoadFilamentAvailability(status, unit.unitId, slot.slot))}
        onUnload={run('unload')}
        unloadDisabledReason={availabilityReason(getAmsUnloadFilamentAvailability(status, unit.unitId, slot.slot))}
        onRescan={run('rescan')}
        rescanDisabledReason={availabilityReason(getAmsRescanAvailability(status, unit.unitId, slot.slot))}
        onReset={run('reset')}
      />
    )
  }

  const label = tr('library.print.slot-actions')

  return (
    <Dropdown>
      <Tooltip title={label} variant="soft" size="sm">
        <MenuButton
          slots={{ root: IconButton }}
          slotProps={{ root: { size: 'sm', variant: 'plain', color: 'neutral', 'aria-label': label } }}
        >
          <MoreVertRoundedIcon />
        </MenuButton>
      </Tooltip>
      {/* zIndex tooltip, like the app's other in-dialog menus: the menu is portalled to the body, so
          Joy's default popup layer would open it behind the print dialog. */}
      <Menu size="sm" placement="bottom-end" sx={{ zIndex: (theme) => theme.zIndex.tooltip }}>
        {live.kind === 'ams'
          ? renderAmsItems(live.unit, live.slot)
          : (
            <MenuItem onClick={() => onEdit(live)}>
              <ListItemDecorator><EditRoundedIcon /></ListItemDecorator>
              {tr('common.edit')}
            </MenuItem>
          )}
      </Menu>
    </Dropdown>
  )
}

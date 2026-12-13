/**
 * The actions an AMS slot offers (edit, load, unload, rescan, reset, then plugin entries such as
 * "Calibrate filament…"), as menu items for whichever menu hosts them: the printer card's slot
 * context menu and the print dialog's per-row slot menu. One list, so the two menus offer the same
 * actions in the same order with the same disabled reasons.
 *
 * Presentational: each action is shown only when its handler is passed, and the host owns the
 * commands and the menu's open state.
 */
import { ListItemDecorator, MenuItem } from '@mui/joy'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import EjectRoundedIcon from '@mui/icons-material/EjectRounded'
import type { AmsSlot, AmsUnit } from '@printstream/shared'
import { PluginSlot } from '../../plugin/PluginSlot'
import { amsSlotMenuLabel } from '../../lib/printerTrayMapping'
import { withDisabledActionReason } from './printerActionHelpers'
import { useTr } from '../../localization/i18n'

export interface AmsSlotMenuItemsProps {
  unit: AmsUnit
  slot: AmsSlot
  /** Enables plugin-contributed entries, which address the slot by printer. */
  printerId?: string
  printerModel?: string
  /** Disables every core action, e.g. while a command is in flight. */
  actionsDisabled?: boolean
  /** Called before an action runs, so a controlled menu can close itself first. */
  onSelected?: () => void
  onEdit?: () => void
  onLoad?: () => void
  loadDisabledReason?: string | null
  onUnload?: () => void
  unloadDisabledReason?: string | null
  onRescan?: () => void
  rescanDisabledReason?: string | null
  onReset?: () => void
}

export function AmsSlotMenuItems({
  unit,
  slot,
  printerId,
  printerModel,
  actionsDisabled = false,
  onSelected,
  onEdit,
  onLoad,
  loadDisabledReason = null,
  onUnload,
  unloadDisabledReason = null,
  onRescan,
  rescanDisabledReason = null,
  onReset
}: AmsSlotMenuItemsProps) {
  const { tr } = useTr()

  /** Closes the host menu, then runs the action. */
  const select = (action: () => void) => () => {
    onSelected?.()
    action()
  }

  /** A blocked action's reason, hidden while everything is disabled for another cause. */
  const reasonFor = (reason: string | null) => (actionsDisabled ? null : reason)

  return (
    <>
      {onEdit && (
        <MenuItem disabled={actionsDisabled} onClick={select(onEdit)}>
          <ListItemDecorator><EditRoundedIcon /></ListItemDecorator>
          {tr('common.edit')}
        </MenuItem>
      )}
      {onLoad && withDisabledActionReason(
        <MenuItem disabled={actionsDisabled || Boolean(loadDisabledReason)} onClick={select(onLoad)}>
          <ListItemDecorator><DownloadRoundedIcon /></ListItemDecorator>
          {tr('printer.actions.load-filament')}
        </MenuItem>,
        reasonFor(loadDisabledReason)
      )}
      {onUnload && withDisabledActionReason(
        <MenuItem disabled={actionsDisabled || Boolean(unloadDisabledReason)} onClick={select(onUnload)}>
          <ListItemDecorator><EjectRoundedIcon /></ListItemDecorator>
          {tr('printer.actions.unload-filament')}
        </MenuItem>,
        reasonFor(unloadDisabledReason)
      )}
      {onRescan && withDisabledActionReason(
        <MenuItem disabled={actionsDisabled || Boolean(rescanDisabledReason)} onClick={select(onRescan)}>
          <ListItemDecorator><RefreshRoundedIcon /></ListItemDecorator>
          {tr('printer.ams.rescan')}
        </MenuItem>,
        reasonFor(rescanDisabledReason)
      )}
      {onReset && (
        <MenuItem disabled={actionsDisabled} onClick={select(onReset)}>
          <ListItemDecorator><RestartAltRoundedIcon /></ListItemDecorator>
          {tr('common.reset')}
        </MenuItem>
      )}
      {printerId && (
        <PluginSlot
          name="printer.amsSlot.menuItems"
          context={{
            printerId,
            printerModel,
            amsId: unit.unitId,
            slotId: slot.slot,
            filamentType: slot.filamentType,
            trayInfoIdx: slot.trayInfoIdx,
            label: amsSlotMenuLabel(unit.unitId, slot.slot, slot.filamentType),
            onSelected
          }}
        />
      )}
    </>
  )
}

/**
 * The nozzle rack dialog, opened from the printer card's nozzle chip.
 *
 * Shows every hotend as a tile (number, nozzle tinted with the filament it last held, size, flow)
 * the way BambuStudio's rack page does, and the details of one hotend at a time below them. Two
 * rack shapes share it: the H3C and P3C have one row of numbered hotends including empty positions,
 * while the H2C has nozzles on its toolheads and spares in the rack, so its tiles are grouped.
 *
 * Everything that acts on the rack (loading several spools, moving it, re-reading the hotends) sits
 * in one footer menu, out of the way of the readout. What is about a single hotend sits with that
 * hotend's details: re-reading it, and picking it up or putting it back where the rack feeds its
 * hotends directly. Whether each is allowed is the shared rule the API enforces too.
 */
import { MODAL_CLOSE_CLEARANCE } from '../../lib/modalDialogLayout'
import { useState } from 'react'
import { Box, Button, Chip, DialogActions, ListDivider, MenuItem, ModalClose, Sheet, Stack, Typography } from '@mui/joy'
import {
  filamentPresetNameFromId,
  formatNozzleDiameterLabel,
  formatNozzleLabel,
  getNozzleRackControlAvailability,
  getNozzleRackHotendMoveAvailability,
  getNozzleRackHotendReadAvailability,
  getStopFilamentChangeAvailability,
  isDirectRackBusy,
  isExternalTrayIndex,
  isFilamentChangeRunning,
  isRackHotend,
  nozzleRackPosition,
  rackExternalSpoolLabelText,
  type NozzleRack,
  type NozzleRackHotendMove,
  type NozzleRackSlot,
  type PrinterActionAvailability,
  type PrinterCommand,
  type PrinterStatus
} from '@printstream/shared'
import { ActionMenuButton } from '../ActionMenuButton'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { usePromptDialog } from '../PromptDialogProvider'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { formatNozzleRackActivity, formatRackTool, isNozzleRackChanging, nozzleRackChangeSteps } from '../../lib/nozzleRackHelpers'
import { formatNozzleFlow, formatNozzleMaterial } from '../../lib/printersViewHelpers'
import { amsSlotName, amsUnitName } from '../../lib/printerTrayMapping'
import { formatDurationSeconds } from '../../lib/time'
import { currentDisplayLocale, tr, trText, useTr } from '../../localization/i18n'
import { ChangeSpoolsDialog } from './ChangeSpoolsDialog'
import { FilamentChangeProgressPanel, ProgressStepList, StopFilamentChangeButton } from './FilamentChangeProgressPanel'
import { availabilityReason } from './printerActionHelpers'

type RackAction = Extract<PrinterCommand, { type: 'controlNozzleRack' }>['action']

/** The movements each rack shape has, in the order the menu lists them. */
const MOVES: Record<NozzleRack['layout'], ReadonlyArray<{ action: RackAction; label: () => string }>> = {
  ab: [
    { action: 'raiseA', label: () => tr('nozzle-rack.raise-row-a') },
    { action: 'raiseB', label: () => tr('nozzle-rack.raise-row-b') },
    { action: 'home', label: () => tr('nozzle-rack.home') }
  ],
  direct: [
    { action: 'raise', label: () => tr('nozzle-rack.raise') },
    { action: 'lower', label: () => tr('nozzle-rack.lower') },
    { action: 'home', label: () => tr('nozzle-rack.home') }
  ]
}

/** The H2C row that is already up, at rest: it is named, and cannot be raised again. */
const RAISED_ROWS: Partial<Record<NozzleRack['position'], { action: RackAction; label: () => string }>> = {
  aTop: { action: 'raiseA', label: () => tr('nozzle-rack.row-a-raised') },
  bTop: { action: 'raiseB', label: () => tr('nozzle-rack.row-b-raised') }
}

const slotKey = (slot: NozzleRackSlot) => `${slot.onRack ? 'rack' : 'mounted'}-${slot.address ?? slot.nozzleId}`

/**
 * A hotend's full name: "Hotend 3", or on an H2C toolhead the nozzle it is ("Right nozzle"). Another
 * tool goes by its own name and position, never as a hotend.
 */
function hotendName(slot: NozzleRackSlot): string {
  const tool = formatRackTool(slot)
  if (tool) return `${tool} \u00b7 ${(slot.address ?? slot.nozzleId) + 1}`
  if (slot.address === null && !slot.onRack) {
    const label = formatNozzleLabel(slot.nozzleId, 'long', 2)
    if (label) return trText(label)
  }
  return tr('printer.nozzle-rack.hotend-number', { number: (slot.address ?? slot.nozzleId) + 1 })
}

/** The side of a hotend on one of the H2C's toolheads, "L" or "R". */
function toolheadSide(slot: NozzleRackSlot): string | null {
  if (slot.nozzleId > 1) return null
  return slot.nozzleId === 1 ? tr('nozzle-rack.side-left') : tr('nozzle-rack.side-right')
}

/**
 * A plain nozzle drawing whose filament channel takes the given colour; hollow when unknown. A tool
 * that is not a hotend gets its holder alone, at the same size so the tiles stay even.
 */
function NozzleGlyph({ color, present, isHotend }: { color: string | null; present: boolean; isHotend: boolean }) {
  const stroke = 'var(--joy-palette-neutral-400)'
  return (
    <svg width="20" height="36" viewBox="0 0 20 36" fill="none" aria-hidden style={{ opacity: present ? 1 : 0.35 }}>
      <rect x="2.5" y="1.5" width="15" height="10" rx="1.5" stroke={stroke} strokeDasharray={present ? undefined : '3 2'} />
      {isHotend && (
        <>
          <rect x="6.5" y="11.5" width="7" height="12" fill={(present && color) || 'transparent'} stroke={stroke} strokeDasharray={present ? undefined : '3 2'} />
          <path d="M4.5 23.5h11v3l-4 5h-3l-4-5z" stroke={stroke} strokeDasharray={present ? undefined : '3 2'} />
        </>
      )}
    </svg>
  )
}

function HotendTile({ slot, isToolhead, selected, onSelect }: { slot: NozzleRackSlot; isToolhead: boolean; selected: boolean; onSelect: () => void }) {
  const { tr } = useTr()
  const tool = formatRackTool(slot)
  const size = tool ? null : formatNozzleDiameterLabel(slot.diameter)
  const flow = formatNozzleFlow(slot.flow)
  const isToolheadOnly = slot.address === null && !slot.onRack
  // A rack position has its number, a toolhead its side ("L", "R"), as in Bambu Studio.
  const cornerLabel = isToolheadOnly ? (isToolhead ? toolheadSide(slot) : null) : String((slot.address ?? slot.nozzleId) + 1)
  return (
    <Box
      component="button"
      type="button"
      disabled={!slot.present}
      aria-pressed={selected}
      aria-label={[hotendName(slot), slot.present ? size : tr('nozzle-rack.empty'), slot.present ? flow : null].filter(Boolean).join(', ')}
      onClick={onSelect}
      sx={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 0.25,
        minWidth: 0,
        px: 0.5,
        py: 1,
        font: 'inherit',
        color: 'inherit',
        borderRadius: 'sm',
        border: '1px solid',
        borderColor: selected ? 'primary.outlinedBorder' : 'neutral.outlinedBorder',
        backgroundColor: selected ? 'primary.softBg' : 'background.surface',
        cursor: slot.present ? 'pointer' : 'default',
        '&:hover:not(:disabled)': { borderColor: 'primary.outlinedHoverBorder' },
        '&:focus-visible': { outline: '2px solid var(--joy-palette-focusVisible)', outlineOffset: 2 }
      }}
    >
      {cornerLabel && (
        <Typography level="body-xs" textColor="text.tertiary" sx={{ position: 'absolute', top: 4, left: 6 }}>
          {cornerLabel}
        </Typography>
      )}
      {slot.address !== null && !slot.onRack && slot.present && (
        <Box
          aria-hidden
          sx={{ position: 'absolute', top: 8, right: 8, width: 8, height: 8, borderRadius: '50%', backgroundColor: 'primary.solidBg' }}
        />
      )}
      <NozzleGlyph color={slot.loadedFilamentColor} present={slot.present} isHotend={!slot.present || tool === null} />
      {slot.present ? (
        <>
          <Typography level="title-sm">{tool ?? size ?? tr('printer.nozzle-rack.status.unknown')}</Typography>
          <Typography level="body-xs" textColor="text.tertiary" sx={{ textAlign: 'center' }}>{flow ?? '\u00a0'}</Typography>
        </>
      ) : (
        <Typography level="body-xs" textColor="text.tertiary">{tr('nozzle-rack.empty')}</Typography>
      )}
    </Box>
  )
}

/** Tiles that fill the width, about four across on a phone. */
function HotendTiles({ slots, areToolheads = false, selectedKey, onSelect }: {
  slots: readonly NozzleRackSlot[]
  /** The H2C's two toolheads, labelled by side; a rack with one toolhead has no sides. */
  areToolheads?: boolean
  selectedKey: string | null
  onSelect: (key: string) => void
}) {
  return (
    <Box sx={{ display: 'grid', gap: 0.75, gridTemplateColumns: 'repeat(auto-fill, minmax(80px, 1fr))' }}>
      {slots.map((slot) => (
        <HotendTile key={slotKey(slot)} slot={slot} isToolhead={areToolheads} selected={slotKey(slot) === selectedKey} onSelect={() => onSelect(slotKey(slot))} />
      ))}
    </Box>
  )
}

/** The one thing wrong with a hotend worth a chip, or what it holds; null when there is nothing to say. */
function hotendStateChip(slot: NozzleRackSlot): { label: string; color: 'danger' | 'warning' | 'neutral' } | null {
  if (slot.health === 'abnormal') return { label: tr('nozzle-rack.state.fault'), color: 'danger' }
  if (slot.health === 'unknown') return { label: tr('nozzle-rack.state.unidentified'), color: 'warning' }
  if (slot.infoReliable === false) return { label: tr('nozzle-rack.state.unverified'), color: 'warning' }
  if (slot.filamentEngagement === 'suspect') return { label: tr('nozzle-rack.state.feed-suspect'), color: 'warning' }
  if (slot.filamentAtInlet === true) return { label: tr('nozzle-rack.state.loaded'), color: 'neutral' }
  return null
}

/** The slot or external spool holder now feeding a hotend, by the name the printer card uses. */
function feedingSourceName(slot: NozzleRackSlot): string | null {
  const source = slot.feedingSlot
  if (!source) return null
  return isExternalTrayIndex(source.amsId)
    ? trText(rackExternalSpoolLabelText(source.amsId))
    : amsSlotName(source.amsId, source.slotId)
}

/** What the printer reports about a hotend beyond the tile, one fact per entry; blanks are dropped. */
function hotendFacts(slot: NozzleRackSlot): string[] {
  const filament = filamentPresetNameFromId(slot.loadedFilamentId)
  const source = feedingSourceName(slot)
  const attached = (slot.boundAmsIds ?? []).map(amsUnitName)
  return [
    filament ? tr('nozzle-rack.detail.last-filament', { filament }) : null,
    source ? tr('nozzle-rack.detail.fed-by', { source }) : null,
    attached.length > 0 ? tr('nozzle-rack.detail.attached-ams', { units: attached.join(', ') }) : null,
    slot.printSeconds != null ? tr('nozzle-rack.detail.used', { time: formatDurationSeconds(slot.printSeconds, currentDisplayLocale()) }) : null,
    slot.switchCount != null ? tr('nozzle-rack.detail.pickups', { count: slot.switchCount }) : null,
    slot.serialNumber ? tr('nozzle-rack.detail.serial', { serial: slot.serialNumber }) : null
  ].filter((fact): fact is string => fact !== null)
}

/** Something that can be asked of one hotend. */
interface HotendAction {
  label: string
  disabled: boolean
  /** Why it is off, when that is about this hotend; what holds the whole rack back is said once below. */
  disabledReason: string | null
  onRequest: () => void
}

/** What the tile leaves out about the selected hotend, and what can be asked of it. */
function HotendDetails({ slot, actions }: { slot: NozzleRackSlot; actions: readonly HotendAction[] }) {
  const { tr } = useTr()
  const hardware = [
    formatNozzleMaterial(slot.material) ?? slot.typeCode,
    slot.wear !== null ? tr('nozzle-rack.wear', { wear: slot.wear }) : null
  ].filter(Boolean)
  const facts = hotendFacts(slot)
  const state = hotendStateChip(slot)
  const reasons = [...new Set(actions.map((action) => action.disabledReason).filter(Boolean))]
  return (
    <Sheet variant="soft" sx={{ px: 1.25, py: 1, borderRadius: 'sm' }}>
      <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center">
        <Box sx={{ minWidth: 0 }}>
          <Typography level="title-sm">{hotendName(slot)}</Typography>
          <Typography level="body-xs" textColor="text.tertiary">{hardware.length > 0 ? hardware.join(' · ') : tr('nozzle-rack.no-details')}</Typography>
        </Box>
        <Stack direction="row" spacing={0.5} flexWrap="wrap" justifyContent="flex-end" useFlexGap>
          {state && <Chip size="sm" variant="soft" color={state.color}>{state.label}</Chip>}
          {!slot.onRack && <Chip size="sm" variant="soft" color="primary">{tr('nozzle-rack.on-toolhead')}</Chip>}
        </Stack>
      </Stack>
      {facts.length > 0 && (
        <Stack sx={{ mt: 0.75 }} spacing={0.25}>
          {facts.map((fact) => <Typography key={fact} level="body-xs">{fact}</Typography>)}
        </Stack>
      )}
      {actions.length > 0 && (
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
          {actions.map((action) => (
            <Button key={action.label} size="sm" variant="outlined" color="neutral" sx={{ flexShrink: 0, whiteSpace: 'nowrap' }} disabled={action.disabled} onClick={action.onRequest}>{action.label}</Button>
          ))}
          {reasons.map((reason) => <Typography key={reason} level="body-xs" textColor="text.tertiary">{reason}</Typography>)}
        </Stack>
      )}
    </Sheet>
  )
}

export function NozzleRackDialog({ rack, status, printerModel, canChangeSpools, submitting, onClose, onSubmit }: {
  rack: NozzleRack
  status: PrinterStatus
  /** Stored model string; decides whether a running change can be stopped. */
  printerModel?: string | null
  /**
   * Whether the viewer may load and unload spools, which needs another permission than moving the rack.
   * Stopping a change needs either, so it is offered to everyone who can open this dialog.
   */
  canChangeSpools: boolean
  submitting: boolean
  onClose: () => void
  onSubmit: (command: PrinterCommand) => void
}) {
  const { confirm } = usePromptDialog()
  const { tr } = useTr()
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [spoolAction, setSpoolAction] = useState<'load' | 'unload' | null>(null)

  const hotends = rack.nozzles.filter((slot) => slot.present)
  // A chosen hotend can leave its place while the dialog is open, so fall back to the mounted one.
  const selected = hotends.find((slot) => slotKey(slot) === chosenKey) ?? hotends.find((slot) => !slot.onRack) ?? hotends[0] ?? null
  const selectedKey = selected ? slotKey(selected) : null
  const availability = getNozzleRackControlAvailability(status)
  const controlsDisabled = submitting || !availability.allowed
  const offersSpoolChanges = rack.layout === 'direct' && canChangeSpools
  const inPositionOrder = [...rack.nozzles].sort((left, right) => (left.address ?? left.nozzleId) - (right.address ?? right.nozzleId))
  // Left, then right, as Bambu Studio draws them (`wgtDeviceNozzleSelect.cpp`): nozzle 1 is the left one.
  const onToolheads = rack.nozzles.filter((slot) => !slot.onRack).sort((left, right) => right.nozzleId - left.nozzleId)

  const hotendAction = (label: string, asked: PrinterActionAvailability, onRequest: () => void): HotendAction => {
    const reason = asked.allowed ? null : availabilityReason(asked) ?? null
    // The same sentence is shown for the whole rack below; beside the button it only repeats it.
    const isRackReason = !availability.allowed && reason === availabilityReason(availability)
    return { label, disabled: submitting || !asked.allowed, disabledReason: submitting || isRackReason ? null : reason, onRequest }
  }

  /** Reading the selected hotend again. Bambu Studio warns of a moving rack only when all are re-read. */
  const hotendReread = (() => {
    const address = selected && isRackHotend(selected) ? nozzleRackPosition(selected) : null
    if (address === null) return null
    return hotendAction(tr('nozzle-rack.reread'), getNozzleRackHotendReadAvailability(status, address), () => {
      onSubmit({ type: 'rereadNozzleRackHotend', address })
    })
  })()

  /** Picking up or putting back the selected hotend, when this rack and the hotend's place allow asking. */
  const hotendMove = (() => {
    if (rack.layout !== 'direct' || !selected || selected.address === null) return null
    const address = selected.address
    const action: NozzleRackHotendMove = selected.onRack ? 'pick' : 'place'
    const requestHotendMove = async () => {
      const accepted = await confirm({
        title: tr('nozzle-rack.hotend-move-confirm-title', { hotend: hotendName(selected) }),
        description: `${tr('nozzle-rack.move-confirm-description')} ${tr('nozzle-rack.hotend-move-unconfirmed')}`,
        confirmLabel: action === 'pick' ? tr('nozzle-rack.pick') : tr('nozzle-rack.place'),
        color: 'warning'
      })
      if (accepted) onSubmit({ type: 'moveNozzleRackHotend', action, address })
    }
    return hotendAction(
      action === 'pick' ? tr('nozzle-rack.pick') : tr('nozzle-rack.place'),
      getNozzleRackHotendMoveAvailability(status, action, address),
      () => void requestHotendMove()
    )
  })()

  const raisedRow = rack.layout === 'ab' && !isNozzleRackChanging(rack) ? RAISED_ROWS[rack.position] : undefined
  // A spool change shows its own steps, one of which is the hotend change it needs.
  const changeSteps = isFilamentChangeRunning(status) ? null : nozzleRackChangeSteps(rack)

  // One command stops a spool change and a hotend change alike. The footer offers it for a hotend
  // change only: a spool change has its own Stop in the progress panel.
  const stopChange = () => onSubmit({ type: 'stopAmsFilamentChange' })
  const canStopHotendChange = isDirectRackBusy(status)
    && !isFilamentChangeRunning(status)
    && getStopFilamentChangeAvailability(printerModel, status).allowed

  const requestMove = async (action: RackAction) => {
    const accepted = await confirm({
      title: tr('nozzle-rack.move-confirm-title'),
      description: tr('nozzle-rack.move-confirm-description'),
      confirmLabel: action === 'refreshAll' ? tr('nozzle-rack.reread-hotends') : tr('nozzle-rack.move-confirm-action'),
      color: 'warning'
    })
    if (accepted) onSubmit({ type: 'controlNozzleRack', action })
  }

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '96vw', sm: 520 }, maxWidth: '100%' }}>
        <ModalClose />
        <Stack direction="row" spacing={1} alignItems="center" sx={{ paddingInlineEnd: MODAL_CLOSE_CLEARANCE, mb: 1 }}>
          <Typography level="h4">{tr('nozzle-rack.title')}</Typography>
          {isNozzleRackChanging(rack) && <Chip size="sm" variant="soft" color="primary">{formatNozzleRackActivity(rack)}</Chip>}
        </Stack>
        <ScrollableDialogBody>
          <Stack spacing={1.25}>
            {/* First, because it can ask for something to be done by hand. */}
            <FilamentChangeProgressPanel status={status} printerModel={printerModel} pendingActionLabel={null} onStop={stopChange} onRetry={() => onSubmit({ type: 'retryAmsFilamentChange' })} />
            {rack.layout === 'direct' ? (
              <HotendTiles slots={inPositionOrder} selectedKey={selectedKey} onSelect={setChosenKey} />
            ) : (
              <>
                <Box>
                  <Typography level="title-sm" sx={{ mb: 0.75 }}>{tr('nozzle-rack.on-toolhead')}</Typography>
                  <HotendTiles areToolheads slots={onToolheads} selectedKey={selectedKey} onSelect={setChosenKey} />
                </Box>
                <Box>
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.75 }}>
                    <Typography level="title-sm">{tr('nozzle-rack.in-rack')}</Typography>
                    {raisedRow && <Chip size="sm" variant="soft">{raisedRow.label()}</Chip>}
                  </Stack>
                  <HotendTiles slots={inPositionOrder.filter((slot) => slot.onRack)} selectedKey={selectedKey} onSelect={setChosenKey} />
                </Box>
              </>
            )}
            {selected && <HotendDetails slot={selected} actions={[hotendMove, hotendReread].filter((action) => action !== null)} />}
            {changeSteps && (
              <Sheet variant="soft" sx={{ p: 1.25, borderRadius: 'sm' }}>
                <ProgressStepList {...changeSteps} />
              </Sheet>
            )}
            {!availability.allowed && (
              <Typography level="body-xs" textColor="text.tertiary">{availabilityReason(availability)}</Typography>
            )}
          </Stack>
        </ScrollableDialogBody>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.close')}</Button>
          <Box sx={{ flex: 1 }} />
          {/* Not in the header: on a phone the message that the change was requested covers it there. */}
          {canStopHotendChange && <StopFilamentChangeButton subject="hotend" onStop={stopChange} />}
          <ActionMenuButton
            label={tr('nozzle-rack.actions')}
            ariaLabel={tr('nozzle-rack.actions')}
            variant="outlined"
            color="neutral"
            menuPlacement="top-start"
            menuSx={{ zIndex: (theme) => theme.zIndex.tooltip }}
            disabled={controlsDisabled}
          >
            {offersSpoolChanges && <MenuItem onClick={() => setSpoolAction('load')}>{tr('nozzle-rack.load-spools')}</MenuItem>}
            {offersSpoolChanges && <MenuItem onClick={() => setSpoolAction('unload')}>{tr('nozzle-rack.unload-spools')}</MenuItem>}
            {offersSpoolChanges && <ListDivider />}
            {MOVES[rack.layout].map((move) => (
              <MenuItem key={move.action} disabled={move.action === raisedRow?.action} onClick={() => void requestMove(move.action)}>{move.label()}</MenuItem>
            ))}
            <ListDivider />
            <MenuItem onClick={() => void requestMove('refreshAll')}>{tr('nozzle-rack.reread-hotends')}</MenuItem>
          </ActionMenuButton>
        </DialogActions>
        {spoolAction && (
          <ChangeSpoolsDialog action={spoolAction} status={status} submitting={submitting} onClose={() => setSpoolAction(null)} onCommand={onSubmit} />
        )}
      </ScrollableModalDialog>
    </Modal>
  )
}

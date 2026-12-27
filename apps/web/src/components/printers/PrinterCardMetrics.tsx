/**
 * The printer-card metrics row: temperature readouts (nozzle: single or dual, bed, chamber) plus
 * print-speed, door, and duct chips. Each readout/chip is gated by the card's content settings and
 * live status; temperature, speed, and nozzle-changer readouts deep-link into the matching
 * controls-dialog tab when permitted.
 * Extracted from PrinterCard to keep the card body render-focused.
 */
import { Stack } from '@mui/joy'
import SpeedRoundedIcon from '@mui/icons-material/SpeedRounded'
import AirRoundedIcon from '@mui/icons-material/AirRounded'
import MeetingRoomRoundedIcon from '@mui/icons-material/MeetingRoomRounded'
import SwapVertRoundedIcon from '@mui/icons-material/SwapVertRounded'
import AltRouteRoundedIcon from '@mui/icons-material/AltRouteRounded'
import { summarizeFilamentTrackSwitch, type PrinterCardContentSettings, type PrinterStatus } from '@printstream/shared'
import { DualTempReadout, HeaterThermometerIcon, MetricChip, TempReadout } from './PrinterMetricChips'
import { formatDuctMode, printerNozzles, speedLabel } from '../../lib/printersViewHelpers'
import { formatNozzleSlotHardware, summarizeNozzleRack } from '../../lib/nozzleRackHelpers'
import { filamentTrackSwitchState, formatFilamentTrackSwitchState, type FilamentTrackSwitchState } from '../../lib/filamentTrackSwitchHelpers'
import { tr, useTr } from '../../localization/i18n'

export interface PrinterCardMetricsProps {
  status: PrinterStatus
  contentSettings: PrinterCardContentSettings
  compact?: boolean
  nozzleReadouts: ReturnType<typeof printerNozzles>
  canOpenControls: boolean
  onOpenTemperatureControls: () => void
  onOpenSpeedControls: () => void
  /** Opens the controls dialog on the Nozzles (hotend rack) tab. */
  onOpenNozzleRack: () => void
  /** Opens the controls dialog on the Track switch (FTS) tab. */
  onOpenTrackSwitchControls: () => void
  showChamberTemperature: boolean
  chamberTemperature: number | null
  chamberTarget: number | null
  showDoorStateChip: boolean
  showDuctStateChip: boolean
}

export function PrinterCardMetrics({
  status,
  contentSettings,
  compact,
  nozzleReadouts,
  canOpenControls,
  onOpenTemperatureControls,
  onOpenSpeedControls,
  onOpenNozzleRack,
  onOpenTrackSwitchControls,
  showChamberTemperature,
  chamberTemperature,
  chamberTarget,
  showDoorStateChip,
  showDuctStateChip
}: PrinterCardMetricsProps) {
  const { tr } = useTr()
  return (
    <Stack
      direction="row"
      spacing={{ xs: 0.5, sm: 0.75 }}
      sx={{ flexWrap: 'wrap', alignItems: 'center' }}
    >
      {contentSettings.nozzleTemperatures && nozzleReadouts.length > 1 ? (
        <DualTempReadout
          icon={<HeaterThermometerIcon color="warning" />}
          ariaLabel={tr('printer.metric.nozzle-temperatures')}
          values={nozzleReadouts}
          showTargets={!compact}
          onClick={canOpenControls ? onOpenTemperatureControls : undefined}
        />
      ) : contentSettings.nozzleTemperatures ? (
        <TempReadout
          icon={<HeaterThermometerIcon color="warning" />}
          ariaLabel={tr('printer.metric.nozzle-temperature')}
          current={status.nozzleTemp}
          target={compact ? null : status.nozzleTarget}
          tooltipTarget={status.nozzleTarget}
          onClick={canOpenControls ? onOpenTemperatureControls : undefined}
        />
      ) : null}
      {contentSettings.bedTemperature && (
        <TempReadout
          icon={<HeaterThermometerIcon color="primary" />}
          ariaLabel={tr('printer.metric.bed-temperature')}
          current={status.bedTemp}
          target={compact ? null : status.bedTarget}
          tooltipTarget={status.bedTarget}
          onClick={canOpenControls ? onOpenTemperatureControls : undefined}
        />
      )}
      {contentSettings.chamberTemperature && showChamberTemperature && (
        <TempReadout
          icon={<HeaterThermometerIcon color="success" />}
          ariaLabel={tr('printer.metric.chamber-temperature')}
          current={chamberTemperature}
          target={compact ? null : chamberTarget}
          tooltipTarget={chamberTarget}
          onClick={canOpenControls ? onOpenTemperatureControls : undefined}
        />
      )}
      {contentSettings.printSpeed && status.speedLevel != null && (
        <MetricChip
          icon={<SpeedRoundedIcon fontSize="inherit" />}
          ariaLabel={tr('printer.metric.print-speed')}
          value={speedLabel(status.speedLevel)}
          onClick={canOpenControls ? onOpenSpeedControls : undefined}
        />
      )}
      {showDoorStateChip && (
        <MetricChip
          icon={<MeetingRoomRoundedIcon fontSize="inherit" />}
          ariaLabel={tr('printer.metric.door-state')}
          value={status.doorOpen ? tr('printer.metric.door-open') : tr('printer.metric.door-closed')}
        />
      )}
      {showDuctStateChip && status.ductMode && (
        <MetricChip
          icon={<AirRoundedIcon fontSize="inherit" />}
          ariaLabel={tr('printer.metric.duct-mode')}
          value={ductChipLabel(status.ductMode)}
        />
      )}
      {status.nozzleRack ? (() => {
        const summary = summarizeNozzleRack(status.nozzleRack)
        const mountedLabel = summary.mounted.map(formatNozzleSlotHardware).join(', ')
        const rackLabel = summary.spares.map(formatNozzleSlotHardware).join(', ')
        // Nine hotends would make the tooltip a paragraph; the dialog behind the chip shows them.
        const tooltip = nozzleChangerTooltip(mountedLabel, status.nozzleRack.layout === 'direct' ? '' : rackLabel)
        return (
          <MetricChip
            icon={<SwapVertRoundedIcon fontSize="inherit" />}
            ariaLabel={tr('printer.metric.label-value', { label: tr('printer.metric.hotend-rack'), value: summary.chipLabel })}
            value={summary.chipLabel}
            tooltipTitle={tooltip}
            onClick={canOpenControls ? onOpenNozzleRack : undefined}
          />
        )
      })() : null}
      {/* Only once the module is actually FITTED. The parser reports a switch object whenever the
          printer mentions `device.fila_switch`, even with the installed bit clear, and a permanent
          "Track switch not fitted" chip is noise on a machine that never had one. */}
      {status.filamentTrackSwitch?.installed === true ? (() => {
        const summary = summarizeFilamentTrackSwitch(status)
        if (!summary) return null
        const state = filamentTrackSwitchState(summary)
        return (
          <MetricChip
            icon={<AltRouteRoundedIcon fontSize="inherit" />}
            ariaLabel={tr('printer.metric.label-value', { label: tr('printer.metric.track-switch'), value: formatFilamentTrackSwitchState(summary) })}
            value={TRACK_SWITCH_CHIP_LABELS[state]()}
            tooltipTitle={tr('printer.metric.track-switch-tooltip')}
            onClick={canOpenControls ? onOpenTrackSwitchControls : undefined}
          />
        )
      })() : null}
    </Stack>
  )
}

/** The chip text per state: one phrase each, so a language can order "track switch" and the state. */
const TRACK_SWITCH_CHIP_LABELS: Record<FilamentTrackSwitchState, () => string> = {
  calibrating: () => tr('printer.metric.track-switch-calibrating'),
  'not-fitted': () => tr('printer.metric.track-switch-not-fitted'),
  'not-set-up': () => tr('printer.metric.track-switch-not-set-up'),
  ready: () => tr('printer.metric.track-switch-ready')
}

/** The duct chip text per air duct mode, one phrase each rather than "Duct" plus the mode. */
const DUCT_CHIP_LABELS: Record<NonNullable<PrinterStatus['ductMode']>, () => string> = {
  cooling: () => tr('printer.metric.duct-cooling'),
  heating: () => tr('printer.metric.duct-heating'),
  laser: () => tr('printer.metric.duct-laser')
}

/**
 * The duct chip text for `mode`. A mode newer firmware reports that this build does not know falls
 * back to the duct-mode label and the mode's own name rather than failing the card.
 */
function ductChipLabel(mode: NonNullable<PrinterStatus['ductMode']>): string {
  const label = DUCT_CHIP_LABELS[mode]
  return label ? label() : tr('printer.metric.label-value', { label: tr('printer.metric.duct-mode'), value: formatDuctMode(mode) })
}

/**
 * The nozzle-changer chip's tooltip: the mounted and parked hotends, either or both, falling back
 * to the module's name when the rack reports neither.
 */
function nozzleChangerTooltip(mountedLabel: string, rackLabel: string): string {
  if (mountedLabel && rackLabel) return tr('printer.metric.hotend-rack-loaded-and-rack', { loaded: mountedLabel, rack: rackLabel })
  if (mountedLabel) return tr('printer.metric.hotend-rack-loaded', { loaded: mountedLabel })
  if (rackLabel) return tr('printer.metric.hotend-rack-rack', { rack: rackLabel })
  return tr('printer.metric.hotend-rack')
}

/**
 * Shared "Print settings" field group used by the Print dialog and the print-queue's
 * Add/Edit dialog so the two surfaces stay identical. Renders the start-of-print
 * calibration and send toggles (timelapse, bed leveling, flow dynamics, nozzle offset,
 * and external-spool change assist) as labelled selects.
 *
 * `capabilities` gates which rows render to what a chosen printer supports; omit it
 * (the queue's "any eligible printer" case has no single printer) to show the full set.
 */
import { Box, FormControl, FormLabel, Option, Select, Tooltip, Typography } from '@mui/joy'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import type { PrintNozzleOffsetCalibrationMode, PrintOnOffAutoMode, PrintTimelapseStorage } from '@printstream/shared'
import { useTr } from '../../localization/i18n'

const printOptionFieldSx = {
  display: 'grid',
  gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) minmax(7.5rem, 8.25rem)' },
  alignItems: 'center',
  gap: 0.75,
  minWidth: 0,
  width: '100%'
} as const

const printOptionSelectSx = {
  minWidth: 0,
  width: { xs: '100%', sm: '8.25rem' },
  maxWidth: '100%',
  justifySelf: { xs: 'stretch', sm: 'end' }
} as const

export function PrintOptionLabel({ label, tooltip }: { label: string; tooltip?: string }) {
  return (
    <FormLabel sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <Box component="span" sx={{ minWidth: 0 }}>{label}</Box>
        {tooltip ? (
          <Tooltip title={tooltip} variant="soft" size="sm">
            <Box
              component="span"
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                color: 'text.tertiary',
                cursor: 'help',
                flexShrink: 0,
                '& svg': { fontSize: 18 }
              }}
            >
              <InfoOutlinedIcon />
            </Box>
          </Tooltip>
        ) : null}
      </Box>
    </FormLabel>
  )
}

/** Which rows to render, and whether bed-level / flow support an "Auto" mode. */
export interface PrintStartOptionsCapabilities {
  timelapse: boolean
  internalTimelapseStorage: boolean
  externalFilamentChangeAssist: boolean
  bedLevel: boolean
  bedLevelAuto: boolean
  flowCalibration: boolean
  flowCalibrationAuto: boolean
  nozzleOffsetCalibration: boolean
}

const ALL_CAPABILITIES: PrintStartOptionsCapabilities = {
  timelapse: true,
  bedLevel: true,
  bedLevelAuto: true,
  flowCalibration: true,
  flowCalibrationAuto: true,
  nozzleOffsetCalibration: true,
  internalTimelapseStorage: true,
  externalFilamentChangeAssist: true
}

export interface PrintStartOptionsFieldsProps {
  timelapse: boolean
  onTimelapseChange: (value: boolean) => void
  /**
   * Why the printer would record nothing of this plate, from the sliced file. The option is then
   * shown off and locked; the caller sends it off too (`timelapseUnavailableReason`).
   */
  timelapseUnavailableReason?: string | null
  timelapseStorage: PrintTimelapseStorage
  onTimelapseStorageChange: (value: PrintTimelapseStorage) => void
  externalFilamentChangeAssist: boolean
  onExternalFilamentChangeAssistChange: (value: boolean) => void
  /** Show external-spool assist only when one external spool needs a mid-print material change. */
  needsExternalSpoolChangeAssist: boolean
  bedLevel: PrintOnOffAutoMode
  onBedLevelChange: (value: PrintOnOffAutoMode) => void
  flowCalibration: PrintOnOffAutoMode
  onFlowCalibrationChange: (value: PrintOnOffAutoMode) => void
  nozzleOffsetCalibration: PrintNozzleOffsetCalibrationMode
  onNozzleOffsetCalibrationChange: (value: PrintNozzleOffsetCalibrationMode) => void
  /** Gate rows + Auto options to a printer's support; omit to show the full set. */
  capabilities?: PrintStartOptionsCapabilities | null
}

export function PrintStartOptionsFields({
  timelapse,
  onTimelapseChange,
  timelapseUnavailableReason = null,
  timelapseStorage,
  onTimelapseStorageChange,
  externalFilamentChangeAssist,
  onExternalFilamentChangeAssistChange,
  needsExternalSpoolChangeAssist,
  bedLevel,
  onBedLevelChange,
  flowCalibration,
  onFlowCalibrationChange,
  nozzleOffsetCalibration,
  onNozzleOffsetCalibrationChange,
  capabilities
}: PrintStartOptionsFieldsProps) {
  const { tr } = useTr()
  const caps = capabilities ?? ALL_CAPABILITIES
  const recordsTimelapse = timelapse && !timelapseUnavailableReason
  const off = tr('library.print.option-off')
  const on = tr('library.print.option-on')
  const auto = tr('library.print.option-auto')
  return (
    <Box sx={{ minWidth: 0, width: '100%', display: 'grid', gap: 1 }}>
      {caps.timelapse && (
        <FormControl sx={printOptionFieldSx}>
          <PrintOptionLabel label={tr('library.print.timelapse')} />
          <Select<'off' | 'on'>
            value={recordsTimelapse ? 'on' : 'off'}
            disabled={Boolean(timelapseUnavailableReason)}
            onChange={(_event, value) => value && onTimelapseChange(value === 'on')}
            size="sm"
            sx={printOptionSelectSx}
          >
            <Option value="off">{off}</Option>
            <Option value="on">{on}</Option>
          </Select>
        </FormControl>
      )}
      {caps.timelapse && timelapseUnavailableReason && (
        <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: -0.5 }}>{timelapseUnavailableReason}</Typography>
      )}
      {caps.timelapse && caps.internalTimelapseStorage && recordsTimelapse && (
        <FormControl sx={printOptionFieldSx}>
          <PrintOptionLabel label={tr('library.print.timelapse-storage')} />
          <Select<PrintTimelapseStorage>
            value={timelapseStorage}
            onChange={(_event, value) => value && onTimelapseStorageChange(value)}
            size="sm"
            sx={printOptionSelectSx}
          >
            <Option value="external">{tr('library.print.storage-memory-card')}</Option>
            <Option value="internal">{tr('library.print.storage-built-in')}</Option>
          </Select>
        </FormControl>
      )}
      {caps.externalFilamentChangeAssist && needsExternalSpoolChangeAssist && (
        <FormControl sx={printOptionFieldSx}>
          <PrintOptionLabel label={tr('library.print.external-spool-assist')} tooltip={tr('library.print.external-spool-assist-help')} />
          <Select<'off' | 'on'>
            value={externalFilamentChangeAssist ? 'on' : 'off'}
            onChange={(_event, value) => value && onExternalFilamentChangeAssistChange(value === 'on')}
            size="sm"
            sx={printOptionSelectSx}
          >
            <Option value="off">{off}</Option>
            <Option value="on">{on}</Option>
          </Select>
        </FormControl>
      )}
      {caps.bedLevel && (
        <FormControl sx={printOptionFieldSx}>
          <PrintOptionLabel label={tr('library.print.bed-leveling')} tooltip={tr('library.print.bed-leveling-help')} />
          <Select<PrintOnOffAutoMode>
            value={bedLevel}
            onChange={(_event, value) => value && onBedLevelChange(value)}
            size="sm"
            sx={printOptionSelectSx}
          >
            <Option value="off">{off}</Option>
            <Option value="on">{on}</Option>
            {caps.bedLevelAuto && <Option value="auto">{auto}</Option>}
          </Select>
        </FormControl>
      )}
      {caps.flowCalibration && (
        <FormControl sx={printOptionFieldSx}>
          <PrintOptionLabel label={tr('library.print.flow-calibration')} tooltip={tr('library.print.flow-calibration-help')} />
          <Select<PrintOnOffAutoMode>
            value={flowCalibration}
            onChange={(_event, value) => value && onFlowCalibrationChange(value)}
            size="sm"
            sx={printOptionSelectSx}
          >
            <Option value="off">{off}</Option>
            <Option value="on">{on}</Option>
            {caps.flowCalibrationAuto && <Option value="auto">{auto}</Option>}
          </Select>
        </FormControl>
      )}
      {caps.nozzleOffsetCalibration && (
        <FormControl sx={printOptionFieldSx}>
          <PrintOptionLabel label={tr('library.print.nozzle-offset-calibration')} tooltip={tr('library.print.nozzle-offset-calibration-help')} />
          <Select<PrintNozzleOffsetCalibrationMode>
            value={nozzleOffsetCalibration}
            onChange={(_event, value) => value && onNozzleOffsetCalibrationChange(value)}
            size="sm"
            sx={printOptionSelectSx}
          >
            <Option value="off">{off}</Option>
            <Option value="on">{on}</Option>
            <Option value="auto">{auto}</Option>
          </Select>
        </FormControl>
      )}
    </Box>
  )
}

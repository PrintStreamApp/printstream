/**
 * The conditional status chips that trail the printer name in the card header: current stage,
 * pending-dispatch state, HMS error alerts, and the connection-issue warning. Each chip is gated
 * on live status, so the row is empty for an idle, healthy, connected printer. They render before
 * the static PrinterCardHardwareChips so live state reads first. Extracted from PrinterCard to
 * keep the card body render-focused.
 */
import { Chip, Tooltip } from '@mui/joy'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import type { PrinterModel, PrinterStatus } from '@printstream/shared'
import { PrinterErrorChip } from './PrinterErrorChip'
import { formatStageLabel } from '../../lib/printersViewHelpers'
import { stageLabelColor } from '../printerJobProgressTone'
import { useTr } from '../../localization/i18n'

export interface PrinterCardStatusChipsProps {
  status: PrinterStatus | undefined
  isIdleLikeStage: boolean
  showPendingDispatchSummary: boolean
  hasActiveJob: boolean
  pendingStartWarning: boolean
  isOnline: boolean
  /** Whether the active view shows HMS health alerts (the per-card "HMS errors" toggle). */
  showHmsErrors: boolean
  printerModel: PrinterModel
  printerSerial: string
}

export function PrinterCardStatusChips({
  status,
  isIdleLikeStage,
  showPendingDispatchSummary,
  hasActiveJob,
  pendingStartWarning,
  isOnline,
  showHmsErrors,
  printerModel,
  printerSerial
}: PrinterCardStatusChipsProps) {
  const { tr } = useTr()
  const hmsCount = status?.hmsErrors?.length ?? 0
  return (
    <>
      {!isIdleLikeStage && (
        <Chip
          size="sm"
          variant="soft"
          color={stageLabelColor(status)}
          sx={{ flexShrink: 0 }}
        >
          {formatStageLabel(status)}
        </Chip>
      )}
      {showPendingDispatchSummary && hasActiveJob && (
        <Chip
          size="sm"
          variant="soft"
          color={pendingStartWarning ? 'warning' : 'success'}
          sx={{ flexShrink: 0 }}
        >
          {pendingStartWarning ? tr('printer.dispatch.start-delayed') : tr('printer.dispatch.waiting-to-start')}
        </Chip>
      )}
      {isOnline && showHmsErrors && status?.hmsErrors && status.hmsErrors.length > 0 && (
        <PrinterErrorChip
          chipLabel={hmsCount > 1 ? tr('printer.hms.chip-count', { count: hmsCount }) : tr('printer.hms.chip')}
          menuTitle={tr('printer.hms.alert-count', { count: hmsCount })}
          errors={status.hmsErrors}
          printerModel={printerModel}
          printerSerial={printerSerial}
        />
      )}
      {/*
        A connection probe only flags a problem when the printer is NOT successfully
        streaming telemetry: a live, online printer (e.g. mid-print) is proof the LAN
        link works, so we never show this then, it would be a false positive. Surface
        it only while the printer is offline, where it explains *why* it isn't connecting.
      */}
      {!isOnline && status?.connectionWarnings && status.connectionWarnings.length > 0 && (
        <Tooltip
          variant="soft"
          size="sm"
          title={status.connectionWarnings.map((warning) => warning.message).join(' ')}
        >
          <Chip
            size="sm"
            variant="soft"
            color="warning"
            startDecorator={<WarningAmberRoundedIcon />}
            sx={{ flexShrink: 0 }}
          >
            {tr('printer.connection.issue')}
          </Chip>
        </Tooltip>
      )}
    </>
  )
}

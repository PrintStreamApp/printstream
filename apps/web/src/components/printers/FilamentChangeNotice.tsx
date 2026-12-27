/**
 * The line a printer card shows while a spool load or unload needs someone at the printer: what to do
 * by hand, or that the change got stuck, with a retry. A change that runs by itself shows nothing.
 */
import { Alert, Button } from '@mui/joy'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { filamentHandPrompt, getRetryAmsFilamentChangeAvailability, isKnownIdleStage, type PrinterStatus } from '@printstream/shared'
import { trText, useTr } from '../../localization/i18n'

export function FilamentChangeNotice({ status, submitting, onRetry }: {
  status: PrinterStatus | undefined
  submitting: boolean
  /** Leave out where the viewer may not control the printer. */
  onRetry?: () => void
}) {
  const { tr } = useTr()
  // During a print the job's own error and recovery actions cover this.
  if (!status || !isKnownIdleStage(status.stage)) return null
  const isStuck = status.filamentChange.failed === true && getRetryAmsFilamentChangeAvailability(status).allowed
  const handPrompt = filamentHandPrompt(status)
  if (!isStuck && !handPrompt) return null

  return (
    <Alert
      size="sm"
      color="warning"
      variant="soft"
      startDecorator={<WarningAmberRoundedIcon />}
      endDecorator={isStuck && onRetry && <Button size="sm" color="warning" disabled={submitting} onClick={onRetry}>{tr('common.retry')}</Button>}
    >
      {handPrompt ? trText(handPrompt) : tr('filament.change.stuck')}
    </Alert>
  )
}

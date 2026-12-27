/**
 * Inline panel that surfaces live filament-change progress on a printer card:
 * a one-line summary (live step label, stage fallback, or a pending-action
 * placeholder) plus the ordered step list with done/active/pending state.
 *
 * Presentational apart from one action: when the caller passes `onStop`, a load or unload that runs
 * outside a print can be stopped from here, behind a confirmation, as in BambuStudio.
 */
import { Alert, Button, Chip, Sheet, Stack, Typography } from '@mui/joy'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import {
  filamentChangeSlots,
  filamentChangeStepText,
  filamentHandPrompt,
  getRetryAmsFilamentChangeAvailability,
  getStopFilamentChangeAvailability,
  isFilamentChangeFinishing,
  isFilamentChangeRunning,
  isPrinterActiveJobStage,
  type FilamentChangeSlot,
  type PrinterStatus
} from '@printstream/shared'
import { formatSecondaryStageLabel } from '../../lib/printerProgressSummary'
import { tr, trText, useTr } from '../../localization/i18n'
import { usePromptDialog } from '../PromptDialogProvider'

/**
 * The Stop button with its confirmation. Its own component so the prompt is only needed where the
 * button is shown: the panel also renders on surfaces that offer no stop.
 */
export function StopFilamentChangeButton({ onStop, subject = 'filament' }: {
  onStop: () => void
  /** What is being stopped, which words the confirmation: a spool change, or a hotend change. */
  subject?: 'filament' | 'hotend'
}) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const requestStop = async () => {
    const accepted = await confirm({
      title: subject === 'hotend' ? tr('nozzle-rack.stop-confirm-title') : tr('filament.change.stop-confirm-title'),
      description: subject === 'hotend' ? tr('nozzle-rack.stop-confirm-description') : tr('filament.change.stop-confirm-description'),
      confirmLabel: tr('filament.change.stop'),
      color: 'warning'
    })
    if (accepted) onStop()
  }
  return <Button size="sm" variant="outlined" color="neutral" onClick={() => void requestStop()}>{tr('filament.change.stop')}</Button>
}

function stepState(index: number, currentStepIndex: number | null): 'done' | 'active' | 'pending' {
  if (currentStepIndex === null || index > currentStepIndex) return 'pending'
  return index < currentStepIndex ? 'done' : 'active'
}

/** The numbered steps of something the printer is doing, each done, under way or still to come. */
export function ProgressStepList({ steps, currentStepIndex }: {
  steps: readonly string[]
  /** Null while the printer has not said which step it is at, which leaves all of them to come. */
  currentStepIndex: number | null
}) {
  return (
    <Stack spacing={0.75}>
      {steps.map((step, index) => {
        const state = stepState(index, currentStepIndex)
        return (
          <Stack key={`${step}-${index}`} direction="row" spacing={1} alignItems="center">
            <Chip
              size="sm"
              color={state === 'done' ? 'success' : state === 'active' ? 'primary' : 'neutral'}
              variant={state === 'pending' ? 'outlined' : 'soft'}
            >
              {index + 1}
            </Chip>
            <Typography
              level="body-sm"
              textColor={state === 'pending' ? 'text.tertiary' : 'text.primary'}
              fontWeight={state === 'active' ? 'lg' : 'md'}
            >
              {step}
            </Typography>
          </Stack>
        )
      })}
    </Stack>
  )
}

/** A step's name; one this version does not know is shown as the printer's label. */
function stepName(label: string): string {
  const known = filamentChangeStepText(label)
  return known ? trText(known) : label
}

/** What is being loaded or unloaded, as far as the printer names it. */
function progressTitle(slots: readonly FilamentChangeSlot[], direction: 'load' | 'unload' | undefined): string {
  const [only] = slots
  if (!only || !direction) return tr('filament.change.progress-title')
  const isLoad = direction === 'load'

  if (slots.length === 1) {
    const slot = trText(only.label)
    return isLoad ? tr('filament.change.loading-slot', { slot }) : tr('filament.change.unloading-slot', { slot })
  }
  const place = { index: slots.findIndex((entry) => entry.state !== 'done') + 1 || slots.length, total: slots.length }
  return isLoad ? tr('filament.change.loading-several', place) : tr('filament.change.unloading-several', place)
}

const SLOT_STATE_COLOR = { done: 'success', active: 'primary', pending: 'neutral' } as const

/** The slots of a change that covers several, each done, under way or still to come. */
function ChangingSlotStrip({ slots }: { slots: readonly FilamentChangeSlot[] }) {
  return (
    <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
      {slots.map(({ slot, label, state }) => (
        <Chip
          key={`${slot.amsId}:${slot.slotId}`}
          size="sm"
          color={SLOT_STATE_COLOR[state]}
          variant={state === 'pending' ? 'outlined' : 'soft'}
          startDecorator={state === 'done' ? <CheckRoundedIcon /> : undefined}
        >
          {trText(label)}
        </Chip>
      ))}
    </Stack>
  )
}

export function FilamentChangeProgressPanel({
  status,
  printerModel,
  pendingActionLabel,
  onStop,
  onRetry
}: {
  status: PrinterStatus | undefined
  /** Stored model string: Stop is offered only where the printer or its model can stop a change. */
  printerModel?: string | null
  pendingActionLabel: string | null
  /** Sends the stop command. Leave out where the viewer may not control the printer. */
  onStop?: () => void
  /** Asks the printer to try a stuck change again. Leave out where the viewer may not control it. */
  onRetry?: () => void
}) {
  const { tr } = useTr()
  const filamentChange = status?.filamentChange
  const canUseStageFallback = status != null && (status.stage === 'paused' || isPrinterActiveJobStage(status.stage))
  const liveLabel = filamentChange?.currentStepLabel ? stepName(filamentChange.currentStepLabel) : (canUseStageFallback ? formatSecondaryStageLabel(status) : null)
  const finishingLabel = isFilamentChangeFinishing(status) ? tr('filament.change.finishing') : null
  const summary = liveLabel ?? finishingLabel ?? (pendingActionLabel ? tr('filament.change.requested-waiting', { action: pendingActionLabel }) : null)
  // A real printer keeps the steps of its last change after it ended.
  const isUnderWay = isFilamentChangeRunning(status) || filamentChange?.failed === true
  const steps = isUnderWay ? (filamentChange?.steps ?? []).map(stepName) : []
  const slots = filamentChangeSlots(status)
  const handPrompt = filamentHandPrompt(status)
  const currentStepIndex = filamentChange?.currentStepIndex ?? null
  if (!summary && steps.length === 0) return null

  const canRetry = onRetry != null && filamentChange?.failed === true && getRetryAmsFilamentChangeAvailability(status).allowed
  const canStop = onStop != null && getStopFilamentChangeAvailability(printerModel, status).allowed

  return (
    <Sheet variant="soft" sx={{ p: 1.25, borderRadius: 'sm', display: 'grid', gap: 1 }}>
      <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
        <Typography level="title-sm">{progressTitle(slots, filamentChange?.direction)}</Typography>
        <Stack direction="row" spacing={1}>
          {canRetry && <Button size="sm" variant="solid" onClick={onRetry}>{tr('common.retry')}</Button>}
          {canStop && onStop && <StopFilamentChangeButton onStop={onStop} />}
        </Stack>
      </Stack>
      {slots.length > 1 && <ChangingSlotStrip slots={slots} />}
      {(handPrompt || summary) && (
        <Alert size="sm" color={handPrompt ? 'warning' : 'primary'} variant="soft" startDecorator={<InfoOutlinedIcon />}>
          {handPrompt ? trText(handPrompt) : summary}
        </Alert>
      )}
      {steps.length > 0 && <ProgressStepList steps={steps} currentStepIndex={currentStepIndex} />}
    </Sheet>
  )
}

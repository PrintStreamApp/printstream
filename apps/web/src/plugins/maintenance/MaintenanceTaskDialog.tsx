/**
 * Adjust one maintenance task: retime its intervals, switch it off, or (for a
 * user-defined task) rename and delete it.
 *
 * Each interval is an optional number with its own "track this" switch, because
 * the three states the wire distinguishes, inherit, set to a value, cleared,
 * cannot be expressed by an empty text field alone. Clearing every interval is
 * allowed and means the task only ever comes due if the printer asks for it.
 *
 * Catalog tasks keep their wording: the title and lubricant fields appear only
 * for custom tasks, so the same job cannot read differently on two printers.
 */
import {
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  Input,
  Option,
  Select,
  Stack,
  Switch,
  Typography
} from '@mui/joy'
import { useMemo, useState } from 'react'
import type { MaintenanceLubricant, MaintenanceTaskDto, MaintenanceTaskPatchRequest } from '@printstream/shared'
import { DialogSection } from '../../components/DialogSection'
import { FormDialog } from '../../components/FormDialog'
import { formatDayIntervalInline, formatPrintHourIntervalInline } from './maintenancePresentation'
import { parseIntervalInput, wholeIntervalError } from './maintenanceIntervalInput'
import { useTr } from '../../localization/i18n'

interface IntervalFieldState {
  enabled: boolean
  value: string
}

function toFieldState(value: number | null): IntervalFieldState {
  return { enabled: value != null, value: value != null ? String(value) : '' }
}

/**
 * Turn a field back into the wire value: `null` when switched off (an explicit
 * clear), `undefined` when unchanged, else the number.
 */
function toPatchValue(field: IntervalFieldState, original: number | null): number | null | undefined {
  if (!field.enabled) return original == null ? undefined : null
  const parsed = parseIntervalInput(field.value)
  if (parsed === null) return undefined
  return parsed === original ? undefined : parsed
}

interface MaintenanceTaskDialogProps {
  task: MaintenanceTaskDto
  busy: boolean
  error: string | null
  onClose: () => void
  onSave: (patch: MaintenanceTaskPatchRequest) => void
  onReset: () => void
  onDelete: () => void
}

export function MaintenanceTaskDialog({ task, busy, error, onClose, onSave, onReset, onDelete }: MaintenanceTaskDialogProps) {
  const { tr } = useTr()
  const [days, setDays] = useState(() => toFieldState(task.intervals.days))
  const [printHours, setPrintHours] = useState(() => toFieldState(task.intervals.printHours))
  const [filamentKilograms, setFilamentKilograms] = useState(() => toFieldState(task.intervals.filamentKilograms))
  const [disabled, setDisabled] = useState(task.disabled)
  const [title, setTitle] = useState(task.title)
  const [lubricant, setLubricant] = useState<MaintenanceLubricant>(task.lubricant)

  const isCustom = task.source === 'custom'
  const recommended = useMemo(() => {
    if (isCustom) return null
    const parts: string[] = []
    const { days: catalogDays, printHours: catalogHours, filamentKilograms: catalogKilograms } = task.catalogIntervals
    if (catalogDays != null) parts.push(formatDayIntervalInline(catalogDays))
    if (catalogHours != null) parts.push(formatPrintHourIntervalInline(catalogHours))
    if (catalogKilograms != null) parts.push(tr('maintenance.interval.every-kilograms-inline', { count: catalogKilograms, kilograms: catalogKilograms }))
    return parts.length > 0
      ? parts.reduce((joined, part) => tr('maintenance.interval.either', { first: joined, second: part }))
      : null
  }, [isCustom, task.catalogIntervals, tr])

  // A measure that is switched off is cleared whatever its box holds, so it cannot be in error.
  const daysError = days.enabled ? wholeIntervalError(days.value) : null
  const printHoursError = printHours.enabled ? wholeIntervalError(printHours.value) : null

  const handleSubmit = () => {
    onSave({
      intervalDays: toPatchValue(days, task.intervals.days),
      intervalPrintHours: toPatchValue(printHours, task.intervals.printHours),
      intervalFilamentKilograms: toPatchValue(filamentKilograms, task.intervals.filamentKilograms),
      ...(disabled !== task.disabled ? { disabled } : {}),
      ...(isCustom && title.trim() && title !== task.title ? { title: title.trim() } : {}),
      ...(isCustom && lubricant !== task.lubricant ? { lubricant } : {})
    })
  }

  return (
    <FormDialog
      onClose={onClose}
      busy={busy}
      title={task.title}
      description={recommended ? tr('maintenance.dialog.recommended', { intervals: recommended }) : undefined}
      error={error}
      submitLabel={tr('common.save')}
      onSubmit={handleSubmit}
      submitDisabled={daysError !== null || printHoursError !== null}
    >
      <Stack spacing={2}>
        {isCustom && (
          <DialogSection title={tr('maintenance.add.section-task')}>
            <Stack spacing={1.5}>
              <FormControl>
                <FormLabel>{tr('maintenance.add.name')}</FormLabel>
                <Input value={title} onChange={(event) => setTitle(event.target.value)} disabled={busy} />
              </FormControl>
              <FormControl>
                <FormLabel>{tr('maintenance.add.lubricant')}</FormLabel>
                <Select
                  value={lubricant}
                  onChange={(_event, value) => {
                    // Joy fires onChange(null) on some interactions; a null is never a user pick.
                    if (value) setLubricant(value)
                  }}
                  disabled={busy}
                >
                  <Option value="none">{tr('maintenance.lubricant.none')}</Option>
                  <Option value="oil">{tr('maintenance.lubricant.oil')}</Option>
                  <Option value="grease">{tr('maintenance.lubricant.grease')}</Option>
                </Select>
              </FormControl>
            </Stack>
          </DialogSection>
        )}

        <DialogSection
          title={tr('maintenance.add.section-remind')}
          description={tr('maintenance.dialog.remind-description')}
        >
          <Stack spacing={1.5}>
            <IntervalField
              label={tr('maintenance.add.every-days')}
              helper={tr('maintenance.dialog.days-helper')}
              field={days}
              step={1}
              error={daysError}
              onChange={setDays}
              disabled={busy}
            />
            <IntervalField
              label={tr('maintenance.add.every-print-hours')}
              helper={tr('maintenance.dialog.print-hours-helper')}
              field={printHours}
              step={1}
              error={printHoursError}
              onChange={setPrintHours}
              disabled={busy}
            />
            <IntervalField
              label={tr('maintenance.add.every-kilograms')}
              helper={tr('maintenance.dialog.kilograms-helper')}
              field={filamentKilograms}
              step="any"
              onChange={setFilamentKilograms}
              disabled={busy}
            />
          </Stack>
        </DialogSection>

        <DialogSection title={tr('maintenance.dialog.section-visibility')}>
          <FormControl orientation="horizontal" sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <FormLabel>{tr('maintenance.dialog.track')}</FormLabel>
              <FormHelperText sx={{ mt: 0 }}>
                {tr('maintenance.dialog.track-helper')}
              </FormHelperText>
            </div>
            <Switch checked={!disabled} onChange={(event) => setDisabled(!event.target.checked)} disabled={busy} />
          </FormControl>
        </DialogSection>

        <Stack direction="row" spacing={1} justifyContent="flex-start">
          {isCustom ? (
            <Button size="sm" variant="plain" color="danger" onClick={onDelete} disabled={busy}>
              {tr('maintenance.dialog.delete')}
            </Button>
          ) : (
            task.customized && (
              <Button size="sm" variant="plain" color="neutral" onClick={onReset} disabled={busy}>
                {tr('maintenance.dialog.reset')}
              </Button>
            )
          )}
        </Stack>
      </Stack>
    </FormDialog>
  )
}

function IntervalField({
  label,
  helper,
  field,
  step,
  error = null,
  onChange,
  disabled
}: {
  label: string
  helper: string
  field: IntervalFieldState
  /** 1 for a measure that takes whole numbers only, `any` for one that may be fractional. */
  step: 1 | 'any'
  /** Why the value cannot be saved; shown in place of the helper text. */
  error?: string | null
  onChange: (next: IntervalFieldState) => void
  disabled: boolean
}) {
  return (
    <FormControl error={error !== null}>
      <Stack direction="row" spacing={1} alignItems="center">
        {/* Its own color, or the switch would turn red along with the input. */}
        <Switch
          color={field.enabled ? 'primary' : 'neutral'}
          checked={field.enabled}
          onChange={(event) => onChange({ ...field, enabled: event.target.checked })}
          disabled={disabled}
        />
        <Stack sx={{ flex: 1, minWidth: 0 }}>
          <FormLabel sx={{ mb: 0.5 }}>{label}</FormLabel>
          <Input
            type="number"
            slotProps={{ input: { min: 1, step } }}
            value={field.value}
            onChange={(event) => onChange({ ...field, value: event.target.value })}
            disabled={disabled || !field.enabled}
            size="sm"
          />
          {error !== null
            ? <FormHelperText>{error}</FormHelperText>
            : <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>{helper}</Typography>}
        </Stack>
      </Stack>
    </FormControl>
  )
}

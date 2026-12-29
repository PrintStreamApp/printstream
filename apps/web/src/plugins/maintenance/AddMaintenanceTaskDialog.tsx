/**
 * Add a maintenance task the catalog does not cover.
 *
 * This is the escape hatch that keeps a printer usable before its model reaches
 * the catalog, a machine released after this build falls back to the generic
 * schedule, and anything specific to it gets added here rather than waiting for
 * an update. It also covers a shop's own routines, which Bambu will never
 * publish.
 */
import { FormControl, FormHelperText, FormLabel, Input, Option, Select, Stack } from '@mui/joy'
import { useState } from 'react'
import type { MaintenanceCustomTaskRequest, MaintenanceLubricant } from '@printstream/shared'
import { FieldHelperText } from '../../components/HelperText'
import { DialogSection } from '../../components/DialogSection'
import { FormDialog } from '../../components/FormDialog'
import { useTr } from '../../localization/i18n'
import { parseIntervalInput, wholeIntervalError } from './maintenanceIntervalInput'

interface AddMaintenanceTaskDialogProps {
  busy: boolean
  error: string | null
  onClose: () => void
  onCreate: (request: MaintenanceCustomTaskRequest) => void
}

export function AddMaintenanceTaskDialog({ busy, error, onClose, onCreate }: AddMaintenanceTaskDialogProps) {
  const { tr } = useTr()
  const [title, setTitle] = useState('')
  const [lubricant, setLubricant] = useState<MaintenanceLubricant>('none')
  const [days, setDays] = useState('90')
  const [printHours, setPrintHours] = useState('')
  const [filamentKilograms, setFilamentKilograms] = useState('')

  const daysError = wholeIntervalError(days)
  const printHoursError = wholeIntervalError(printHours)

  const handleSubmit = () => {
    onCreate({
      title: title.trim(),
      lubricant,
      intervalDays: parseIntervalInput(days),
      intervalPrintHours: parseIntervalInput(printHours),
      intervalFilamentKilograms: parseIntervalInput(filamentKilograms)
    })
  }

  return (
    <FormDialog
      onClose={onClose}
      busy={busy}
      title={tr('maintenance.add.title')}
      description={tr('maintenance.add.description')}
      error={error}
      submitLabel={tr('maintenance.add.submit')}
      onSubmit={handleSubmit}
      submitDisabled={title.trim().length === 0 || daysError !== null || printHoursError !== null}
    >
      <Stack spacing={2}>
        <DialogSection title={tr('maintenance.add.section-task')}>
          <Stack spacing={1.5}>
            <FormControl required>
              <FormLabel>{tr('maintenance.add.name')}</FormLabel>
              <Input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={tr('maintenance.add.name-placeholder')}
                disabled={busy}
                autoFocus
              />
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

        <DialogSection title={tr('maintenance.add.section-remind')} description={tr('maintenance.add.section-remind-description')}>
          <Stack spacing={1.5}>
            <FormControl error={daysError !== null}>
              <FormLabel>{tr('maintenance.add.every-days')}</FormLabel>
              <Input type="number" size="sm" slotProps={{ input: { min: 1, step: 1 } }} value={days} onChange={(event) => setDays(event.target.value)} disabled={busy} />
              {daysError && <FormHelperText>{daysError}</FormHelperText>}
            </FormControl>
            <FormControl error={printHoursError !== null}>
              <FormLabel>{tr('maintenance.add.every-print-hours')}</FormLabel>
              <Input type="number" size="sm" slotProps={{ input: { min: 1, step: 1 } }} value={printHours} onChange={(event) => setPrintHours(event.target.value)} disabled={busy} />
              {printHoursError && <FormHelperText>{printHoursError}</FormHelperText>}
            </FormControl>
            <FormControl>
              <FormLabel>{tr('maintenance.add.every-kilograms')}</FormLabel>
              <Input type="number" size="sm" slotProps={{ input: { min: 1, step: 'any' } }} value={filamentKilograms} onChange={(event) => setFilamentKilograms(event.target.value)} disabled={busy} />
              <FieldHelperText>{tr('maintenance.add.roll-hint')}</FieldHelperText>
            </FormControl>
          </Stack>
        </DialogSection>
      </Stack>
    </FormDialog>
  )
}

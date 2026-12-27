/**
 * Sets the weight the PRINTER keeps for a spool, on the models that keep one (H3C, P3C). The
 * printer works out its remaining percentage from the two figures.
 *
 * This is the printer's own number, separate from a tracked spool's grams in the filament library.
 * Whether a pair of figures may be sent is the shared rule the API enforces too; the result shows
 * as the slot's remaining amount once the printer reports it.
 */
import { useEffect, useState } from 'react'
import { Button, FormControl, FormLabel, Input, Stack, Typography } from '@mui/joy'
import { useMutation } from '@tanstack/react-query'
import {
  FILAMENT_WEIGHT_MAX_GRAMS,
  FILAMENT_WEIGHT_MIN_GRAMS,
  getFilamentWeightEditAvailability,
  initialFilamentWeight,
  type PrinterCommand,
  type PrinterStatus
} from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { toast } from '../../lib/toast'
import { useTr } from '../../localization/i18n'
import { DialogSection } from '../DialogSection'
import { availabilityReason } from './printerActionHelpers'

/** A typed figure as whole grams, or null while it is not one the printer accepts. */
function parseGrams(value: string): number | null {
  const grams = Number(value)
  const valid = value.trim() !== '' && Number.isInteger(grams) && grams >= FILAMENT_WEIGHT_MIN_GRAMS && grams <= FILAMENT_WEIGHT_MAX_GRAMS
  return valid ? grams : null
}

export function SpoolWeightSection({ printerId, printerModel, status, amsId, slotId, remainPercent, totalWeightGrams, onUnsentChange }: {
  printerId: string
  printerModel: string
  status: PrinterStatus | undefined
  amsId: number
  slotId: number
  /** What the printer reports now; seeds the remaining figure against the starting total. */
  remainPercent: number | null
  /** The spool's own full weight when the printer reports one; the form starts from it. */
  totalWeightGrams?: number | null
  /** Told when figures are typed that the printer has not been sent, so the dialog can ask before closing. Must be stable. */
  onUnsentChange?: (unsent: boolean) => void
}) {
  const { tr } = useTr()
  const [initial] = useState(() => initialFilamentWeight({ totalWeightGrams, remainPercent }))
  const [total, setTotal] = useState(String(initial.totalGrams))
  const [remaining, setRemaining] = useState(initial.remainGrams != null ? String(initial.remainGrams) : '')

  /** The figures as they opened or were last sent; anything else in the fields is unsent. */
  const [settled, setSettled] = useState({ total, remaining })
  const unsent = total !== settled.total || remaining !== settled.remaining

  useEffect(() => {
    onUnsentChange?.(unsent)
    return () => onUnsentChange?.(false)
  }, [onUnsentChange, unsent])

  const totalGrams = parseGrams(total)
  const remainGrams = parseGrams(remaining)
  const availability = totalGrams !== null && remainGrams !== null
    ? getFilamentWeightEditAvailability(printerModel, status, { amsId, slotId, totalGrams, remainGrams })
    : null

  const send = useMutation({
    mutationFn: (command: Extract<PrinterCommand, { type: 'setFilamentWeight' }>) =>
      apiFetch(`/api/printers/${printerId}/command`, { method: 'POST', body: command }),
    onSuccess: (_result, command) => {
      setSettled({ total: String(command.totalGrams), remaining: String(command.remainGrams) })
      toast.success(tr('ams.slot.weight.sent'))
    },
    onError: (error: Error) => toast.error(error.message)
  })

  const submit = () => {
    if (totalGrams === null || remainGrams === null) return
    send.mutate({ type: 'setFilamentWeight', amsId, slotId, totalGrams, remainGrams })
  }

  const gramsInput = { min: FILAMENT_WEIGHT_MIN_GRAMS, max: FILAMENT_WEIGHT_MAX_GRAMS, step: 1 }
  return (
    <DialogSection title={tr('ams.slot.weight.title')} description={tr('ams.slot.weight.description')}>
      <Stack spacing={1}>
        <Stack direction="row" spacing={1} alignItems="flex-end">
          <FormControl sx={{ flex: 1, minWidth: 0 }}>
            <FormLabel>{tr('ams.slot.weight.remaining')}</FormLabel>
            <Input type="number" value={remaining} onChange={(event) => setRemaining(event.target.value)} slotProps={{ input: gramsInput }} />
          </FormControl>
          <FormControl sx={{ flex: 1, minWidth: 0 }}>
            <FormLabel>{tr('ams.slot.weight.total')}</FormLabel>
            <Input type="number" value={total} onChange={(event) => setTotal(event.target.value)} slotProps={{ input: gramsInput }} />
          </FormControl>
        </Stack>
        {availability && !availability.allowed && (
          <Typography level="body-xs" color="warning">{availabilityReason(availability)}</Typography>
        )}
        <Button
          size="sm"
          variant="soft"
          color="neutral"
          loading={send.isPending}
          disabled={availability?.allowed !== true}
          onClick={submit}
          sx={{ alignSelf: 'flex-start' }}
        >
          {tr('ams.slot.weight.send')}
        </Button>
      </Stack>
    </DialogSection>
  )
}

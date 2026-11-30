/**
 * Shared fault count and expandable observation detail for active jobs, finished
 * jobs, and idle history cards. Gaps remain visible after reconciliation and
 * deleting history is a separate, permission-gated action that never clears a printer.
 */
import { Accordion, AccordionDetails, AccordionSummary, Button, Chip, Stack, Typography } from '@mui/joy'
import { useCallback, useState } from 'react'
import { flushSync } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { extractErrorMessage, type PrinterFault } from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { formatObservedDateTime } from '../lib/time'
import { toast } from '../lib/toast'
import { ConfirmActionDialog } from './ConfirmActionDialog'
import { useTr } from '../localization/i18n'

/** Renders durable observations only; no timestamp is invented from a live status snapshot. */
export function PrinterFaultDetails({ faults, canDelete = false }: { faults: readonly PrinterFault[]; canDelete?: boolean }) {
  const { tr } = useTr()
  const [target, setTarget] = useState<PrinterFault | null>(null)
  const queryClient = useQueryClient()
  const close = useCallback(() => setTarget(null), [])
  const deletion = useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/api/jobs/faults/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(tr('printer.faults.deleted'))
      // A refresh may remove the last fault's entire card. Commit open=false
      // first so BackAwareModal consumes its history entry before that unmount.
      flushSync(close)
      void queryClient.invalidateQueries({ queryKey: ['jobs'] })
      void queryClient.invalidateQueries({ queryKey: ['job-history'] })
    },
    onError: (error) => toast.error(extractErrorMessage(error))
  })
  return (
    <>
      {faults.length ? <Accordion>
        <AccordionSummary>
          <Chip size="sm" variant="soft" color="warning">{tr('printer.faults.count', { count: faults.length })}</Chip>
        </AccordionSummary>
        <AccordionDetails>
          <Stack spacing={1.5}>
            {faults.map((fault) => (
              <Stack key={fault.id} spacing={0.5}>
                <Typography level="body-sm" sx={{ overflowWrap: 'anywhere' }}>
                  {fault.source === 'hms'
                    ? tr('printer.faults.line-hms', { message: fault.message ?? tr('printer.faults.unknown'), code: fault.code })
                    : tr('printer.faults.line-device', { message: fault.message ?? tr('printer.faults.unknown'), code: fault.code })}
                </Typography>
                <Typography level="body-xs">
                  {fault.alreadyPresent
                    ? tr('printer.faults.already-present-first-observed', { time: formatObservedDateTime(fault.firstObservedAt) })
                    : tr('printer.faults.first-observed', { time: formatObservedDateTime(fault.firstObservedAt) })}
                </Typography>
                <Typography level="body-xs">
                  {fault.observedClearedAt
                    ? tr('printer.faults.clear-observed', { time: formatObservedDateTime(fault.observedClearedAt) })
                    : fault.state === 'uncertain' ? tr('printer.faults.state-uncertain') : tr('printer.faults.ongoing')}
                </Typography>
                {fault.gaps.map((gap, index) => (
                  <Typography key={`${gap.startedAt}:${index}`} level="body-xs" textColor="text.tertiary">
                    {gap.endedAt
                      ? (gap.reason === 'restart'
                        ? tr('printer.faults.gap-restart-range', { start: formatObservedDateTime(gap.startedAt), end: formatObservedDateTime(gap.endedAt) })
                        : tr('printer.faults.gap-disconnected-range', { start: formatObservedDateTime(gap.startedAt), end: formatObservedDateTime(gap.endedAt) }))
                      : (gap.reason === 'restart'
                        ? tr('printer.faults.gap-restart-open', { start: formatObservedDateTime(gap.startedAt) })
                        : tr('printer.faults.gap-disconnected-open', { start: formatObservedDateTime(gap.startedAt) }))}
                  </Typography>
                ))}
                {canDelete && fault.state === 'cleared' ? (
                  <Button size="sm" variant="plain" color="danger" sx={{ alignSelf: 'flex-start' }} onClick={() => setTarget(fault)}>{tr('printer.faults.delete-history')}</Button>
                ) : null}
              </Stack>
            ))}
            <Typography level="body-xs" textColor="text.tertiary">{tr('printer.faults.gap-note')}</Typography>
          </Stack>
        </AccordionDetails>
      </Accordion> : null}
      <ConfirmActionDialog
        open={target !== null}
        title={tr('printer.faults.delete-title')}
        description={tr('printer.faults.delete-description')}
        confirmLabel={tr('printer.faults.delete-history')}
        pending={deletion.isPending}
        onClose={close}
        onConfirm={() => { if (target) deletion.mutate(target.id) }}
      />
    </>
  )
}

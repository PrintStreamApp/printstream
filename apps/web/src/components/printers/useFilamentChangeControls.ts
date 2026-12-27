import { useCallback, useMemo } from 'react'
import type { PrinterCommand } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { toast } from '../../lib/toast'
import { useTr } from '../../localization/i18n'

/**
 * Sends the stop or the retry of a spool load or unload, for dialogs that talk to the printer
 * themselves. The printer's next status report shows what came of it.
 */
export function useFilamentChangeControls(printerId: string): { onStop: () => void; onRetry: () => void } {
  const { tr } = useTr()
  const send = useCallback(async (command: PrinterCommand, successMessage: string) => {
    try {
      await apiFetch(`/api/printers/${printerId}/command`, { method: 'POST', body: command })
      toast.success(successMessage)
    } catch (error) {
      toast.error((error as Error).message)
    }
  }, [printerId])

  return useMemo(() => ({
    onStop: () => void send({ type: 'stopAmsFilamentChange' }, tr('filament.change.stop-requested')),
    onRetry: () => void send({ type: 'retryAmsFilamentChange' }, tr('filament.change.retry-requested'))
  }), [send, tr])
}

/**
 * Asks a printer what it has against each spool in a backup group, as BambuStudio's picker does before
 * it lists them. The printer knows what we cannot check: hotend size, feed path, its own pairings.
 */
import { useQuery } from '@tanstack/react-query'
import { amsBackupObstaclesResponseSchema, type AmsBackupObstacle, type AmsSlotAddress, type PrinterStatus } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { spoolKey } from './amsSpoolChoices'

/**
 * What stands in the way of each spool going behind `main`, or heading a group without it.
 *
 * `obstacles` is null when the printer does not answer, and while it is being asked: nothing is known
 * to be refused then, so the caller keeps its own list.
 */
export function useAmsBackupObstacles(
  status: PrinterStatus,
  main: AmsSlotAddress | null
): { obstacles: readonly AmsBackupObstacle[] | null; asking: boolean } {
  const { printerId } = status
  const query = useQuery({
    // A changed group changes the answer, so the reported groups are part of the question.
    queryKey: ['printer-ams-backup-obstacles', printerId, main ? spoolKey(main) : null, status.amsSettings.backupGroups ?? null],
    queryFn: async () => {
      const spool = main ? `?amsId=${main.amsId}&slotId=${main.slotId}` : ''
      return amsBackupObstaclesResponseSchema.parse(await apiFetch(`/api/printers/${printerId}/ams-backup-obstacles${spool}`))
    },
    retry: false,
    gcTime: 0
  })
  return { obstacles: query.data?.obstacles ?? null, asking: query.isFetching }
}

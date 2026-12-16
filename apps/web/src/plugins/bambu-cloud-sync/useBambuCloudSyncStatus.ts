/**
 * The workspace's Bambu account status, shared by every surface that shows it (the account
 * card, the Get started card and the app-wide reconnect banner) and isolated by workspace.
 *
 * All of them read one cache entry, so reconnecting in one place updates the others.
 *
 * Counterpart: `apps/api/src/plugins/bambu-cloud-sync/index.ts` (`/status`), which never
 * calls Bambu and is limited to people who can manage settings.
 */
import { useQuery } from '@tanstack/react-query'
import type { BambuCloudSignIn } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { readCurrentWorkspaceScopeKey } from '../../lib/workspaceScope'

export interface PendingDeletionConfirmation {
  presetId: string
  name: string
  kind: string
  /** `missingRemotely`: still local, gone from Bambu Cloud. `missingLocally`: the reverse. */
  direction: 'missingRemotely' | 'missingLocally'
  detectedAt: string
}

export interface BambuCloudSyncStatusResponse {
  connection: (BambuCloudSignIn & {
    account: string
    region: 'global' | 'china'
    lastSyncedAt?: string | null
    lastError?: string | null
    quotaBlockedKinds: string[]
  }) | null
  syncedPresetCount: number
  heldPresetCount: number
  pendingDeletionConfirmations: PendingDeletionConfirmation[]
}

/**
 * Reads the account status.
 *
 * @param staleTime How long an earlier answer is reused, in milliseconds. Leave it out for
 * the app default; a surface that is always mounted passes a longer one.
 */
export function useBambuCloudSyncStatus({ staleTime }: { staleTime?: number } = {}) {
  return useQuery({
    queryKey: ['bambu-cloud-sync', 'status', readCurrentWorkspaceScopeKey()],
    queryFn: ({ signal }) => apiFetch<BambuCloudSyncStatusResponse>('/api/plugins/bambu-cloud-sync/status', { signal }),
    ...(staleTime === undefined ? {} : { staleTime })
  })
}

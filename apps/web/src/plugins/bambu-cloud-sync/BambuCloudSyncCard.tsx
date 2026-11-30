/**
 * The Bambu Cloud panel inside the slicing-preset manager.
 *
 * Shows whether an account is connected, lets someone connect or disconnect one, and
 * checks for outstanding changes on opening and runs a sync on demand. The result
 * of a manual sync is reported per preset, because "synced" alone hides the two answers
 * that matter: what it decided to leave alone, and what Bambu rejected.
 *
 * A deletion on either side never happens on its own: the sync engine freezes it and
 * reports it as a pending decision (`/status`'s `pendingDeletionConfirmations`), which
 * this card renders as its own banner with an explicit Confirm/Decline pair per preset.
 * Sourced from `/status` rather than the last sync's own result so it survives a page
 * reload and surfaces anything an on-open check found too, not just a manual sync.
 *
 * Rendered both on the plugin-owned Bambu account Settings route and through the
 * `slicing.presets.sync` slot. The Settings overview entry, route, and slicing panel all
 * disappear when this plugin is disabled.
 *
 * Counterpart: `apps/api/src/plugins/bambu-cloud-sync/index.ts`.
 */
import { useState } from 'react'
import { Alert, Button, Card, Chip, Divider, Stack, Typography } from '@mui/joy'
import CloudSyncRoundedIcon from '@mui/icons-material/CloudSyncRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { extractErrorMessage } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { formatDateTime } from '../../lib/time'
import { BambuCloudConnectDialog } from './BambuCloudConnectDialog'
import { readCurrentWorkspaceScopeKey } from '../../lib/workspaceScope'
import { useBambuCloudSyncCheck } from './useBambuCloudSyncCheck'
import { invalidateBambuCloudSyncQueries } from './syncQueryInvalidation'
import { BambuCloudSyncNotice } from './BambuCloudSyncNotice'
import { joinSentences, useTr } from '../../localization/i18n'
import { RichText } from '../../localization/RichText'

interface SyncOutcome {
  name: string
  kind: string
  detail?: string
}

interface SyncResult {
  pulled: SyncOutcome[]
  created: SyncOutcome[]
  updated: SyncOutcome[]
  deleted: string[]
  skipped: SyncOutcome[]
  failed: SyncOutcome[]
  missingRemotely: SyncOutcome[]
  missingLocally: SyncOutcome[]
  route: 'bridge' | 'direct'
}

interface PendingDeletionConfirmation {
  presetId: string
  name: string
  kind: string
  /** `missingRemotely`: still local, gone from Bambu Cloud. `missingLocally`: the reverse. */
  direction: 'missingRemotely' | 'missingLocally'
  detectedAt: string
}

interface StatusResponse {
  connection: {
    account: string
    region: 'global' | 'china'
    status: 'connected' | 'expired'
    lastSyncedAt?: string | null
    lastError?: string | null
    quotaBlockedKinds: string[]
  } | null
  syncedPresetCount: number
  heldPresetCount: number
  pendingDeletionConfirmations: PendingDeletionConfirmation[]
}

const STATUS_QUERY_KEY = ['bambu-cloud-sync', 'status']

export function BambuCloudSyncCard(): JSX.Element {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [connecting, setConnecting] = useState(false)
  const [lastResult, setLastResult] = useState<SyncResult | null>(null)

  const statusQuery = useQuery({
    queryKey: [...STATUS_QUERY_KEY, readCurrentWorkspaceScopeKey()],
    queryFn: ({ signal }) => apiFetch<StatusResponse>('/api/plugins/bambu-cloud-sync/status', { signal })
  })
  const checkQuery = useBambuCloudSyncCheck(statusQuery.data?.connection?.status === 'connected')

  const syncMutation = useMutation({
    mutationFn: async () => await apiFetch<SyncResult>('/api/plugins/bambu-cloud-sync/sync', { method: 'POST' }),
    onSuccess: async (result) => {
      setLastResult(result)
      await invalidateBambuCloudSyncQueries(queryClient)
    }
  })

  const disconnectMutation = useMutation({
    mutationFn: async () => await apiFetch('/api/plugins/bambu-cloud-sync/disconnect', { method: 'POST' }),
    onSuccess: async () => {
      setLastResult(null)
      await invalidateBambuCloudSyncQueries(queryClient)
    }
  })

  const resolveMutation = useMutation({
    mutationFn: async ({ presetId, action }: { presetId: string; action: 'confirm' | 'decline' }) =>
      await apiFetch(`/api/plugins/bambu-cloud-sync/presets/${encodeURIComponent(presetId)}/resolve-delete`, {
        method: 'POST',
        body: { action }
      }),
    onSuccess: async () => {
      await invalidateBambuCloudSyncQueries(queryClient)
    }
  })

  const connection = statusQuery.data?.connection ?? null
  const pendingDeletions = statusQuery.data?.pendingDeletionConfirmations ?? []
  const busy = syncMutation.isPending || disconnectMutation.isPending

  return (
    <Card variant="outlined">
      <Stack spacing={1.5}>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
          <CloudSyncRoundedIcon fontSize="small" />
          <Typography level="title-md">{tr('bambu-cloud.card.title')}</Typography>
          {connection ? (
            <Chip size="sm" variant="soft" color={connection.status === 'expired' ? 'warning' : 'success'}>
              {connection.status === 'expired' ? tr('bambu-cloud.card.sign-in-expired') : tr('bambu-cloud.card.connected')}
            </Chip>
          ) : null}
        </Stack>

        <Typography level="body-sm" textColor="text.tertiary">
          {tr('bambu-cloud.card.description')}
        </Typography>

        {connection ? (
          <>
            <Divider />
            <Stack spacing={0.5}>
              <Typography level="body-sm">
                <RichText
                  i18nKey={connection.region === 'china' ? 'bambu-cloud.card.connected-as-china' : 'bambu-cloud.card.connected-as'}
                  values={{ account: connection.account }}
                  tags={{ strong: (children) => <strong>{children}</strong> }}
                />
              </Typography>
              <Typography level="body-xs" textColor="text.tertiary">
                {connection.lastSyncedAt
                  ? tr('bambu-cloud.card.linked-last-synced', { count: statusQuery.data?.syncedPresetCount ?? 0, time: formatDateTime(connection.lastSyncedAt) })
                  : tr('bambu-cloud.card.linked-not-synced', { count: statusQuery.data?.syncedPresetCount ?? 0 })}
              </Typography>
            </Stack>

            {connection.status === 'connected' ? (
              <BambuCloudSyncNotice
                check={checkQuery.data}
                checking={checkQuery.isFetching}
                syncing={syncMutation.isPending}
                error={checkQuery.error}
              />
            ) : null}

            {connection.status === 'expired' ? (
              <Alert color="warning" variant="soft">
                {tr('bambu-cloud.card.expired')}
              </Alert>
            ) : null}

            {connection.quotaBlockedKinds.length > 0 ? (
              <Alert color="warning" variant="soft">
                {tr('bambu-cloud.card.quota')}
              </Alert>
            ) : null}

            {pendingDeletions.length > 0 ? (
              <Stack spacing={0.75}>
                {pendingDeletions.map((entry) => (
                  <PendingDeletionAlert
                    key={entry.presetId}
                    entry={entry}
                    onResolve={(action) => resolveMutation.mutate({ presetId: entry.presetId, action })}
                    pending={resolveMutation.isPending && resolveMutation.variables?.presetId === entry.presetId}
                    disabled={resolveMutation.isPending}
                  />
                ))}
              </Stack>
            ) : null}

            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
              <Button
                size="sm"
                loading={syncMutation.isPending}
                disabled={busy || connection.status === 'expired'}
                onClick={() => syncMutation.mutate()}
              >
                {tr('bambu-cloud.card.sync-now')}
              </Button>
              <Button size="sm" variant="outlined" onClick={() => setConnecting(true)} disabled={busy}>
                {tr('bambu-cloud.card.reconnect')}
              </Button>
              <Button
                size="sm"
                variant="outlined"
                color="danger"
                loading={disconnectMutation.isPending}
                disabled={busy}
                onClick={() => disconnectMutation.mutate()}
              >
                {tr('bambu-cloud.card.disconnect')}
              </Button>
            </Stack>
          </>
        ) : (
          <Stack direction="row" spacing={1}>
            <Button size="sm" onClick={() => setConnecting(true)}>{tr('bambu-cloud.card.connect-account')}</Button>
          </Stack>
        )}

        {syncMutation.error ? (
          <Alert color="danger" variant="soft">{extractErrorMessage(syncMutation.error)}</Alert>
        ) : null}
        {resolveMutation.error ? (
          <Alert color="danger" variant="soft">{extractErrorMessage(resolveMutation.error)}</Alert>
        ) : null}

        {lastResult ? <SyncResultSummary result={lastResult} /> : null}
      </Stack>

      {connecting ? (
        <BambuCloudConnectDialog
          onClose={() => setConnecting(false)}
          onConnected={async () => {
            setConnecting(false)
            await invalidateBambuCloudSyncQueries(queryClient)
          }}
        />
      ) : null}
    </Card>
  )
}

/**
 * What the last sync did.
 *
 * Skipped and failed presets are listed by name with their reason rather than counted:
 * a preset that quietly stopped syncing is the failure mode that costs people work, and
 * a number alone gives them nothing to act on. Deletions needing a decision get only a
 * count here: the persistent `pendingDeletions` banner above is where they are acted on.
 */
function SyncResultSummary({ result }: { result: SyncResult }): JSX.Element {
  const { tr } = useTr()
  const changed = result.pulled.length + result.created.length + result.updated.length + result.deleted.length
  const needsDecision = result.missingRemotely.length + result.missingLocally.length
  const unresolved = result.skipped.length + result.failed.length + needsDecision
  const unchangedSummary = unresolved > 0 ? tr('bambu-cloud.result.no-changes') : tr('bambu-cloud.result.up-to-date')

  return (
    <Alert color={result.failed.length > 0 ? 'warning' : 'neutral'} variant="soft">
      <Stack spacing={0.75}>
        <Typography level="body-sm">
          {joinSentences([
            changed === 0
              ? unchangedSummary
              : result.deleted.length > 0
                ? tr('bambu-cloud.result.imported-uploaded-removed', { imported: result.pulled.length, uploaded: result.created.length + result.updated.length, removed: result.deleted.length })
                : tr('bambu-cloud.result.imported-uploaded', { imported: result.pulled.length, uploaded: result.created.length + result.updated.length }),
            result.route === 'bridge' && tr('bambu-cloud.result.through-bridge'),
            needsDecision > 0 && tr('bambu-cloud.result.needs-decision', { count: needsDecision })
          ])}
        </Typography>

        {result.skipped.map((entry) => (
          <Typography key={`skipped-${entry.name}`} level="body-xs" textColor="text.tertiary">
            {tr('bambu-cloud.result.skipped', { name: entry.name, detail: entry.detail ?? '' })}
          </Typography>
        ))}
        {result.failed.map((entry) => (
          <Typography key={`failed-${entry.name}`} level="body-xs" textColor="text.tertiary">
            {tr('bambu-cloud.result.failed', { name: entry.name, detail: entry.detail ?? '' })}
          </Typography>
        ))}
      </Stack>
    </Alert>
  )
}

/**
 * One deletion awaiting a decision. `missingRemotely` (gone from Bambu Cloud, still
 * here) and `missingLocally` (the reverse) get mirrored copy and button labels so the
 * warning always names the side that is about to change, not the side that already did.
 */
function PendingDeletionAlert({ entry, onResolve, pending, disabled }: {
  entry: PendingDeletionConfirmation
  onResolve: (action: 'confirm' | 'decline') => void
  pending: boolean
  disabled: boolean
}): JSX.Element {
  const { tr } = useTr()
  const isMissingRemotely = entry.direction === 'missingRemotely'

  return (
    <Alert color="warning" variant="soft">
      <Stack spacing={0.75} sx={{ width: '100%' }}>
        <Typography level="body-sm">
          <RichText
            i18nKey={isMissingRemotely
              ? (entry.detectedAt ? 'bambu-cloud.pending.deleted-remotely-noticed' : 'bambu-cloud.pending.deleted-remotely')
              : (entry.detectedAt ? 'bambu-cloud.pending.deleted-here-noticed' : 'bambu-cloud.pending.deleted-here')}
            values={{ name: entry.name, time: entry.detectedAt ? formatDateTime(entry.detectedAt) : '' }}
            tags={{ strong: (children) => <strong>{children}</strong> }}
          />
        </Typography>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          <Button
            size="sm"
            color="danger"
            variant="outlined"
            loading={pending}
            disabled={disabled}
            onClick={() => onResolve('confirm')}
          >
            {isMissingRemotely ? tr('bambu-cloud.pending.delete-here-too') : tr('bambu-cloud.pending.remove-from-cloud')}
          </Button>
          <Button
            size="sm"
            variant="plain"
            disabled={disabled}
            onClick={() => onResolve('decline')}
          >
            {isMissingRemotely ? tr('bambu-cloud.pending.keep-local-only') : tr('bambu-cloud.pending.keep-in-cloud')}
          </Button>
        </Stack>
      </Stack>
    </Alert>
  )
}

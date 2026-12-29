import React from 'react'
import BackupRoundedIcon from '@mui/icons-material/BackupRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import RestoreRoundedIcon from '@mui/icons-material/RestoreRounded'
import WarningRoundedIcon from '@mui/icons-material/WarningRounded'
import { Alert, Box, Button, Card, CardContent, Chip, IconButton, Sheet, Stack, Table, Tooltip, Typography } from '@mui/joy'
import {
  formatBytes,
  extractErrorMessage,
  type ServerBackupListResponse,
  type ServerBackupRestoreResponse,
  type ServerBackupRunResponse,
  type ServerBackupSnapshot
} from '@printstream/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { HelperText } from '../HelperText'
import { PageSectionHeading } from '../dashboard/PageSectionHeading'
import { apiFetch } from '../../lib/apiClient'
import { formatDateTime } from '../../lib/time'
import { usePromptDialog } from '../PromptDialogProvider'
import { joinSentences, tr, useTr } from '../../localization/i18n'

/**
 * Server backups (issue #78): status of the install's scheduled whole-install
 * backups (database dump + persistent data tree), a manual "Back up now", and
 * per-backup restore/delete. Hosted by the workspace Settings on self-hosted
 * installs and by Platform settings on cloud: same endpoints, whose authority
 * differs per deployment (see the route header). Restore is staged: the API
 * takes a safety backup, then restarts to apply the chosen backup before the
 * app reopens the database, so a successful restore looks like a short
 * outage. API counterpart: `apps/api/src/routes/server-backups.ts`.
 */

/**
 * The word typed to confirm a restore. It stays this English word in every language, so the
 * catalog sentences take it as a value (a translation keeps `{{word}}` and cannot change it).
 */
const RESTORE_WORD = 'restore'

export function ServerBackupsSection({ canManage }: { canManage: boolean }) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const { confirm, promptText } = usePromptDialog()
  const [restoreStaged, setRestoreStaged] = React.useState<string | null>(null)
  const backupsQuery = useQuery({
    queryKey: ['server-backups'],
    queryFn: ({ signal }) => apiFetch<ServerBackupListResponse>('/api/server-backups', { signal }),
    // A dump can run for minutes and completion has no WS event; poll only
    // while a run or a staged restore is actually in flight.
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status?.running || status?.restorePending ? 5_000 : false
    }
  })
  const status = backupsQuery.data?.status ?? null
  const snapshots = backupsQuery.data?.snapshots ?? []
  const runBackup = useMutation({
    mutationFn: () => apiFetch<ServerBackupRunResponse>('/api/server-backups/run', { method: 'POST' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['server-backups'] })
    }
  })
  const deleteBackup = useMutation({
    mutationFn: (name: string) => apiFetch<void>(`/api/server-backups/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['server-backups'] })
    }
  })
  const restoreBackup = useMutation({
    mutationFn: (name: string) => apiFetch<ServerBackupRestoreResponse>(
      `/api/server-backups/${encodeURIComponent(name)}/restore`,
      { method: 'POST' }
    ),
    onSuccess: async (result) => {
      setRestoreStaged(result.message)
      await queryClient.invalidateQueries({ queryKey: ['server-backups'] })
    }
  })

  async function confirmRestore(snapshot: ServerBackupSnapshot) {
    const typed = await promptText({
      title: tr('settings.backups.restore-title', { when: formatDateTime(snapshot.createdAt) }),
      description: tr('settings.backups.restore-description'),
      label: tr('settings.backups.restore-label', { word: RESTORE_WORD }),
      confirmLabel: tr('settings.backups.restore-confirm'),
      color: 'danger',
      validateValue: (value) => (value.trim().toLowerCase() === RESTORE_WORD ? null : tr('settings.backups.restore-validation', { word: RESTORE_WORD }))
    })
    if (typed !== null) restoreBackup.mutate(snapshot.name)
  }

  async function confirmDelete(snapshot: ServerBackupSnapshot) {
    const confirmed = await confirm({
      title: tr('settings.backups.delete-title', { when: formatDateTime(snapshot.createdAt) }),
      description: tr('settings.backups.delete-description'),
      confirmLabel: tr('settings.backups.delete-confirm'),
      color: 'danger'
    })
    if (confirmed) deleteBackup.mutate(snapshot.name)
  }

  const loadError = backupsQuery.error ? extractErrorMessage(backupsQuery.error) : null
  const actionError = runBackup.error
    ? extractErrorMessage(runBackup.error)
    : deleteBackup.error
      ? extractErrorMessage(deleteBackup.error)
      : restoreBackup.error
        ? extractErrorMessage(restoreBackup.error)
        : null
  const intervalLabel = status == null
    ? null
    : status.intervalHours <= 0
      ? tr('settings.backups.schedule-manual')
      : status.intervalHours === 24
        ? tr('settings.backups.schedule-daily')
        : tr('settings.backups.schedule-hours', { hours: status.intervalHours })

  return (
    <Stack spacing={1.25}>
      <PageSectionHeading
        icon={<BackupRoundedIcon />}
        title={tr('settings.backups.title')}
        description={tr('settings.backups.heading-description')}
        count={snapshots.length}
        actions={(
          <Button
            size="sm"
            startDecorator={<BackupRoundedIcon />}
            loading={runBackup.isPending || status?.running === true}
            disabled={!canManage || status == null || !status.available || status.restorePending}
            onClick={() => {
              runBackup.reset()
              runBackup.mutate()
            }}
          >
            {tr('bridges.backups.run')}
          </Button>
        )}
      />

      {loadError && <Alert color="danger">{loadError}</Alert>}
      {status && !status.available && (
        <Alert color="warning" variant="soft" startDecorator={<WarningRoundedIcon />}>
          {status.unavailableReason}
        </Alert>
      )}
      {(restoreStaged || status?.restorePending) && (
        <Alert color="primary" variant="soft">
          {restoreStaged ?? tr('settings.backups.restore-staged')}
        </Alert>
      )}
      {status?.lastError && <Alert color="warning">{status.lastError}</Alert>}
      {actionError && <Alert color="danger">{actionError}</Alert>}

      {status && (
        <Card variant="outlined">
          <CardContent>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, 1fr)' }, columnGap: 2, rowGap: 1 }}>
              <BackupDetail label={tr('settings.backups.schedule')} value={intervalLabel ?? tr('bridges.details.unknown')} />
              <BackupDetail
                label={tr('settings.backups.last')}
                value={status.running ? tr('bridges.backups.running') : status.lastBackupAt ? formatDateTime(status.lastBackupAt) : tr('settings.backups.never')}
              />
              {status.intervalHours > 0 && (
                <BackupDetail label={tr('settings.backups.next')} value={status.nextDueAt ? formatDateTime(status.nextDueAt) : tr('bridges.details.unknown')} />
              )}
              <BackupDetail label={tr('settings.backups.kept')} value={tr('settings.backups.kept-value', { count: status.snapshotCount, size: formatBytes(status.totalBytes) })} />
              {status.freeBytes != null && <BackupDetail label={tr('settings.backups.free-space')} value={formatBytes(status.freeBytes)} />}
              <BackupDetail label={tr('settings.backups.folder')} value={status.directory ?? tr('bridges.details.unknown')} />
            </Box>
            <HelperText sx={{ mt: 1 }}>
              {joinSentences([
                status.maxAgeDays != null
                  ? tr('settings.backups.max-age', { days: status.maxAgeDays })
                  : tr('settings.backups.retention'),
                tr('settings.backups.same-disk')
              ])}
            </HelperText>
          </CardContent>
        </Card>
      )}

      {!loadError && snapshots.length === 0 ? (
        <Alert color="neutral">
          {backupsQuery.isLoading
            ? tr('bridges.backups.loading')
            : status?.available
              ? tr('settings.backups.empty-scheduled')
              : tr('bridges.backups.none')}
        </Alert>
      ) : snapshots.length > 0 && (
        <Sheet variant="outlined" sx={{ borderRadius: 'md', overflow: 'auto' }}>
          <Table size="sm" borderAxis="xBetween" hoverRow>
            <thead>
              <tr>
                <th>{tr('bridges.backups.col-taken')}</th>
                <th style={{ width: 110 }}>{tr('bridges.backups.col-type')}</th>
                <th style={{ width: 110 }}>{tr('bridges.backups.col-size')}</th>
                <th style={{ width: 96 }}>{tr('settings.backups.col-app-build')}</th>
                <th style={{ width: 170 }} aria-label={tr('settings.backups.col-actions')} />
              </tr>
            </thead>
            <tbody>
              {snapshots.map((snapshot) => (
                <BackupRow
                  key={snapshot.name}
                  snapshot={snapshot}
                  canManage={canManage}
                  busy={restoreBackup.isPending || deleteBackup.isPending || status?.restorePending === true}
                  onRestore={() => void confirmRestore(snapshot)}
                  onDelete={() => void confirmDelete(snapshot)}
                />
              ))}
            </tbody>
          </Table>
        </Sheet>
      )}
    </Stack>
  )
}

function BackupDetail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography level="body-xs" textColor="text.tertiary">{label}</Typography>
      <Typography level="body-sm" sx={{ wordBreak: 'break-word' }}>{value}</Typography>
    </Box>
  )
}

function backupTriggerChip(trigger: ServerBackupSnapshot['trigger']): { label: string; color: 'neutral' | 'primary' | 'warning' } {
  if (trigger === 'manual') return { label: tr('bridges.backups.manual'), color: 'primary' }
  if (trigger === 'pre-restore') return { label: tr('settings.backups.pre-restore'), color: 'warning' }
  return { label: tr('bridges.backups.scheduled'), color: 'neutral' }
}

function BackupRow({
  snapshot,
  canManage,
  busy,
  onRestore,
  onDelete
}: {
  snapshot: ServerBackupSnapshot
  canManage: boolean
  busy: boolean
  onRestore: () => void
  onDelete: () => void
}) {
  const { tr } = useTr()
  const chip = backupTriggerChip(snapshot.trigger)
  const restoreButton = (
    <Button
      size="sm"
      variant="outlined"
      color="neutral"
      startDecorator={<RestoreRoundedIcon />}
      disabled={!canManage || busy || snapshot.restoreBlockedReason != null}
      onClick={onRestore}
    >
      {tr('settings.backups.restore')}
    </Button>
  )
  return (
    <tr>
      <th scope="row">{formatDateTime(snapshot.createdAt)}</th>
      <td><Chip size="sm" variant="soft" color={chip.color}>{chip.label}</Chip></td>
      <td>{formatBytes(snapshot.dbDumpBytes + snapshot.dataTotalBytes)}</td>
      <td>{snapshot.appRevision ? snapshot.appRevision.slice(0, 8) : tr('bridges.details.unknown')}</td>
      <td>
        <Stack direction="row" spacing={0.5} justifyContent="flex-end">
          {snapshot.restoreBlockedReason ? (
            <Tooltip title={snapshot.restoreBlockedReason} placement="top">
              <span>{restoreButton}</span>
            </Tooltip>
          ) : restoreButton}
          <IconButton
            size="sm"
            variant="plain"
            color="danger"
            aria-label={tr('settings.backups.delete-label', { when: formatDateTime(snapshot.createdAt) })}
            disabled={!canManage || busy}
            onClick={onDelete}
          >
            <DeleteRoundedIcon />
          </IconButton>
        </Stack>
      </td>
    </tr>
  )
}

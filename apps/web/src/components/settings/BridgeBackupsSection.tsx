import React from 'react'
import { Alert, Box, Button, Chip, DialogTitle, ModalClose, Sheet, Stack, Table, Typography } from '@mui/joy'
import {
  formatBytes,
  extractErrorMessage,
  type BridgeBackupListResponse,
  type BridgeBackupStatus,
  type BridgeSummary
} from '@printstream/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '../../lib/apiClient'
import { invalidateBridgeQueries } from '../../lib/bridgeQueryInvalidation'
import { formatDateTime } from '../../lib/time'
import { BackAwareModal } from '../BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { joinSentences, useTr } from '../../localization/i18n'
import { RichText } from '../../localization/RichText'

/**
 * "Backups" group of the bridge Manage dialog: live status of the bridge's
 * on-disk backups (snapshots of its identity + library written to a folder on
 * the bridge machine), a "Back up now" action, and the snapshot list dialog.
 * Status updates ride the `bridge.backup` WS event into the bridge list cache,
 * so a minutes-long backup is tracked live without polling.
 */
export function BridgeBackupsSection({ bridge, actionsDisabled }: { bridge: BridgeSummary; actionsDisabled: boolean }) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [listOpen, setListOpen] = React.useState(false)
  const online = bridge.connectionStats.connected
  const backup = bridge.backup
  const runBackup = useMutation({
    mutationFn: () => apiFetch<BridgeBackupStatus>(`/api/bridges/${encodeURIComponent(bridge.id)}/backups/run`, {
      method: 'POST'
    }),
    onSuccess: async () => {
      await invalidateBridgeQueries(queryClient)
    }
  })
  const runError = runBackup.error ? extractErrorMessage(runBackup.error) : null

  return (
    <Stack spacing={1}>
      <Box>
        <Typography level="title-sm">{tr('bridges.backups.title')}</Typography>
        <Typography level="body-xs" textColor="text.tertiary">
          {tr('bridges.backups.description')}
        </Typography>
      </Box>
      {!online ? (
        // The API's status mirror drops on disconnect, so an offline bridge's
        // backup state is genuinely unknown: say that, not "not set up".
        <Typography level="body-xs" textColor="text.tertiary">
          {tr('bridges.backups.offline')}
        </Typography>
      ) : backup.configured ? (
        <Typography level="body-xs">
          {joinSentences([
            backup.running
              ? tr('bridges.backups.running')
              : backup.lastBackupAt
                ? tr('bridges.backups.last', { when: formatDateTime(backup.lastBackupAt) })
                : tr('bridges.backups.none'),
            // One whole sentence per schedule, so the count, folder and schedule read as one.
            backup.intervalHours != null && backup.intervalHours > 0
              ? (backup.intervalHours === 24
                  ? tr('bridges.backups.kept-daily', { count: backup.snapshotCount, directory: backup.directory ?? '' })
                  : tr('bridges.backups.kept-hourly', { count: backup.snapshotCount, directory: backup.directory ?? '', hours: backup.intervalHours }))
              : tr('bridges.backups.kept-manual', { count: backup.snapshotCount, directory: backup.directory ?? '' })
          ])}
        </Typography>
      ) : (
        <Typography level="body-xs" textColor="text.tertiary">
          <RichText i18nKey="bridges.backups.not-set-up" tags={{ code: (children) => <code>{children}</code> }} />
        </Typography>
      )}
      {backup.lastError && <Alert color="warning">{backup.lastError}</Alert>}
      {runError && <Alert color="danger">{runError}</Alert>}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} flexWrap="wrap" useFlexGap>
        <Button
          variant="outlined"
          loading={runBackup.isPending || backup.running}
          disabled={!online || !backup.configured || actionsDisabled}
          onClick={() => {
            runBackup.reset()
            runBackup.mutate()
          }}
        >
          {tr('bridges.backups.run')}
        </Button>
        <Button
          variant="outlined"
          color="neutral"
          disabled={!online || !backup.configured}
          onClick={() => setListOpen(true)}
        >
          {tr('bridges.backups.view')}
        </Button>
      </Stack>
      {listOpen && <BridgeBackupsDialog bridge={bridge} onClose={() => setListOpen(false)} />}
    </Stack>
  )
}

/** Snapshot list, fetched from the bridge on open (and after each completed run). */
function BridgeBackupsDialog({ bridge, onClose }: { bridge: BridgeSummary; onClose: () => void }) {
  const { tr } = useTr()
  const backupsQuery = useQuery({
    queryKey: ['bridge-backups', bridge.id],
    queryFn: ({ signal }) => apiFetch<BridgeBackupListResponse>(`/api/bridges/${encodeURIComponent(bridge.id)}/backups`, { signal })
  })
  const snapshots = backupsQuery.data?.snapshots ?? []
  const loadError = backupsQuery.error ? extractErrorMessage(backupsQuery.error) : null

  return (
    <BackAwareModal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 560 } }}>
        <ModalClose />
        <DialogTitle>{tr('bridges.backups.dialog-title', { name: bridge.name })}</DialogTitle>
        <ScrollableDialogBody sx={{ mt: 1, p: 0 }}>
          <Stack spacing={1.25}>
            <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center">
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('bridges.backups.dialog-intro', { directory: backupsQuery.data?.status.directory ?? tr('bridges.backups.default-folder') })}
              </Typography>
              <Button size="sm" variant="plain" loading={backupsQuery.isFetching} onClick={() => backupsQuery.refetch()}>
                {tr('printer.card.refresh')}
              </Button>
            </Stack>
            {loadError && <Alert color="danger">{loadError}</Alert>}
            {!loadError && snapshots.length === 0 && (
              <Alert color="neutral">
                {backupsQuery.isLoading ? tr('bridges.backups.loading') : tr('bridges.backups.empty')}
              </Alert>
            )}
            {snapshots.length > 0 && (
              <Sheet variant="outlined" sx={{ borderRadius: 'md', overflow: 'auto' }}>
                <Table size="sm" borderAxis="xBetween" hoverRow>
                  <thead>
                    <tr>
                      <th>{tr('bridges.backups.col-taken')}</th>
                      <th style={{ width: 96 }}>{tr('bridges.backups.col-type')}</th>
                      <th style={{ width: 72 }}>{tr('bridges.backups.col-files')}</th>
                      <th style={{ width: 96 }}>{tr('bridges.backups.col-size')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshots.map((snapshot) => (
                      <tr key={snapshot.name}>
                        <th scope="row">{formatDateTime(snapshot.createdAt)}</th>
                        <td>
                          <Chip size="sm" variant="soft" color={snapshot.trigger === 'manual' ? 'primary' : 'neutral'}>
                            {snapshot.trigger === 'manual' ? tr('bridges.backups.manual') : tr('bridges.backups.scheduled')}
                          </Chip>
                        </td>
                        <td>{snapshot.fileCount}</td>
                        <td>{formatBytes(snapshot.totalBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </Sheet>
            )}
          </Stack>
        </ScrollableDialogBody>
        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1.5 }}>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.close')}</Button>
        </Stack>
      </ScrollableModalDialog>
    </BackAwareModal>
  )
}

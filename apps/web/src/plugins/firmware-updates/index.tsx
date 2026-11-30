/**
 * Firmware-updates plugin (built-in, web side).
 *
 * Surfaces firmware-update awareness directly on the printer card:
 *
 * - Renders an "Update" Chip in the `printer.card.headerChips` slot
 *   when the printer's installed firmware is older than the latest
 *   downloadable package published by Bambu Lab. The chip is the only
 *   thing the plugin contributes to the core layout: the card is unchanged
 *   when no update is available, and uninstalling the plugin removes
 *   the chip without touching anything else.
 * - Clicking the chip or choosing "Firmware updates..." from the
 *   printer-card kebab menu opens a dialog with version details,
 *   release notes, an SD-card precondition warning, and the
 *   "Upload to SD card" action. Live progress (download + FTPS
 *   upload) is delivered over the shared `plugin.event` WebSocket
 *   envelope so the dialog stays responsive without polling.
 *
 * The actual flash still has to be triggered from the printer's
 * screen (Settings > Firmware): Bambu does not expose a remote
 * trigger, even on LAN.
 */
/* eslint-disable react-refresh/only-export-components -- plugin entry exports a component intentionally */
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormLabel,
  MenuItem,
  ModalClose,
  ModalDialog,
  Option,
  Select,
  Stack,
  Typography
} from '@mui/joy'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  PRINTERS_MANAGE_PERMISSION,
  PRINTERS_VIEW_PERMISSION
} from '@printstream/shared'
import type { WebPlugin } from '../../plugin/types'
import { apiFetch } from '../../lib/apiClient'
import { useAuthBootstrapQuery } from '../../lib/authQuery'
import { wsClient } from '../../lib/wsClient'
import { BackAwareModal as Modal } from '../../components/BackAwareModal'
import { Markdown } from '../../components/Markdown'
import { ListSkeleton } from '../../components/ListSkeleton'
import {
  firmwareChipColor,
  firmwareStillPendingInstall,
  formatFirmwareChipLabel,
  formatModuleLabel,
  getDefaultSelectedVersion,
  getFirmwareVersionsLoadState,
  getInstallableVersions,
  getModuleFirmware,
  getPendingPublishedVersion,
  getSelectedPrerequisite,
  getSelectedReleaseNotes,
  isActiveUploadStatus,
  isDowngradeSelection,
  isInstallableVersionSelected,
  isOfflineUpdateBlocked,
  isUploadedVersionLatest,
  parseFirmwareStatusEvent,
  parseUploadProgressEvent,
  readStoredUpdates,
  shouldInvalidateFirmwareUpdates,
  shouldPollUploadProgress,
  shouldShowFirmwareUpdateChip,
  writeStoredUpdates,
  type FirmwareStatusSnapshot,
  type UpdatesResponse,
  type UploadProgress
} from './state'
import { ProgressBar } from '../../components/ProgressBar'
import { trTextOr, useTr } from '../../localization/i18n'
import { RichText } from '../../localization/RichText'

const UPDATES_QUERY_KEY_PREFIX = ['firmware-updates', 'updates'] as const
const UPLOAD_QUERY_KEY_PREFIX = ['firmware-updates', 'upload'] as const
const firmwareDialogOpenListeners = new Map<string, Set<() => void>>()

function updatesQueryKey(scopeKey: string) {
  return [...UPDATES_QUERY_KEY_PREFIX, scopeKey] as const
}

function requestFirmwareDialogOpen(printerId: string): void {
  for (const listener of firmwareDialogOpenListeners.get(printerId) ?? []) {
    listener()
  }
}

function subscribeToFirmwareDialogOpen(printerId: string, listener: () => void): () => void {
  const listeners = firmwareDialogOpenListeners.get(printerId) ?? new Set<() => void>()
  listeners.add(listener)
  firmwareDialogOpenListeners.set(printerId, listeners)
  return () => {
    const current = firmwareDialogOpenListeners.get(printerId)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) {
      firmwareDialogOpenListeners.delete(printerId)
    }
  }
}

/**
 * Subscribes to the shared WebSocket and routes `firmware-updates`
 * upload-progress envelopes into the TanStack Query cache, keyed per
 * printer. Mounted from each open dialog; `wsClient` is reference
 * counted so multiple subscribers share one socket.
 */
function useFirmwareProgressSync(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    wsClient.start()
    const off = wsClient.onJson((raw) => {
      const progress = parseUploadProgressEvent(raw)
      if (!progress) return
      queryClient.setQueryData<UploadProgress>(
        [...UPLOAD_QUERY_KEY_PREFIX, progress.printerId],
        progress
      )
    })
    return () => {
      off()
      wsClient.stop()
    }
  }, [queryClient])
}

function useFirmwareUpdatesInvalidation(printerId: string): void {
  const queryClient = useQueryClient()
  const lastStatusRef = useRef<FirmwareStatusSnapshot | undefined>(undefined)

  useEffect(() => {
    wsClient.start()
    const off = wsClient.onJson((raw) => {
      const status = parseFirmwareStatusEvent(raw)
      if (!status || status.printerId !== printerId) return

      const shouldInvalidate = shouldInvalidateFirmwareUpdates(lastStatusRef.current, status)
      lastStatusRef.current = status
      if (!shouldInvalidate) return

      void queryClient.invalidateQueries({ queryKey: UPDATES_QUERY_KEY_PREFIX })
    })
    return () => {
      off()
      wsClient.stop()
    }
  }, [printerId, queryClient])
}

function useUpdatesQuery(scopeKey: string | null) {
  const query = useQuery<UpdatesResponse>({
    queryKey: scopeKey ? updatesQueryKey(scopeKey) : [...UPDATES_QUERY_KEY_PREFIX, 'pending'],
    queryFn: () => apiFetch<UpdatesResponse>('/api/plugins/firmware-updates/updates'),
    enabled: Boolean(scopeKey),
    initialData: scopeKey ? () => readStoredUpdates(scopeKey) : undefined,
    staleTime: 5 * 60_000
  })
  useEffect(() => {
    if (scopeKey && query.data) writeStoredUpdates(scopeKey, query.data)
  }, [query.data, scopeKey])
  return query
}

function useFirmwarePermissions(): { canViewPrinters: boolean; canManagePrinters: boolean; loading: boolean; scopeKey: string | null } {
  const authBootstrapQuery = useAuthBootstrapQuery()
  const authEnabled = authBootstrapQuery.data?.authEnabled ?? false
  const permissions = authBootstrapQuery.data?.permissions ?? []

  return {
    canViewPrinters: authBootstrapQuery.data ? (!authEnabled || permissions.includes(PRINTERS_VIEW_PERMISSION)) : false,
    canManagePrinters: authBootstrapQuery.data ? (!authEnabled || permissions.includes(PRINTERS_MANAGE_PERMISSION)) : false,
    loading: authBootstrapQuery.isLoading,
    scopeKey: authBootstrapQuery.data ? authBootstrapQuery.data.workspace?.id ?? 'platform' : null
  }
}

function useUploadProgress(printerId: string): UploadProgress | undefined {
  const query = useQuery<UploadProgress | undefined>({
    queryKey: [...UPLOAD_QUERY_KEY_PREFIX, printerId],
    // Hydrate from the polling endpoint once on mount so a dialog
    // opened while an upload is already running picks up the live state.
    queryFn: ({ signal }) => apiFetch<UploadProgress>(`/api/plugins/firmware-updates/updates/${printerId}/upload/status`, { signal }),
    staleTime: Infinity,
    refetchInterval: (query) => {
      return shouldPollUploadProgress(query.state.data) ? 2_000 : false
    }
  })
  return query.data
}

function FirmwareReleaseNotes({ markdown }: { markdown: string }) {
  return (
    <Box
      sx={{
        maxHeight: 220,
        overflow: 'auto',
        px: 1.25,
        py: 1,
        borderRadius: 'sm',
        backgroundColor: 'background.level1',
        border: '1px solid',
        borderColor: 'divider'
      }}
    >
      <Markdown>{markdown}</Markdown>
    </Box>
  )
}

/**
 * Inline "working on it" row for the version-picker slot. Fetching the
 * downloadable version list hits Bambu Lab's wiki and download pages and can
 * take many seconds, so the dialog needs a visible signal that the picker is
 * coming rather than appearing broken (no dropdown, no changelog, a disabled
 * upload button) while the report fills in.
 */
function FirmwareLoadingRow({ label }: { label: string }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <CircularProgress size="sm" />
      <Typography level="body-sm" textColor="text.secondary">{label}</Typography>
    </Stack>
  )
}

function FirmwareUpdateDetailsDialog({
  printerId,
  printerName,
  onClose
}: {
  printerId: string
  printerName: string
  onClose: () => void
}) {
  const { tr } = useTr()
  const { canManagePrinters, scopeKey } = useFirmwarePermissions()
  useFirmwareProgressSync()
  const updatesQuery = useUpdatesQuery(scopeKey)
  const update = updatesQuery.data?.updates.find((u) => u.printerId === printerId)
  const progress = useUploadProgress(printerId)
  const queryClient = useQueryClient()

  // Default the version selector to the latest published version once
  // the update report has loaded; the user can pick any older version
  // that is also available on Bambu's download page.
  const installableVersions = useMemo(() => getInstallableVersions(update), [update])
  const versionsLoadState = getFirmwareVersionsLoadState(installableVersions, updatesQuery.isFetching)
  const moduleFirmware = useMemo(() => getModuleFirmware(update), [update])
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null)
  useEffect(() => {
    if (selectedVersion) return
    const fallback = getDefaultSelectedVersion(update, installableVersions)
    if (fallback) setSelectedVersion(fallback)
  }, [update, installableVersions, selectedVersion])

  const startUpload = useMutation({
    mutationFn: (version: string) =>
      apiFetch<{ started: boolean }>(`/api/plugins/firmware-updates/updates/${printerId}/upload`, {
        method: 'POST',
        body: { version }
      }),
    onMutate: (version) => {
      queryClient.setQueryData<UploadProgress>(
        [...UPLOAD_QUERY_KEY_PREFIX, printerId],
        {
          printerId,
          status: 'preparing',
          progress: 0,
          message: tr('firmware.dialog.preparing-version', { version }),
          error: null,
          firmwareFilename: null,
          firmwareVersion: version
        }
      )
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: scopeKey ? updatesQueryKey(scopeKey) : UPDATES_QUERY_KEY_PREFIX })
    }
  })
  const cancelUpload = useMutation({
    mutationFn: () =>
      apiFetch<{ cancelled: boolean }>(`/api/plugins/firmware-updates/updates/${printerId}/upload/cancel`, {
        method: 'POST'
      }),
    onMutate: () => {
      queryClient.setQueryData<UploadProgress | undefined>(
        [...UPLOAD_QUERY_KEY_PREFIX, printerId],
        (current) => {
          if (!current) return current
          return {
            ...current,
            message: tr('firmware.dialog.cancelling'),
            // The server's catalog text would win over this line, so it goes with it.
            messageText: null
          }
        }
      )
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...UPLOAD_QUERY_KEY_PREFIX, printerId] })
      void queryClient.invalidateQueries({ queryKey: scopeKey ? updatesQueryKey(scopeKey) : UPDATES_QUERY_KEY_PREFIX })
    }
  })

  const sdMissing = update?.sdCardPresent === false
  const installable = isInstallableVersionSelected(installableVersions, selectedVersion)
  const busy = isActiveUploadStatus(progress?.status)
  const isDowngrade = isDowngradeSelection(update, selectedVersion)
  const pendingPublishedVersion = getPendingPublishedVersion(update)
  const pendingInstall = firmwareStillPendingInstall(update, progress)
  const uploadedVersionIsLatest = isUploadedVersionLatest(update, progress)
  const selectedReleaseNotes = useMemo(() => getSelectedReleaseNotes(update, selectedVersion), [selectedVersion, update])
  // Two Bambu limitations make a staged package non-flashable; surface both so the
  // upload is never a dead end. The offline floor blocks every version (update
  // online first); a prerequisite hop blocks only the selected target.
  const offlineBlocked = isOfflineUpdateBlocked(update)
  const offlineMinimum = update?.offlineUpdate.minimumVersion ?? null
  const selectedPrerequisite = useMemo(() => getSelectedPrerequisite(update, selectedVersion), [update, selectedVersion])
  const prerequisiteInstallable = selectedPrerequisite
    ? isInstallableVersionSelected(installableVersions, selectedPrerequisite.requiredVersion)
    : false
  // The build's name goes into the sentence in the reader's language; an older server sends only English.
  const prerequisiteLabel = selectedPrerequisite ? trTextOr(selectedPrerequisite.labelText, selectedPrerequisite.label) : ''

  return (
    <Modal open onClose={onClose}>
      <ModalDialog sx={{ maxWidth: 520, width: '100%' }}>
        <ModalClose />
        <DialogTitle>{tr('firmware.dialog.title', { printer: printerName })}</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5}>
            {/* isFetching, not isLoading: a stale-cache initialData render can leave
                the report absent while a refetch is in flight, and isLoading is false
                then: the dialog would sit blank instead of showing the skeleton. */}
            {!update && (
              updatesQuery.isFetching ? (
                <ListSkeleton rows={2} />
              ) : (
                <Typography level="body-sm" textColor="text.tertiary">
                  {tr('firmware.dialog.no-information')}
                </Typography>
              )
            )}

            {update && (
              <>
                <Stack direction="row" spacing={2}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography level="body-xs" textColor="text.tertiary">{tr('firmware.dialog.installed')}</Typography>
                    <Typography level="body-md">{update.currentVersion ?? '–'}</Typography>
                  </Box>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography level="body-xs" textColor="text.tertiary">{tr('firmware.dialog.latest')}</Typography>
                    <Typography level="body-md">{update.latestVersion ?? '–'}</Typography>
                  </Box>
                </Stack>

                {pendingPublishedVersion && (
                  <Alert color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon />}>
                    {update.latestVersion
                      ? tr('firmware.dialog.announced', { announced: pendingPublishedVersion, latest: update.latestVersion })
                      : tr('firmware.dialog.announced-none-available', { announced: pendingPublishedVersion })}
                  </Alert>
                )}

                {offlineBlocked && offlineMinimum && (
                  <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                    <Box>
                      <Typography level="title-sm">{tr('firmware.dialog.update-online-first')}</Typography>
                      <Typography level="body-sm">
                        {update.currentVersion ? (
                          <RichText
                            i18nKey="firmware.dialog.offline-blocked"
                            values={{ current: update.currentVersion, minimum: offlineMinimum }}
                            tags={{ strong: (children) => <strong>{children}</strong> }}
                          />
                        ) : (
                          <RichText
                            i18nKey="firmware.dialog.offline-blocked-unknown-current"
                            values={{ minimum: offlineMinimum }}
                            tags={{ strong: (children) => <strong>{children}</strong> }}
                          />
                        )}
                      </Typography>
                    </Box>
                  </Alert>
                )}

                {moduleFirmware.length > 0 && (
                  <Box>
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mb: 0.5 }}>
                      {tr('firmware.dialog.module-firmware')}
                    </Typography>
                    <Stack spacing={0.25}>
                      {moduleFirmware.map((module) => (
                        <Stack key={module.name} direction="row" spacing={2} justifyContent="space-between" alignItems="baseline">
                          <Typography level="body-sm">{formatModuleLabel(module)}</Typography>
                          <Typography level="body-sm" textColor="text.secondary" sx={{ fontFamily: 'code' }}>
                            {module.version}
                          </Typography>
                        </Stack>
                      ))}
                    </Stack>
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                      {tr('firmware.dialog.module-firmware-note')}
                    </Typography>
                  </Box>
                )}

                {versionsLoadState === 'ready' && (
                  <FormControl size="sm">
                    <FormLabel>{tr('firmware.dialog.version-to-install')}</FormLabel>
                    <Select
                      value={selectedVersion ?? ''}
                      onChange={(_event, value) => {
                        if (typeof value === 'string') setSelectedVersion(value)
                      }}
                    >
                      {installableVersions.map((v) => {
                        const isLatest = v.version === update.latestVersion
                        const isCurrent = v.version === update.currentVersion
                        const label = isLatest && isCurrent
                          ? tr('firmware.dialog.option-latest-installed', { version: v.version })
                          : isLatest
                            ? tr('firmware.dialog.option-latest', { version: v.version })
                            : isCurrent
                              ? tr('firmware.dialog.option-installed', { version: v.version })
                              : v.version
                        return (
                          <Option key={v.version} value={v.version}>
                            {label}
                          </Option>
                        )
                      })}
                    </Select>
                    {isDowngrade && (
                      <Typography level="body-xs" color="warning" sx={{ mt: 0.5 }}>
                        {tr('firmware.dialog.downgrade')}
                      </Typography>
                    )}
                  </FormControl>
                )}

                {versionsLoadState === 'loading' && (
                  <FirmwareLoadingRow label={tr('firmware.dialog.loading-versions')} />
                )}

                {/* Suppressed while offline-blocked: that alert already explains why
                    nothing can be staged, and two alerts for one dead end read as two
                    separate problems. */}
                {versionsLoadState === 'unavailable' && !offlineBlocked && !pendingPublishedVersion && (
                  <Alert color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon />}>
                    {tr('firmware.dialog.no-versions')}
                  </Alert>
                )}

                {!offlineBlocked && selectedPrerequisite && (
                  <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                    <Box>
                      <Typography level="title-sm">{tr('firmware.dialog.install-first', { version: selectedPrerequisite.requiredVersion })}</Typography>
                      <Typography level="body-sm">
                        {prerequisiteInstallable
                          ? (update.currentVersion
                            ? tr('firmware.dialog.prerequisite', { selected: selectedVersion ?? '', current: update.currentVersion, label: prerequisiteLabel, required: selectedPrerequisite.requiredVersion })
                            : tr('firmware.dialog.prerequisite-unknown-current', { selected: selectedVersion ?? '', label: prerequisiteLabel, required: selectedPrerequisite.requiredVersion }))
                          : (update.currentVersion
                            ? tr('firmware.dialog.prerequisite-unavailable', { selected: selectedVersion ?? '', current: update.currentVersion, label: prerequisiteLabel, required: selectedPrerequisite.requiredVersion })
                            : tr('firmware.dialog.prerequisite-unavailable-unknown-current', { selected: selectedVersion ?? '', label: prerequisiteLabel, required: selectedPrerequisite.requiredVersion }))}
                      </Typography>
                      {prerequisiteInstallable && (
                        <Button
                          size="sm"
                          variant="soft"
                          color="warning"
                          sx={{ mt: 1 }}
                          onClick={() => setSelectedVersion(selectedPrerequisite.requiredVersion)}
                        >
                          {tr('firmware.dialog.switch-to', { version: selectedPrerequisite.requiredVersion })}
                        </Button>
                      )}
                    </Box>
                  </Alert>
                )}

                {selectedReleaseNotes && (
                  <Box>
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mb: 0.5 }}>
                      {tr('firmware.dialog.release-notes', { version: selectedVersion ?? '' })}
                    </Typography>
                    <FirmwareReleaseNotes markdown={selectedReleaseNotes} />
                  </Box>
                )}

                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('firmware.dialog.upload-explainer')}
                </Typography>

                {!canManagePrinters && (
                  <Alert color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon />}>
                    {tr('firmware.dialog.permission-required')}
                  </Alert>
                )}

                {update && !update.online && (
                  <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                    {tr('firmware.dialog.offline')}
                  </Alert>
                )}
                {sdMissing && (
                  <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                    {tr('firmware.dialog.no-sd-card')}
                  </Alert>
                )}

                {pendingInstall && (
                  <Alert color={uploadedVersionIsLatest ? 'success' : 'warning'} variant="soft" startDecorator={uploadedVersionIsLatest ? <CheckCircleOutlineRoundedIcon /> : <WarningAmberRoundedIcon />}>
                    {!uploadedVersionIsLatest && update?.latestVersion
                      ? tr('firmware.dialog.pending-install-then-latest', { version: progress?.firmwareVersion ?? '', latest: update.latestVersion })
                      : tr('firmware.dialog.pending-install', { version: progress?.firmwareVersion ?? '' })}
                  </Alert>
                )}

                {progress && progress.status !== 'idle' && !(pendingInstall && progress.status === 'complete') && (
                  <Stack spacing={0.5}>
                    <Typography level="body-xs" textColor="text.secondary">
                      {trTextOr(progress.messageText, progress.message) || progress.status}
                    </Typography>
                    {(progress.status === 'downloading' || progress.status === 'uploading') && (
                      <ProgressBar value={progress.progress} />
                    )}
                    {progress.status === 'cancelled' && (
                      <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>{trTextOr(progress.messageText, progress.message)}</Alert>
                    )}
                    {progress.status === 'error' && progress.error && (
                      <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>{trTextOr(progress.errorText, progress.error)}</Alert>
                    )}
                    {progress.status === 'complete' && (
                      <Alert color="success" variant="soft" startDecorator={<CheckCircleOutlineRoundedIcon />}>{trTextOr(progress.messageText, progress.message)}</Alert>
                    )}
                  </Stack>
                )}
              </>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose}>
            {tr('common.close')}
          </Button>
          {canManagePrinters && busy ? (
            <Button
              variant="plain"
              color="danger"
              loading={cancelUpload.isPending}
              onClick={() => cancelUpload.mutate()}
            >
              {tr('firmware.dialog.cancel-upload')}
            </Button>
          ) : canManagePrinters ? (
            <Button
              color={isDowngrade ? 'warning' : 'primary'}
              disabled={!update || !update.online || !installable || sdMissing || offlineBlocked || Boolean(selectedPrerequisite) || cancelUpload.isPending || !selectedVersion}
              loading={startUpload.isPending}
              onClick={() => {
                if (selectedVersion) startUpload.mutate(selectedVersion)
              }}
            >
              {selectedVersion ? tr('firmware.dialog.upload-version', { version: selectedVersion }) : tr('firmware.dialog.upload')}
            </Button>
          ) : null}
        </DialogActions>
      </ModalDialog>
    </Modal>
  )
}

function FirmwareUpdateChip({ printerId, printerName }: { printerId: string; printerName: string }) {
  const { canViewPrinters, loading, scopeKey } = useFirmwarePermissions()
  useFirmwareProgressSync()
  useFirmwareUpdatesInvalidation(printerId)
  const updatesQuery = useUpdatesQuery(scopeKey)
  const progress = useUploadProgress(printerId)
  const [open, setOpen] = useState(false)
  const update = updatesQuery.data?.updates.find((u) => u.printerId === printerId)
  const showChip = shouldShowFirmwareUpdateChip(update, progress)
  if (loading || !canViewPrinters) return null
  if (!showChip) return null
  return (
    <>
      <Chip
        size="sm"
        variant="soft"
        color={firmwareChipColor(update, progress)}
        onClick={() => setOpen(true)}
        sx={{ flexShrink: 0, cursor: 'pointer' }}
      >
        {formatFirmwareChipLabel(update, progress)}
      </Chip>
      {open && (
        <FirmwareUpdateDetailsDialog
          printerId={printerId}
          printerName={printerName}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function FirmwareUpdateMenuItem({ printerId, isOnline }: { printerId: string; isOnline: boolean }) {
  const { tr } = useTr()
  const { canViewPrinters, loading } = useFirmwarePermissions()

  if (loading || !canViewPrinters) return null

  // Firmware can only be uploaded to a reachable printer, so gate the action on
  // online state the same way the core printer-card menu items do (visible but
  // disabled when offline).
  return (
    <MenuItem disabled={!isOnline} onClick={() => requestFirmwareDialogOpen(printerId)}>
      {tr('firmware.menu.firmware-updates')}
    </MenuItem>
  )
}

function FirmwareUpdateDialogLauncher({ printerId, printerName }: { printerId: string; printerName: string }) {
  const { canViewPrinters, loading } = useFirmwarePermissions()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    return subscribeToFirmwareDialogOpen(printerId, () => setOpen(true))
  }, [printerId])

  if (loading || !canViewPrinters || !open) return null

  return (
    <FirmwareUpdateDetailsDialog
      printerId={printerId}
      printerName={printerName}
      onClose={() => setOpen(false)}
    />
  )
}

export const firmwareUpdatesPlugin: WebPlugin = {
  name: 'firmware-updates',
  version: '0.1.0',
  description: 'Notify when Bambu Lab firmware updates are available and upload them to the printer\'s SD card.',
  slots: [
    {
      name: 'printer.card.headerChips',
      component: ({ printerId, printerName }) => {
        if (typeof printerId !== 'string' || typeof printerName !== 'string') return null
        return <FirmwareUpdateChip printerId={printerId} printerName={printerName} />
      }
    },
    {
      name: 'printer.card.menuItems',
      component: ({ printerId, printerName, isOnline }) => {
        if (typeof printerId !== 'string' || typeof printerName !== 'string') return null
        return <FirmwareUpdateMenuItem printerId={printerId} isOnline={isOnline === true} />
      }
    },
    {
      name: 'printer.card.dialogs',
      component: ({ printerId, printerName }) => {
        if (typeof printerId !== 'string' || typeof printerName !== 'string') return null
        return <FirmwareUpdateDialogLauncher printerId={printerId} printerName={printerName} />
      }
    }
  ]
}

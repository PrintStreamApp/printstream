import React from 'react'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import ArticleRoundedIcon from '@mui/icons-material/ArticleRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import HubRoundedIcon from '@mui/icons-material/HubRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import WarningRoundedIcon from '@mui/icons-material/WarningRounded'
import { Alert, Box, Button, Card, CardContent, Chip, DialogTitle, Divider, FormControl, FormLabel, Input, ModalClose, Sheet, Stack, Typography } from '@mui/joy'
import {
  type BridgeListResponse,
  type BridgeStandaloneDownloadsResponse,
  type BridgeResponse,
  type BridgeSummary,
  type BridgeDebugCaptureStatus,
  type BridgeSystemLogEntry,
  type BridgeSystemLogsResult,
  type BridgeTestResponse,
  type BridgeUpdateActionResponse,
  extractErrorMessage
} from '@printstream/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PageSectionHeading, pageSectionStackSpacing } from '../dashboard/PageSectionHeading'
import { apiFetch } from '../../lib/apiClient'
import { buildApiUrl } from '../../lib/apiUrl'
import { getBrowserEnv } from '../../lib/browserEnv'
import { detectBridgePlatformKey, placeholderBridgeDownloads } from '../../lib/bridgePlatform'
import { invalidateBridgeQueries } from '../../lib/bridgeQueryInvalidation'
import { consumePendingBridgeConnectCode } from '../../lib/pendingBridgeConnect'
import { formatDateTime } from '../../lib/time'
import { formatBridgeUpdateStatus } from '../../lib/bridgeUpdateStatus'
import { bridgeCrashChip } from '../../lib/bridgeCrashHealth'
import { BackAwareModal } from '../BackAwareModal'
import { BridgeBackupsSection } from './BridgeBackupsSection'
import { BridgeInstallCard } from '../BridgeInstallCard'
import { ClearBridgeCrashHistoryButton } from '../ClearBridgeCrashHistoryButton'
import { ConnectivityGuideButton } from '../ConnectivityGuideButton'
import { ConfirmActionDialog } from '../ConfirmActionDialog'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import { trTextOr, useTr } from '../../localization/i18n'

export function BridgeSettingsSection() {
  const { tr } = useTr()
  const [detectedPlatformKey, setDetectedPlatformKey] = React.useState<string | null>(null)
  const [connectOpen, setConnectOpen] = React.useState(false)
  const [initialConnectCode, setInitialConnectCode] = React.useState<string | null>(null)
  // A connect-bridge deep link lands here with the code stashed in session
  // storage; open the connect dialog with it pre-filled.
  React.useEffect(() => {
    const stashedCode = consumePendingBridgeConnectCode()
    if (!stashedCode) return
    setInitialConnectCode(stashedCode)
    setConnectOpen(true)
  }, [])
  const bridgesQuery = useQuery({
    queryKey: ['settings-bridges'],
    queryFn: ({ signal }) => apiFetch<BridgeListResponse>('/api/bridges', { signal })
  })
  const downloadsQuery = useQuery({
    queryKey: ['bridge-downloads'],
    queryFn: ({ signal }) => apiFetch<BridgeStandaloneDownloadsResponse>('/api/bridges/downloads', { signal }),
    staleTime: 5 * 60 * 1000
  })
  React.useEffect(() => {
    let cancelled = false
    void detectBridgePlatformKey().then((platformKey) => {
      if (!cancelled) setDetectedPlatformKey(platformKey)
    })
    return () => { cancelled = true }
  }, [])
  const realBridgeDownloads = downloadsQuery.data?.downloads ?? []
  // In dev, fall back to a placeholder set so the install UI is visible even
  // when no real bridge build is published.
  const bridgeDownloads = realBridgeDownloads.length > 0
    ? realBridgeDownloads
    : (getBrowserEnv().devMode ? placeholderBridgeDownloads() : [])
  const bridges = bridgesQuery.data?.bridges ?? []
  // The origin a bridge registers with is this PrintStream server's public URL,
  // i.e. the site the operator is viewing now: pre-fill the Docker snippet with it.
  const bridgeServerUrl = typeof window !== 'undefined' ? window.location.origin : 'https://your-server.example.com'
  const listError = bridgesQuery.error ? extractErrorMessage(bridgesQuery.error) : null

  const openConnectDialog = () => {
    setInitialConnectCode(null)
    setConnectOpen(true)
  }

  return (
    <Stack spacing={pageSectionStackSpacing}>
      <Alert color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon />}>
        <Stack
          direction="row"
          useFlexGap
          flexWrap="wrap"
          spacing={1.5}
          alignItems="center"
          sx={{ flex: 1 }}
        >
          <Stack spacing={0.25} sx={{ flex: '1 1 260px' }}>
            <Typography level="title-sm">{tr('bridges.about.title')}</Typography>
            <Typography level="body-sm">
              {tr('bridges.about.body')}
            </Typography>
          </Stack>
          <ConnectivityGuideButton sx={{ ml: 'auto' }} />
        </Stack>
      </Alert>

      <Stack spacing={1.25}>
        <PageSectionHeading
          icon={<DownloadRoundedIcon />}
          title={tr('bridges.install.title')}
          description={tr('bridges.install.description')}
        />
        <BridgeInstallCard
          downloads={bridgeDownloads}
          detectedPlatformKey={detectedPlatformKey}
          serverUrl={bridgeServerUrl}
          serverUrlOverride={downloadsQuery.data?.serverUrlOverride ?? null}
          unavailableReason={downloadsQuery.data?.unavailableReason ?? null}
        />
      </Stack>

      <Stack spacing={1.25}>
        <PageSectionHeading
          icon={<HubRoundedIcon />}
          title={tr('bridges.list.title')}
          description={tr('bridges.list.description')}
          count={bridges.length}
          actions={(
            <Button size="sm" startDecorator={<AddRoundedIcon />} onClick={openConnectDialog}>
              {tr('bridges.connect.action')}
            </Button>
          )}
        />

        {listError && <Alert color="danger">{listError}</Alert>}
        {!listError && bridges.length === 0 ? (
          <Alert color="neutral">{tr('bridges.list.empty')}</Alert>
        ) : (
          <Stack spacing={1}>
            {bridges.map((bridge) => (
              <BridgeSettingsRow key={bridge.id} bridge={bridge} />
            ))}
          </Stack>
        )}
      </Stack>

      {connectOpen && (
        <ConnectBridgeDialog initialCode={initialConnectCode} onClose={() => setConnectOpen(false)} />
      )}
    </Stack>
  )
}

/** Modal form for pairing a bridge by its connect code. */
function ConnectBridgeDialog({ initialCode, onClose }: { initialCode: string | null; onClose: () => void }) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [connectCode, setConnectCode] = React.useState(initialCode ?? '')
  const [bridgeName, setBridgeName] = React.useState('')
  const connectBridge = useMutation({
    mutationFn: () => apiFetch<BridgeResponse>('/api/bridges/connect', {
      method: 'POST',
      body: {
        connectCode: connectCode.trim(),
        ...(bridgeName.trim() ? { name: bridgeName.trim() } : {})
      }
    }),
    onSuccess: async () => {
      await invalidateBridgeQueries(queryClient)
      onClose()
    }
  })
  const connectError = connectBridge.error ? extractErrorMessage(connectBridge.error) : null

  return (
    <BackAwareModal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 460 } }}>
        <ModalClose />
        <DialogTitle>{tr('bridges.connect.action')}</DialogTitle>
        <ScrollableDialogBody sx={{ mt: 1, p: 0 }}>
          <Stack spacing={1.25}>
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('bridges.connect.intro')}
            </Typography>
            {initialCode && (
              <Alert color="primary" variant="soft">
                {tr('bridges.connect.prefilled')}
              </Alert>
            )}
            <FormControl>
              <FormLabel>{tr('bridges.connect.code')}</FormLabel>
              <Input
                autoFocus={!initialCode}
                value={connectCode}
                onChange={(event) => setConnectCode(event.target.value)}
              />
            </FormControl>
            <FormControl>
              <FormLabel>{tr('bridges.name')}</FormLabel>
              <Input
                autoFocus={Boolean(initialCode)}
                value={bridgeName}
                onChange={(event) => setBridgeName(event.target.value)}
                placeholder={tr('bridges.connect.name-placeholder')}
              />
            </FormControl>
            {connectError && <Alert color="danger">{connectError}</Alert>}
          </Stack>
        </ScrollableDialogBody>
        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1.5 }}>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button
            loading={connectBridge.isPending}
            disabled={!connectCode.trim()}
            onClick={() => connectBridge.mutate()}
          >
            {tr('bridges.connect.submit')}
          </Button>
        </Stack>
      </ScrollableModalDialog>
    </BackAwareModal>
  )
}

const BRIDGE_UPDATE_ATTENTION_STATUSES = new Set<string>([
  'updateAvailable',
  'updateRequired',
  'updateHeldBack',
  'imageUpdateRequired',
  'runnerUpdateRequired'
])

/** Compact bridge summary; the full details and actions live in a Manage dialog. */
function BridgeSettingsRow({ bridge }: { bridge: BridgeSummary }) {
  const { tr } = useTr()
  const [detailsOpen, setDetailsOpen] = React.useState(false)
  const online = bridge.connectionStats.connected
  const needsUpdate = BRIDGE_UPDATE_ATTENTION_STATUSES.has(bridge.update.status)
  const crashChip = bridgeCrashChip(bridge.crash)
  const printerLabel = tr('bridges.printer-count', { count: bridge.printerCount })
  return (
    <>
      <Card variant="outlined">
        <CardContent>
          <Stack direction="row" spacing={1.5} alignItems="center" justifyContent="space-between">
            <Stack direction="row" spacing={1.5} alignItems="center" sx={{ minWidth: 0 }}>
              <HubRoundedIcon />
              <Stack sx={{ minWidth: 0 }}>
                <Typography level="title-sm" noWrap>{bridge.name}</Typography>
                <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap sx={{ mt: 0.25 }}>
                  <Chip size="sm" variant="soft" color={online ? 'success' : 'neutral'}>
                    {online ? tr('bridges.status.online') : tr('printer.stage.offline')}
                  </Chip>
                  <Chip size="sm" variant="soft" color="neutral">{printerLabel}</Chip>
                  {needsUpdate && <Chip size="sm" variant="soft" color="primary">{tr('bridges.update-available')}</Chip>}
                  {crashChip && <Chip size="sm" variant="soft" color={crashChip.color}>{crashChip.label}</Chip>}
                </Stack>
              </Stack>
            </Stack>
            <Button size="sm" variant="outlined" onClick={() => setDetailsOpen(true)} sx={{ flexShrink: 0 }}>
              {tr('bridges.manage')}
            </Button>
          </Stack>
        </CardContent>
      </Card>
      {detailsOpen && <BridgeDetailsDialog bridge={bridge} onClose={() => setDetailsOpen(false)} />}
    </>
  )
}

/** Compact label/value pair used in the bridge details grid. */
function BridgeDetail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography level="body-xs" textColor="text.tertiary">{label}</Typography>
      <Typography level="body-sm" sx={{ wordBreak: 'break-word' }}>{value}</Typography>
    </Box>
  )
}

/** Manage dialog: rename, full status/build details, and maintenance actions. */
function BridgeDetailsDialog({ bridge, onClose }: { bridge: BridgeSummary; onClose: () => void }) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [name, setName] = React.useState(bridge.name)
  const [removeOpen, setRemoveOpen] = React.useState(false)
  const [logsOpen, setLogsOpen] = React.useState(false)
  const [lastTestResult, setLastTestResult] = React.useState<BridgeTestResponse | null>(null)
  const [lastUpdateResult, setLastUpdateResult] = React.useState<BridgeUpdateActionResponse | null>(null)
  const renameBridge = useMutation({
    mutationFn: () => apiFetch<BridgeResponse>(`/api/bridges/${encodeURIComponent(bridge.id)}`, {
      method: 'PATCH',
      body: { name: name.trim() }
    }),
    onSuccess: async () => {
      await invalidateBridgeQueries(queryClient)
    }
  })
  const removeBridge = useMutation({
    mutationFn: () => apiFetch<void>(`/api/bridges/${encodeURIComponent(bridge.id)}`, {
      method: 'DELETE'
    }),
    onSuccess: async () => {
      setRemoveOpen(false)
      await invalidateBridgeQueries(queryClient)
      onClose()
    }
  })
  const testBridge = useMutation({
    mutationFn: () => apiFetch<BridgeTestResponse>(`/api/bridges/${encodeURIComponent(bridge.id)}/test`, {
      method: 'POST'
    }),
    onSuccess: async (result) => {
      setLastTestResult(result)
      await invalidateBridgeQueries(queryClient)
    }
  })
  const checkBridgeUpdate = useMutation({
    mutationFn: () => apiFetch<BridgeUpdateActionResponse>(`/api/bridges/${encodeURIComponent(bridge.id)}/update/check`, {
      method: 'POST'
    }),
    onSuccess: async (result) => {
      setLastUpdateResult(result)
      await invalidateBridgeQueries(queryClient)
    }
  })
  const startBridgeUpdate = useMutation({
    mutationFn: () => apiFetch<BridgeUpdateActionResponse>(`/api/bridges/${encodeURIComponent(bridge.id)}/update/start`, {
      method: 'POST'
    }),
    onSuccess: async (result) => {
      setLastUpdateResult(result)
      await invalidateBridgeQueries(queryClient)
    }
  })
  const startCapture = useMutation({
    mutationFn: () => apiFetch<BridgeDebugCaptureStatus>(`/api/bridges/${encodeURIComponent(bridge.id)}/debug-capture/start`, {
      method: 'POST',
      body: {}
    }),
    onSuccess: async () => {
      await invalidateBridgeQueries(queryClient)
    }
  })
  const stopCapture = useMutation({
    mutationFn: () => apiFetch<BridgeDebugCaptureStatus>(`/api/bridges/${encodeURIComponent(bridge.id)}/debug-capture/stop`, {
      method: 'POST'
    }),
    onSuccess: async () => {
      await invalidateBridgeQueries(queryClient)
    }
  })
  const renameError = renameBridge.error ? extractErrorMessage(renameBridge.error) : null
  const testError = testBridge.error ? extractErrorMessage(testBridge.error) : null
  const captureError = startCapture.error
    ? extractErrorMessage(startCapture.error)
    : stopCapture.error
      ? extractErrorMessage(stopCapture.error)
      : null
  const capture = bridge.debugCapture
  const updateError = checkBridgeUpdate.error
    ? extractErrorMessage(checkBridgeUpdate.error)
    : startBridgeUpdate.error
      ? extractErrorMessage(startBridgeUpdate.error)
      : null
  const removeError = removeBridge.error ? extractErrorMessage(removeBridge.error) : null
  const online = bridge.connectionStats.connected
  const crashChip = bridgeCrashChip(bridge.crash)
  const lastCrashLabel = bridge.crash.lastCrashAt ? new Date(bridge.crash.lastCrashAt).toLocaleString() : null
  const lastSeenLabel = bridge.lastSeenAt ? new Date(bridge.lastSeenAt).toLocaleString() : tr('bridges.details.not-seen')
  const connectedAtLabel = bridge.connectionStats.connectedAt ? new Date(bridge.connectionStats.connectedAt).toLocaleString() : null
  const updateStatusLabel = formatBridgeUpdateStatus(bridge.update.status)
  const needsUpdate = BRIDGE_UPDATE_ATTENTION_STATUSES.has(bridge.update.status)
  const currentBuildName = bridge.update.currentBuildRevision ?? bridge.update.currentReleaseFingerprint?.slice(0, 12) ?? null
  const latestBuildName = bridge.update.latestBuildRevision ?? bridge.update.latestReleaseFingerprint?.slice(0, 12) ?? null
  const showsLatestBuild = Boolean(latestBuildName) && bridge.update.latestReleaseFingerprint !== bridge.update.currentReleaseFingerprint
  const latestBuildValue = latestBuildName
    ? `${latestBuildName.slice(0, 12)}${bridge.update.latestReleasedAt ? ` (${new Date(bridge.update.latestReleasedAt).toLocaleDateString()})` : ''}`
    : null
  const lastTestLabel = lastTestResult
    ? tr('bridges.test.result', { ms: lastTestResult.responseTimeMs, time: new Date(lastTestResult.respondedAt).toLocaleString() })
    : null
  const lastUpdateLabel = lastUpdateResult ? trTextOr(lastUpdateResult.messageText, lastUpdateResult.message) : null
  const updateActionPending = checkBridgeUpdate.isPending || startBridgeUpdate.isPending
  const bridgeActionPending = renameBridge.isPending || removeBridge.isPending || testBridge.isPending || updateActionPending
  // A manual command on `updateAvailable` means this bridge updates by image
  // pull (see the API's bridge-update-policy): the in-app update action could
  // only re-answer "pull manually", so keep the button on "Check for updates".
  const canStartBridgeUpdate = bridge.update.status !== 'current' &&
    bridge.update.status !== 'imageUpdateRequired' &&
    bridge.update.status !== 'runnerUpdateRequired' &&
    !(bridge.update.status === 'updateAvailable' && bridge.update.manualUpdateCommand)
  const printerLabel = tr('bridges.printer-count', { count: bridge.printerCount })
  const attachedPrinterLabel = tr('bridges.remove.unassigned', { count: bridge.printerCount })

  return (
    <>
      <BackAwareModal open onClose={onClose}>
        <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 520 } }}>
          <ModalClose />
          <DialogTitle>{bridge.name}</DialogTitle>
          <ScrollableDialogBody sx={{ mt: 1, p: 0 }}>
            <Stack spacing={1.5}>
              <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                <Chip size="sm" variant="soft" color={online ? 'success' : 'neutral'}>{online ? tr('bridges.status.online') : tr('printer.stage.offline')}</Chip>
                <Chip size="sm" variant="soft" color="neutral">{printerLabel}</Chip>
                <Chip size="sm" variant="soft" color={needsUpdate ? 'primary' : 'neutral'}>{updateStatusLabel}</Chip>
                {crashChip && <Chip size="sm" variant="soft" color={crashChip.color}>{crashChip.label}</Chip>}
              </Stack>

              {crashChip && (
                <Alert color={crashChip.color} variant="soft" startDecorator={<WarningRoundedIcon />}>
                  <Stack sx={{ minWidth: 0 }}>
                    <Typography level="title-sm">
                      {crashChip.state === 'looping' ? tr('bridges.crash.looping-title') : tr('bridges.crash.recent-title')}
                    </Typography>
                    <Typography level="body-sm">
                      {lastCrashLabel
                        ? tr('bridges.crash.summary-recent', { count: bridge.crash.recentCrashCount, when: lastCrashLabel })
                        : tr('bridges.crash.summary', { count: bridge.crash.recentCrashCount })}
                    </Typography>
                    {bridge.crash.lastReason && (
                      <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5, wordBreak: 'break-word' }}>
                        {bridge.crash.lastReason}
                      </Typography>
                    )}
                    <Stack sx={{ mt: 1 }}>
                      <ClearBridgeCrashHistoryButton
                        bridgeId={bridge.id}
                        color={crashChip.color}
                        disabled={bridgeActionPending}
                      />
                    </Stack>
                  </Stack>
                </Alert>
              )}

              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'flex-end' }}>
                <FormControl sx={{ flex: 1 }}>
                  <FormLabel>{tr('bridges.name')}</FormLabel>
                  <Input value={name} onChange={(event) => setName(event.target.value)} disabled={removeBridge.isPending} />
                </FormControl>
                <Button
                  variant="outlined"
                  loading={renameBridge.isPending}
                  disabled={removeBridge.isPending || !name.trim() || name.trim() === bridge.name}
                  onClick={() => renameBridge.mutate()}
                >
                  {tr('bridges.save-name')}
                </Button>
              </Stack>

              <Divider />

              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, columnGap: 2, rowGap: 1 }}>
                <BridgeDetail label={tr('bridges.details.printers-attached')} value={bridge.printerCount} />
                <BridgeDetail label={tr('bridges.details.last-seen')} value={lastSeenLabel} />
                <BridgeDetail label={tr('bridges.details.build')} value={currentBuildName ?? tr('bridges.details.unknown')} />
                {showsLatestBuild && latestBuildValue && <BridgeDetail label={tr('bridges.details.latest-build')} value={latestBuildValue} />}
                <BridgeDetail label={tr('bridges.details.runner')} value={bridge.update.runnerAbiVersion ?? tr('bridges.details.unknown')} />
                <BridgeDetail label={tr('bridges.details.protocol')} value={bridge.update.protocolVersion ?? tr('bridges.details.unknown')} />
                {connectedAtLabel && <BridgeDetail label={tr('bridges.details.connected-since')} value={connectedAtLabel} />}
                <BridgeDetail label={tr('bridges.details.pending-rpcs')} value={bridge.connectionStats.pendingRpcCount} />
                <BridgeDetail label={tr('bridges.details.camera-watches')} value={bridge.connectionStats.activeCameraWatchCount} />
                <BridgeDetail label={tr('bridges.details.active-transfers')} value={bridge.connectionStats.activePrinterFtpCount} />
                {lastCrashLabel && <BridgeDetail label={tr('bridges.details.last-crash')} value={lastCrashLabel} />}
                {bridge.crash.recentCrashCount > 0 && <BridgeDetail label={tr('bridges.details.recent-crashes')} value={bridge.crash.recentCrashCount} />}
              </Box>

              <Divider />

              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} flexWrap="wrap" useFlexGap>
                <Button
                  variant="outlined"
                  loading={testBridge.isPending}
                  disabled={renameBridge.isPending || removeBridge.isPending}
                  onClick={() => {
                    testBridge.reset()
                    testBridge.mutate()
                  }}
                >
                  {tr('bridges.test.action')}
                </Button>
                <Button
                  variant="outlined"
                  startDecorator={<ArticleRoundedIcon />}
                  disabled={!online || bridgeActionPending}
                  onClick={() => setLogsOpen(true)}
                >
                  {tr('bridges.logs.action')}
                </Button>
                {/* One button: check for updates until one is found, then update.
                    There's nothing to update until a check confirms one, so the
                    action flips to "Update bridge" only once an applicable update
                    is known. */}
                {canStartBridgeUpdate ? (
                  <Button
                    variant="outlined"
                    loading={startBridgeUpdate.isPending}
                    disabled={bridgeActionPending}
                    onClick={() => {
                      startBridgeUpdate.reset()
                      checkBridgeUpdate.reset()
                      startBridgeUpdate.mutate()
                    }}
                  >
                    {tr('bridges.update.action')}
                  </Button>
                ) : (
                  <Button
                    variant="outlined"
                    loading={checkBridgeUpdate.isPending}
                    disabled={bridgeActionPending}
                    onClick={() => {
                      checkBridgeUpdate.reset()
                      startBridgeUpdate.reset()
                      checkBridgeUpdate.mutate()
                    }}
                  >
                    {tr('bridges.update.check')}
                  </Button>
                )}
              </Stack>

              <Divider />

              <BridgeBackupsSection bridge={bridge} actionsDisabled={bridgeActionPending} />

              <Divider />

              <Stack spacing={1}>
                <Box>
                  <Typography level="title-sm">{tr('bridges.capture.title')}</Typography>
                  <Typography level="body-xs" textColor="text.tertiary">
                    {tr('bridges.capture.description')}
                  </Typography>
                </Box>
                {capture.active && (
                  <Typography level="body-xs">
                    {tr('bridges.capture.recording', { count: capture.frameCount, frames: capture.frameCount.toLocaleString() })}
                    {capture.droppedFrames > 0 ? tr('bridges.capture.dropped', { dropped: capture.droppedFrames.toLocaleString() }) : ''}
                    {capture.truncated ? tr('bridges.capture.size-limit') : ''}.
                  </Typography>
                )}
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} flexWrap="wrap" useFlexGap>
                  {capture.active ? (
                    <Button
                      variant="outlined"
                      color="primary"
                      loading={stopCapture.isPending}
                      disabled={bridgeActionPending}
                      onClick={() => {
                        stopCapture.reset()
                        stopCapture.mutate()
                      }}
                    >
                      {tr('bridges.capture.stop')}
                    </Button>
                  ) : (
                    <Button
                      variant="outlined"
                      loading={startCapture.isPending}
                      disabled={!online || bridgeActionPending}
                      onClick={() => {
                        startCapture.reset()
                        startCapture.mutate()
                      }}
                    >
                      {tr('bridges.capture.start')}
                    </Button>
                  )}
                  <Button
                    variant="outlined"
                    color="neutral"
                    component="a"
                    href={buildApiUrl(`/api/bridges/${encodeURIComponent(bridge.id)}/debug-capture/download`)}
                    download={`traffic-${bridge.name}.jsonl`}
                    disabled={!online || !capture.hasCapture}
                  >
                    {tr('bridges.capture.download')}
                  </Button>
                </Stack>
              </Stack>

              {captureError && <Alert color="danger">{captureError}</Alert>}
              {renameError && <Alert color="danger">{renameError}</Alert>}
              {testError && <Alert color="danger">{testError}</Alert>}
              {updateError && <Alert color="danger">{updateError}</Alert>}
              {bridge.update.lastError && <Alert color="warning">{trTextOr(bridge.update.lastErrorText, bridge.update.lastError)}</Alert>}
              {bridge.update.manualUpdateCommand && (
                <Alert color="warning">
                  {bridge.update.status === 'updateAvailable'
                    ? tr('bridges.update.image-pull')
                    : tr('bridges.update.manual-required')}
                  {bridge.update.manualUpdateCommand}
                </Alert>
              )}
              {lastTestLabel && <Alert color="success">{lastTestLabel}</Alert>}
              {lastUpdateLabel && <Alert color="neutral">{lastUpdateLabel}</Alert>}
            </Stack>
          </ScrollableDialogBody>
          <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center" sx={{ pt: 1.5 }}>
            <Button
              variant="outlined"
              color="danger"
              disabled={bridgeActionPending}
              onClick={() => {
                removeBridge.reset()
                setRemoveOpen(true)
              }}
            >
              {tr('bridges.remove.action')}
            </Button>
            <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.close')}</Button>
          </Stack>
        </ScrollableModalDialog>
      </BackAwareModal>

      <ConfirmActionDialog
        open={removeOpen}
        title={tr('bridges.remove.title', { name: bridge.name })}
        description={(
          <Stack spacing={1}>
            <Typography level="body-sm">
              {tr('bridges.remove.description')}
            </Typography>
            {bridge.printerCount > 0 && (
              <Typography level="body-sm" textColor="text.tertiary">
                {attachedPrinterLabel}
              </Typography>
            )}
          </Stack>
        )}
        confirmLabel={tr('bridges.remove.action')}
        pending={removeBridge.isPending}
        error={removeError}
        onClose={() => {
          removeBridge.reset()
          setRemoveOpen(false)
        }}
        onConfirm={() => removeBridge.mutate()}
      />

      {logsOpen && <BridgeLogsDialog bridge={bridge} onClose={() => setLogsOpen(false)} />}
    </>
  )
}

/** Bridge log level chip color, matching the Logs view conventions. */
function bridgeLogLevelColor(level: BridgeSystemLogEntry['level']): 'neutral' | 'warning' | 'danger' | 'primary' {
  switch (level) {
    case 'error': return 'danger'
    case 'warn': return 'warning'
    case 'debug': return 'neutral'
    default: return 'primary'
  }
}

/**
 * Live tail of the bridge's recent console output, fetched over the bridge RPC.
 * This is the only way to see bridge diagnostics on native builds, where the
 * console stream is otherwise hidden in an on-disk service log file.
 */
function BridgeLogsDialog({ bridge, onClose }: { bridge: BridgeSummary; onClose: () => void }) {
  const { tr } = useTr()
  const logsQuery = useQuery({
    queryKey: ['bridge-logs', bridge.id],
    queryFn: ({ signal }) => apiFetch<BridgeSystemLogsResult>(`/api/bridges/${encodeURIComponent(bridge.id)}/logs`, { signal }),
    refetchInterval: 5_000
  })
  // Newest-first for display; the RPC returns oldest-first.
  const ordered = React.useMemo(() => [...(logsQuery.data?.entries ?? [])].reverse(), [logsQuery.data])
  const loadError = logsQuery.error ? extractErrorMessage(logsQuery.error) : null

  return (
    <BackAwareModal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 640 } }}>
        <ModalClose />
        <DialogTitle>{tr('bridges.logs.title', { name: bridge.name })}</DialogTitle>
        <ScrollableDialogBody sx={{ mt: 1, p: 0 }}>
          <Stack spacing={1.25}>
            <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center">
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('bridges.logs.summary', { count: ordered.length })}
              </Typography>
              <Button size="sm" variant="plain" loading={logsQuery.isFetching} onClick={() => logsQuery.refetch()}>
                {tr('printer.card.refresh')}
              </Button>
            </Stack>
            {loadError && <Alert color="danger">{loadError}</Alert>}
            {!loadError && ordered.length === 0 && (
              <Alert color="neutral">{logsQuery.isLoading ? tr('bridges.logs.loading') : tr('bridges.logs.empty')}</Alert>
            )}
            {ordered.length > 0 && (
              <Sheet
                variant="outlined"
                sx={{ borderRadius: 'md', overflow: 'hidden', fontFamily: 'monospace', fontSize: 'xs' }}
              >
                <Stack divider={<Box sx={{ borderTop: '1px solid var(--joy-palette-neutral-800)' }} />}>
                  {ordered.map((entry, index) => (
                    <Stack key={`${entry.timestamp}-${index}`} spacing={0.5} sx={{ p: 1 }}>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
                        <Typography level="body-xs" textColor="text.tertiary">{formatDateTime(entry.timestamp)}</Typography>
                        <Chip size="sm" variant="soft" color={bridgeLogLevelColor(entry.level)}>{entry.level}</Chip>
                      </Stack>
                      <Typography level="body-xs" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                        {entry.message}
                      </Typography>
                    </Stack>
                  ))}
                </Stack>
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

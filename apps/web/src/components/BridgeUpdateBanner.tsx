import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Box, Button, Chip, Stack, Typography } from '@mui/joy'
import {
  bridgeUpdateBlocksPrinting,
  bridgeUpdateNeedsAttention,
  bridgeUpdateSupportsInAppUpdate,
  extractErrorMessage,
  type BridgeListResponse,
  type BridgeSummary,
  type BridgeUpdateActionResponse
} from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { invalidateBridgeQueries } from '../lib/bridgeQueryInvalidation'
import { formatBridgeUpdateStatus } from '../lib/bridgeUpdateStatus'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { trTextOr, useTr } from '../localization/i18n'

/**
 * Cross-page notice for bridges that need updating. Mounted once above workspace page
 * content so an out-of-date bridge is surfaced wherever the operator is, not only in
 * settings, with an in-place "Update bridge" action. Bridges whose status blocks
 * printing are shown in danger; the server also refuses to dispatch through them
 * (see `print-dispatcher.ts`), so this banner is the user-facing half of that gate.
 *
 * Renders nothing when no bridge needs attention, or when the bridges list is
 * unavailable (e.g. the viewer lacks settings access): the server guard still
 * protects the print path in that case.
 */
export function BridgeUpdateBanner() {
  const bridgesQuery = useQuery({
    queryKey: ['bridges'],
    queryFn: ({ signal }) => apiFetch<BridgeListResponse>('/api/bridges', { signal }),
    retry: false,
    staleTime: 30_000
  })

  const bridges = (bridgesQuery.data?.bridges ?? []).filter((bridge) => bridgeUpdateNeedsAttention(bridge.update.status))
  if (bridges.length === 0) return null

  return (
    <Stack spacing={1} sx={{ mb: 2 }}>
      {bridges.map((bridge) => (
        <BridgeUpdateBannerItem key={bridge.id} bridge={bridge} />
      ))}
    </Stack>
  )
}

function BridgeUpdateBannerItem({ bridge }: { bridge: BridgeSummary }) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  // In managed-bridge mode the operator never thinks about a "bridge"; the
  // bundled printer connection service drifts only when the containers are
  // rebuilt out of step, so the copy stays service-oriented.
  const { managedBridge } = useRuntimePolicy()
  const status = bridge.update.status
  const blocks = bridgeUpdateBlocksPrinting(status)
  // When the server hands out a manual command for `updateAvailable`, this
  // bridge updates by image pull (see `resolveManualUpdateCommand` in the API's
  // bridge-update-policy): the in-app update action could only re-answer "pull
  // manually", so show the command instead of a doomed button.
  const manualUpdateCommand = bridge.update.manualUpdateCommand
  const canSelfUpdate = bridgeUpdateSupportsInAppUpdate(status)
    && !(status === 'updateAvailable' && manualUpdateCommand)

  const startUpdate = useMutation({
    mutationFn: () => apiFetch<BridgeUpdateActionResponse>(`/api/bridges/${encodeURIComponent(bridge.id)}/update/start`, { method: 'POST' }),
    onSuccess: () => invalidateBridgeQueries(queryClient)
  })
  const checkUpdate = useMutation({
    mutationFn: () => apiFetch<BridgeUpdateActionResponse>(`/api/bridges/${encodeURIComponent(bridge.id)}/update/check`, { method: 'POST' }),
    onSuccess: () => invalidateBridgeQueries(queryClient)
  })

  const pending = startUpdate.isPending || checkUpdate.isPending
  const actionError = startUpdate.error
    ? extractErrorMessage(startUpdate.error)
    : checkUpdate.error
      ? extractErrorMessage(checkUpdate.error)
      : null
  const actionResult = startUpdate.data ?? checkUpdate.data ?? null

  const currentBuildName = bridge.update.currentBuildRevision ?? bridge.update.currentReleaseFingerprint?.slice(0, 12) ?? null
  const latestBuildName = bridge.update.latestBuildRevision ?? bridge.update.latestReleaseFingerprint?.slice(0, 12) ?? null
  const versionLabel = latestBuildName && bridge.update.latestReleaseFingerprint !== bridge.update.currentReleaseFingerprint
    ? tr('bridges.update-banner.build-change', { from: currentBuildName?.slice(0, 12) ?? tr('bridges.update-banner.unknown-build'), to: latestBuildName.slice(0, 12) })
    : currentBuildName ? tr('bridges.update-banner.build', { build: currentBuildName.slice(0, 12) }) : null

  return (
    <Alert color={blocks ? 'danger' : 'warning'} variant="soft">
      <Stack spacing={1} sx={{ width: '100%' }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'flex-start', sm: 'center' }} sx={{ flexWrap: 'wrap' }}>
          <Typography level="title-sm">
            {managedBridge
              ? (status === 'imageUpdateRequired'
                  ? tr('bridges.update-banner.managed-image-title')
                  : tr('bridges.update-banner.managed-title'))
              : (status === 'imageUpdateRequired'
                  ? tr('bridges.update-banner.image-title', { name: bridge.name })
                  : tr('bridges.update-banner.title', { name: bridge.name }))}
          </Typography>
          <Chip size="sm" variant="outlined" color={blocks ? 'danger' : 'warning'}>{formatBridgeUpdateStatus(status)}</Chip>
          {versionLabel && <Chip size="sm" variant="plain">{versionLabel}</Chip>}
        </Stack>

        <Typography level="body-sm">
          {blocks
            ? (managedBridge
                ? tr('bridges.update-banner.managed-blocked')
                : tr('bridges.update-banner.blocked'))
            : status === 'imageUpdateRequired'
              ? (managedBridge
                  ? tr('bridges.update-banner.managed-image-stale')
                  : tr('bridges.update-banner.image-stale'))
              : (managedBridge
                  ? tr('bridges.update-banner.managed-available')
                  : tr('bridges.update-banner.available'))}
        </Typography>

        {(status === 'imageUpdateRequired' || status === 'runnerUpdateRequired' || manualUpdateCommand) && (
          <Typography level="body-sm">
            {managedBridge
              ? (manualUpdateCommand
                  ? tr('bridges.update-banner.managed-rebuild-command')
                  : tr('bridges.update-banner.managed-rebuild'))
              : status === 'updateAvailable'
                ? tr('bridges.update-banner.image-pull-command')
                : (manualUpdateCommand
                    ? tr('bridges.update-banner.refresh-image-command')
                    : tr('bridges.update-banner.refresh-image'))}
            {manualUpdateCommand && (
              <Box component="code" sx={{ display: 'block', mt: 0.5, fontFamily: 'code', fontSize: 'sm', whiteSpace: 'pre-wrap' }}>
                {manualUpdateCommand}
              </Box>
            )}
          </Typography>
        )}

        {bridge.update.lastError && <Typography level="body-xs" color="danger">{tr('bridges.update-banner.last-error', { error: trTextOr(bridge.update.lastErrorText, bridge.update.lastError) })}</Typography>}
        {actionError && <Typography level="body-xs" color="danger">{actionError}</Typography>}
        {!actionError && actionResult && <Typography level="body-xs">{trTextOr(actionResult.messageText, actionResult.message)}</Typography>}

        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
          {canSelfUpdate && (
            <Button
              size="sm"
              color={blocks ? 'danger' : 'warning'}
              loading={startUpdate.isPending}
              disabled={pending}
              onClick={() => startUpdate.mutate()}
            >
              {managedBridge ? tr('bridges.update-banner.update-now') : tr('bridges.update.action')}
            </Button>
          )}
          <Button
            size="sm"
            variant="plain"
            color="neutral"
            loading={checkUpdate.isPending}
            disabled={pending}
            onClick={() => checkUpdate.mutate()}
          >
            {tr('bridges.update-banner.check-again')}
          </Button>
        </Stack>
      </Stack>
    </Alert>
  )
}

import { useState, useSyncExternalStore } from 'react'
import { useMutation } from '@tanstack/react-query'
import SystemUpdateAltRoundedIcon from '@mui/icons-material/SystemUpdateAltRounded'
import { Chip, Stack, Tooltip } from '@mui/joy'
import { extractErrorMessage, type AppUpdateStartResponse, type AppVersionResponse } from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { resolveDisplayedAppBuild } from '../lib/appVersionDisplay'
import { isWebUpdatePending, subscribeWebUpdatePending } from '../lib/appStaleness'
import { waitForNewBuild } from '../lib/appUpdateRestart'
import { getUnreadCompanionReleases } from '../lib/companionChangelog'
import { getUnreadProductReleases } from '../lib/productChangelog'
import { useLocalStorageState } from '../hooks/useLocalStorageState'
import { useInstalledAppBuild, useServerAppVersion } from '../hooks/useAppVersionQueries'
import { CompanionChangelogDialog } from './CompanionChangelogDialog'
import { ConfirmActionDialog } from './ConfirmActionDialog'
import { ProductChangelogDialog } from './ProductChangelogDialog'
import { FooterAnnouncements } from './FooterAnnouncements'
import { FooterUnreadButton, FooterUnreadCount } from './FooterUnreadButton'
import { companionChangelogLastReadKey, productChangelogLastReadKey } from '../lib/storageKeys'
import { tr, useTr } from '../localization/i18n'

const parseStoredVersion = (raw: string): string | null => raw.trim() || null
const serializeStoredVersion = (value: string | null): string => value ?? ''

interface AppVersionFooterProps {
  deployment: 'cloud' | 'self-hosted'
}

/**
 * Footer line showing the loaded UI's version and, for the published
 * open-core image, a subtle "update available" hint when GHCR's `:latest` is a
 * newer build. The visible version comes from this browser bundle, not the API:
 * after a deploy, the API can be newer while this tab is waiting for a safe
 * automatic reload. Update availability and permissions remain server-owned.
 * The version is also the entry point to the bundled product changelog. A
 * per-device last-read version counts unread versions in a badge without adding
 * server-side notification state. Installed native
 * wrappers add their own version beside it so server and app builds cannot be
 * mistaken for each other. Announcements open in a separate online-feed dialog,
 * using the hosted public feed for self-hosted clients and never bundling editorial news.
 *
 * On the native app the hint is also the TRIGGER: `canApplyUpdate` (settings
 * managers only) makes the chip clickable, and confirming posts
 * `/api/app/update/start`: the server backs up its database, verifies the
 * signed build, swaps its executable, and restarts (`native-update-apply.ts`).
 * The page then polls `/api/app/version` until a different build answers and
 * reloads itself.
 *
 * `updatesLapsed` is the same hint with a renewal prompt: a newer build exists
 * but the install's updates & support period has ended. It is deliberately
 * still a chip and not a warning: the build they own keeps running.
 */
export function AppVersionFooter({ deployment }: AppVersionFooterProps) {
  const { tr } = useTr()
  const { data } = useServerAppVersion()
  const { data: installedApp } = useInstalledAppBuild()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [changelogOpen, setChangelogOpen] = useState(false)
  const [companionChangelogOpen, setCompanionChangelogOpen] = useState(false)
  const safeReloadPending = useSyncExternalStore(
    subscribeWebUpdatePending,
    isWebUpdatePending,
    () => false
  )
  // Once true, the server is swapping its binary; the dialog stays up (and
  // uncloseable) until the new build answers and the page reloads itself.
  const [restarting, setRestarting] = useState(false)
  const [restartTimedOut, setRestartTimedOut] = useState(false)

  const startUpdate = useMutation({
    mutationFn: () => apiFetch<AppUpdateStartResponse>('/api/app/update/start', { method: 'POST' }),
    onSuccess: async () => {
      setRestarting(true)
      const cameBack = await waitForNewBuild({
        previousRevision: data?.revision ?? null,
        fetchVersion: () => apiFetch<AppVersionResponse>('/api/app/version').catch(() => null)
      })
      if (cameBack) {
        window.location.reload()
        return
      }
      setRestarting(false)
      setRestartTimedOut(true)
    }
  })

  const displayedBuild = resolveDisplayedAppBuild(data)
  const [lastReadRelease, setLastReadRelease] = useLocalStorageState<string | null>(
    productChangelogLastReadKey,
    null,
    parseStoredVersion,
    serializeStoredVersion
  )
  const releaseUnreadCount = getUnreadProductReleases(displayedBuild.version, lastReadRelease).length
  const [lastReadCompanionRelease, setLastReadCompanionRelease] = useLocalStorageState<string | null>(
    companionChangelogLastReadKey,
    null,
    parseStoredVersion,
    serializeStoredVersion
  )
  const companionReleaseUnreadCount = installedApp
    ? getUnreadCompanionReleases(installedApp.version, lastReadCompanionRelease).length
    : 0
  const update = data?.update
  const lapsed = update?.status === 'updatesLapsed'
  const hasUpdate = update?.status === 'updateAvailable' || lapsed
  const canApply = Boolean(data?.canApplyUpdate && !lapsed)
  const uiReloadRequired = displayedBuild.reloadRequired || safeReloadPending
  const updateConfirmDescription = update?.latestShortRevision
    ? tr('app.footer.update-confirm-build', { build: update.latestShortRevision })
    : tr('app.footer.update-confirm-new-build')
  const deploymentLabel = deployment === 'self-hosted' ? tr('app.footer.deployment.self-hosted') : tr('app.footer.deployment.cloud')

  const openProductChangelog = () => {
    // Reading an older build must not move the marker backwards and resurrect already-read versions.
    if (releaseUnreadCount > 0) setLastReadRelease(displayedBuild.version)
    setChangelogOpen(true)
  }

  return (
    <Stack
      direction="row"
      spacing={0.75}
      alignItems="center"
      useFlexGap
      sx={{ flexWrap: 'wrap', justifyContent: 'center' }}
    >
      <FooterAnnouncements deployment={deployment} />
      {uiReloadRequired ? (
        <Tooltip
          variant="soft"
          title={describePendingUiReload(displayedBuild.version, displayedBuild.serverVersion)}
        >
          <Chip
            size="sm"
            variant="soft"
            color="warning"
            endDecorator={<FooterUnreadCount count={releaseUnreadCount} />}
            aria-label={releaseUnreadCount > 0
              ? tr('app.footer.release-notes-aria-unread', { deployment: deploymentLabel, version: displayedBuild.version, count: releaseUnreadCount })
              : tr('app.footer.release-notes-aria', { deployment: deploymentLabel, version: displayedBuild.version })}
            onClick={openProductChangelog}
            sx={{ fontFamily: 'code' }}
          >
            {tr('app.footer.version-reload-required', { deployment: deploymentLabel, version: displayedBuild.version })}
          </Chip>
        </Tooltip>
      ) : (
        <FooterUnreadButton
          unreadCount={releaseUnreadCount}
          tooltip={releaseUnreadCount > 0 ? tr('app.footer.unread-versions', { count: releaseUnreadCount }) : tr('app.footer.view-release-notes')}
          ariaLabel={tr('app.footer.release-notes-aria', { deployment: deploymentLabel, version: displayedBuild.version })}
          title={displayedBuild.revision ?? undefined}
          monospace
          onClick={openProductChangelog}
        >
          {deploymentLabel} v{displayedBuild.version}
        </FooterUnreadButton>
      )}
      {installedApp && (
        <FooterUnreadButton
          unreadCount={companionReleaseUnreadCount}
          tooltip={companionReleaseUnreadCount > 0 ? tr('app.footer.unread-app-versions', { count: companionReleaseUnreadCount }) : tr('app.footer.view-app-release-notes')}
          ariaLabel={tr('app.footer.app-release-notes-aria', { app: installedApp.label, version: installedApp.version })}
          monospace
          onClick={() => {
            if (companionReleaseUnreadCount > 0) setLastReadCompanionRelease(installedApp.version)
            setCompanionChangelogOpen(true)
          }}
        >
          {installedApp.label} v{installedApp.version}
        </FooterUnreadButton>
      )}
      {hasUpdate && update && (
        <Tooltip variant="soft" title={describeUpdate(update, canApply)}>
          <Chip
            size="sm"
            variant="soft"
            color={lapsed ? 'neutral' : 'warning'}
            onClick={canApply ? () => setConfirmOpen(true) : undefined}
          >
            {lapsed ? tr('app.footer.updates-lapsed') : tr('app.footer.update-available')}
          </Chip>
        </Tooltip>
      )}
      <ConfirmActionDialog
        open={confirmOpen}
        title={tr('app.footer.update-confirm-title')}
        description={restarting
          ? tr('app.footer.update-restarting')
          : updateConfirmDescription}
        confirmLabel={tr('app.footer.update-now')}
        color="primary"
        confirmDecorator={<SystemUpdateAltRoundedIcon />}
        pending={startUpdate.isPending || restarting}
        error={restartTimedOut
          ? tr('app.footer.update-timed-out')
          : startUpdate.error ? extractErrorMessage(startUpdate.error, tr('app.footer.update-start-failed')) : null}
        onClose={() => {
          if (startUpdate.isPending || restarting) return
          setConfirmOpen(false)
          setRestartTimedOut(false)
          startUpdate.reset()
        }}
        onConfirm={() => {
          if (startUpdate.isPending || restarting) return
          setRestartTimedOut(false)
          startUpdate.mutate()
        }}
      />
      {changelogOpen && (
        <ProductChangelogDialog
          currentVersion={displayedBuild.version}
          onClose={() => setChangelogOpen(false)}
        />
      )}
      {companionChangelogOpen && installedApp && (
        <CompanionChangelogDialog
          currentVersion={installedApp.version}
          onClose={() => setCompanionChangelogOpen(false)}
        />
      )}
    </Stack>
  )
}

/** Older native hosts lack version discovery; an absent footer label is the compatible fallback. */

function describePendingUiReload(uiVersion: string, serverVersion: string | null): string {
  if (serverVersion && serverVersion !== uiVersion) {
    return tr('app.footer.ui-reload-pending-versions', { uiVersion, serverVersion })
  }
  return tr('app.footer.ui-reload-pending')
}

function describeUpdate(update: NonNullable<AppVersionResponse['update']>, canApply: boolean): string {
  // One sentence per case (with or without the build number), so a translation never joins fragments.
  const build = update.latestShortRevision
  if (update.status === 'updatesLapsed') {
    return build
      ? tr('app.footer.update-tooltip.lapsed-build', { build })
      : tr('app.footer.update-tooltip.lapsed')
  }
  if (canApply) {
    return build
      ? tr('app.footer.update-tooltip.apply-build', { build })
      : tr('app.footer.update-tooltip.apply')
  }
  // Two channels want different sentences: the Docker operator runs a command,
  // the native viewer is pointed at whoever can click the button. Saying
  // "image" to someone running the single-file app describes something they do
  // not have.
  if (update.downloadUrl) {
    return build
      ? tr('app.footer.update-tooltip.native-build', { build })
      : tr('app.footer.update-tooltip.native')
  }
  if (update.imageRef) {
    return build
      ? tr('app.footer.update-tooltip.image-build', { build, image: update.imageRef })
      : tr('app.footer.update-tooltip.image', { image: update.imageRef })
  }
  return build
    ? tr('app.footer.update-tooltip.version-build', { build })
    : tr('app.footer.update-tooltip.version')
}

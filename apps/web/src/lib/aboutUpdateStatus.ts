/**
 * The one-line update status the About dialog shows (BRAND-8's "Updates" section).
 *
 * The web app has no "check for updates" action of its own: the server reports update state on
 * `GET /api/app/version` (the same query the footer reads), a hosted or Docker browser reloads into
 * a new build by itself (`lib/appStaleness.ts`), and the native server's in-place update is applied
 * from the footer's "Update available" chip. So this only describes the state, in the wording of
 * winui-app-kit's `kit.about.*` labels, and never offers a second way to apply an update.
 */
import type { AppVersionResponse } from '@printstream/shared'
import type { DisplayedAppBuild } from './appVersionDisplay'
import { tr } from '../localization/i18n'

export interface AboutUpdateStatus {
  /** The sentence to show. */
  message: string
  /** True when something newer exists than what this tab or server is running. */
  attention: boolean
}

/**
 * Describes the update state for the About dialog.
 *
 * @param serverBuild the `/api/app/version` response, or undefined while it is loading
 * @param displayedBuild the build this tab loaded (`resolveDisplayedAppBuild`)
 * @param reloadPending true when a newer web build is waiting for a safe automatic reload
 */
export function describeAboutUpdateStatus(
  serverBuild: AppVersionResponse | undefined,
  displayedBuild: DisplayedAppBuild,
  reloadPending: boolean
): AboutUpdateStatus {
  if (!serverBuild) {
    return { message: tr('about.update.checking'), attention: false }
  }

  if (displayedBuild.reloadRequired || reloadPending) {
    const message = displayedBuild.serverVersion
      ? tr('about.update.version-ready', { version: displayedBuild.serverVersion })
      : tr('about.update.new-version-ready')
    return { message, attention: true }
  }

  const update = serverBuild.update
  if (update?.status === 'updateAvailable') {
    // One sentence per case, so a translation never joins fragments.
    const revision = update.latestShortRevision
    let message: string
    if (serverBuild.canApplyUpdate) {
      message = revision
        ? tr('about.update.available-build-install', { build: revision })
        : tr('about.update.available-install')
    } else {
      message = revision
        ? tr('about.update.available-build', { build: revision })
        : tr('about.update.available')
    }
    return { message, attention: true }
  }
  if (update?.status === 'updatesLapsed') {
    return { message: tr('about.update.lapsed'), attention: true }
  }
  if (update?.status === 'unknown') {
    return { message: tr('about.update.unknown'), attention: false }
  }

  return { message: tr('about.update.latest'), attention: false }
}

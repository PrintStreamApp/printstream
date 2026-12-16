/**
 * App-wide request to sign in to Bambu Lab again, shown above page content through the
 * `shell.banners` slot from a week before the sign-in's stated expiry date.
 *
 * Exists because automatic renewal is not known to work (see `refreshBambuCloudCredential`
 * in the API plugin). Without it the sign-in lapses with no warning, and the only clue is a
 * MakerWorld import that stops working.
 *
 * Can be postponed for a day or ignored, per device (`signInNoticeDismissal.ts`). It returns when
 * the situation changes, so ignoring the warning does not also hide that imports have stopped.
 *
 * The button opens the sign-in dialog here rather than linking to account settings, where
 * Disconnect sits beside Reconnect and would unlink the workspace's presets.
 *
 * The host shows this slot only to people who can manage settings, because only they may
 * read the account status or sign in.
 */
import { useState } from 'react'
import { Alert, Button, Stack, Typography } from '@mui/joy'
import { useQueryClient } from '@tanstack/react-query'
import { bambuCloudSignInSchema, deriveBambuCloudSignInNotice, type BambuCloudSignInNotice } from '@printstream/shared'
import { formatDateTime } from '../../lib/time'
import { tr, useTr } from '../../localization/i18n'
import { BambuCloudConnectDialog } from './BambuCloudConnectDialog'
import { invalidateBambuCloudSyncQueries } from './syncQueryInvalidation'
import { describeNotice, useRenderAt, useSignInNoticeDismissal } from './signInNoticeDismissal'
import { useBambuCloudSyncStatus } from './useBambuCloudSyncStatus'

/** The banner is on every page, and an expiry date moves slowly, so one answer lasts a while. */
const STATUS_STALE_MS = 5 * 60_000

const NOTICE_TITLES: Record<BambuCloudSignInNotice, () => string> = {
  expiring: () => tr('bambu-cloud.sign-in-banner.expiring-title'),
  lapsed: () => tr('bambu-cloud.sign-in-banner.reconnect-title'),
  rejected: () => tr('bambu-cloud.sign-in-banner.reconnect-title')
}

const NOTICE_DESCRIPTIONS: Record<BambuCloudSignInNotice, (time: string) => string> = {
  expiring: (time) => tr('bambu-cloud.sign-in-banner.expiring', { time }),
  lapsed: () => tr('bambu-cloud.sign-in-banner.lapsed'),
  rejected: () => tr('bambu-cloud.sign-in-banner.rejected')
}

export function BambuCloudSignInBanner(): JSX.Element {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [connecting, setConnecting] = useState(false)
  const statusQuery = useBambuCloudSyncStatus({ staleTime: STATUS_STALE_MS })

  // An answer this build cannot read means no banner, never a broken page: this is mounted
  // above every route.
  const signIn = bambuCloudSignInSchema.safeParse(statusQuery.data?.connection)
  const notice = signIn.success ? deriveBambuCloudSignInNotice(signIn.data, Date.now()) : null
  const { dismissed, remindLater, ignore } = useSignInNoticeDismissal(
    signIn.success && notice ? describeNotice(signIn.data, notice) : null
  )
  // "Expires soon" turns into "has passed its expiry date" on a page left open.
  useRenderAt(notice === 'expiring' && signIn.data?.expiresAt ? Date.parse(signIn.data.expiresAt) : null)

  return (
    <>
      {signIn.success && notice && !dismissed ? (
        <Alert color="warning" variant="soft" sx={{ mb: 2 }}>
          <Stack spacing={1} sx={{ width: '100%' }}>
            <Typography level="title-sm">{NOTICE_TITLES[notice]()}</Typography>
            <Typography level="body-sm">
              {NOTICE_DESCRIPTIONS[notice](signIn.data.expiresAt ? formatDateTime(signIn.data.expiresAt) : '')}
            </Typography>
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
              <Button size="sm" color="warning" onClick={() => setConnecting(true)}>
                {tr('bambu-cloud.card.reconnect')}
              </Button>
              <Button size="sm" variant="plain" color="neutral" onClick={remindLater}>
                {tr('bambu-cloud.sign-in-banner.remind-later')}
              </Button>
              <Button size="sm" variant="plain" color="neutral" onClick={ignore}>
                {tr('bambu-cloud.sign-in-banner.ignore')}
              </Button>
            </Stack>
          </Stack>
        </Alert>
      ) : null}

      {/* Outside the notice, so a sign-in in progress survives the notice going away. */}
      {connecting ? (
        <BambuCloudConnectDialog
          onClose={() => setConnecting(false)}
          onConnected={async () => {
            setConnecting(false)
            await invalidateBambuCloudSyncQueries(queryClient)
          }}
        />
      ) : null}
    </>
  )
}

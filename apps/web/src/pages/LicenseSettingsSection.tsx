/**
 * Self-hosted license settings (core/public). Shows the installed license, what
 * it permits, and (with settings.manage) lets an operator paste or remove a key.
 * Rendered only in self-hosted mode; the multi-workspace cloud licenses via
 * subscriptions and has no key.
 *
 * Three keys can be installed and the copy must not conflate them:
 * - **Community**: free, perpetual, personal/non-commercial. Satisfies the
 *   Docker/OSS build only.
 * - **Lifetime**, a one-time purchase: perpetual commercial use, with an
 *   annual updates & support addon that can lapse without stopping the app.
 * - **Pro subscription**: carries an `expiresAt` and refreshes itself against
 *   the vendor cloud, so it needs no operator attention at all. The one thing
 *   worth surfacing is the run window, since a subscription that ends will
 *   eventually stop this install.
 *
 * Counterpart: `apps/api/src/routes/license.ts` and `license-enforcement.ts`,
 * whose `mode` drives the warning states here.
 */
import { Alert, Box, Button, Card, CardContent, Chip, Input, Stack, Typography } from '@mui/joy'
import { extractErrorMessage } from '@printstream/shared'
import type { LicenseCheckResponse, LicenseStatus, LicenseStatusResponse } from '@printstream/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { apiFetch } from '../lib/apiClient'
import { CommunityKeyRequestForm } from '../components/CommunityKeyRequestForm'
import { COMMUNITY_LICENSE_URL, LICENSE_RENEWAL_URL } from '../lib/licenseUrls'
import { useTr } from '../localization/i18n'

/** A subscription-backed key is the one that carries a run window. */
function isSubscriptionKey(status: LicenseStatus): boolean {
  return status.edition === 'commercial' && status.expiresAt != null
}

/**
 * A Lifetime key: perpetual right to run (no `expiresAt`) with an annual
 * updates window that the renewal addon extends.
 */
function isLifetimeKey(status: LicenseStatus): boolean {
  return status.edition === 'commercial' && status.expiresAt == null && status.updatesUntil != null
}

function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleDateString()
}

export function LicenseSettingsSection({ canManage }: { canManage: boolean }) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [replacingLicense, setReplacingLicense] = useState(false)

  const licenseQuery = useQuery({
    queryKey: ['license'],
    queryFn: ({ signal }) => apiFetch<LicenseStatusResponse>('/api/license', { signal })
  })

  const saveMutation = useMutation({
    mutationFn: (value: string) => apiFetch<LicenseStatusResponse>('/api/license', { method: 'PUT', body: { key: value } }),
    onSuccess: () => {
      setError(null)
      setKey('')
      setReplacingLicense(false)
      void queryClient.invalidateQueries({ queryKey: ['license'] })
    },
    onError: (mutationError) => setError(extractErrorMessage(mutationError, tr('settings.license.save-failed')))
  })
  const removeMutation = useMutation({
    mutationFn: () => apiFetch('/api/license', { method: 'DELETE' }),
    onSuccess: () => {
      setError(null)
      setKey('')
      setReplacingLicense(false)
      void queryClient.invalidateQueries({ queryKey: ['license'] })
    },
    onError: (mutationError) => setError(extractErrorMessage(mutationError, tr('settings.license.remove-failed')))
  })
  // The manual pull. The daily timer covers the ordinary case; this is for the
  // minutes right after someone changes their subscription, when "it sorts
  // itself out within a day" is not an acceptable answer.
  const checkMutation = useMutation({
    mutationFn: () => apiFetch<LicenseCheckResponse>('/api/license/check', { method: 'POST' }),
    onSuccess: () => { setError(null); void queryClient.invalidateQueries({ queryKey: ['license'] }) },
    onError: (mutationError) => setError(extractErrorMessage(mutationError, tr('settings.license.check-failed')))
  })

  const status = licenseQuery.data?.status
  const enforcement = licenseQuery.data?.enforcement
  const isNative = enforcement?.native === true
  const isCommercial = status?.valid === true && status.edition === 'commercial'
  const isCommunity = status?.valid === true && status.edition === 'community'
  // An expired key is still *installed*: say so, rather than "unlicensed",
  // which would send the operator hunting for a key they already pasted.
  const isExpired = status?.expired === true
  const subscription = status ? isSubscriptionKey(status) : false
  // Who has something to pull. A subscription re-signs to push its run window
  // forward; a Lifetime key re-signs when its updates addon is renewed. Only a
  // community key is genuinely inert.
  const canPullKey = subscription || (status ? isLifetimeKey(status) : false)

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.5}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
            <Typography level="title-md">{tr('settings.license.title')}</Typography>
            {status?.valid ? (
              <Chip size="sm" variant="soft" color={isCommercial ? 'primary' : 'neutral'}>
                {isCommercial ? (subscription ? tr('settings.license.edition-pro') : tr('settings.license.edition-lifetime')) : tr('settings.license.edition-community')}
              </Chip>
            ) : (
              <Chip size="sm" variant="soft" color="warning">{isExpired ? tr('settings.license.expired') : tr('settings.license.unlicensed')}</Chip>
            )}
          </Stack>

          {!isCommercial ? (
            <Alert color="warning" variant="soft">
              {isExpired
                ? tr('settings.license.expired-warning')
                : isNative
                  ? (isCommunity
                      ? tr('settings.license.native-community')
                      : tr('settings.license.native-required'))
                  : isCommunity
                    ? tr('settings.license.community-note')
                    : tr('settings.license.needs-license')}
              <Box sx={{ mt: 0.5 }}>
                <Typography
                  component="a"
                  href={COMMUNITY_LICENSE_URL}
                  target="_blank"
                  rel="noreferrer noopener"
                  level="body-sm"
                  sx={{ textDecoration: 'underline' }}
                >
                  {tr('settings.license.get-key')}
                </Typography>
              </Box>
            </Alert>
          ) : (
            <Stack spacing={0.5}>
              <Typography level="body-sm" textColor="text.tertiary">
                {subscription ? tr('settings.license.pro-subscription') : tr('settings.license.lifetime-license')}
                {status?.licensee ? tr('settings.license.licensee', { licensee: status.licensee }) : ''}
                {status?.maxPrinters != null
                  ? tr('settings.license.covers', { count: status.maxPrinters })
                  : tr('settings.license.unlimited')}
              </Typography>
              {subscription && status?.expiresAt != null ? (
                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('settings.license.renews', { date: formatDate(status.expiresAt) })}
                </Typography>
              ) : null}
              {subscription && status?.metered ? (
                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('settings.license.metered')}
                </Typography>
              ) : null}
              {!subscription && status?.updatesUntil != null ? (
                <Typography level="body-xs" textColor="text.tertiary">
                  {status.updatesExpired
                    ? tr('settings.license.updates-ended', { date: formatDate(status.updatesUntil) })
                    : tr('settings.license.updates-until', { date: formatDate(status.updatesUntil) })}
                  {' '}
                  <Typography
                    component="a"
                    href={LICENSE_RENEWAL_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                    level="body-xs"
                    sx={{ textDecoration: 'underline' }}
                  >
                    {tr('settings.license.renew')}
                  </Typography>
                </Typography>
              ) : null}
              {!subscription && status?.edition === 'commercial' && status.updatesUntil == null ? (
                <Typography level="body-xs" textColor="text.tertiary">
                  {tr('settings.license.perpetual')}
                </Typography>
              ) : null}
            </Stack>
          )}

          {error ? <Alert color="danger" variant="soft">{error}</Alert> : null}

          {canManage && licenseQuery.isSuccess ? (
            <Stack spacing={1}>
              {(!status?.valid || replacingLicense) ? (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                  <Input
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                    placeholder={tr('settings.license.key-placeholder')}
                    sx={{ flex: 1 }}
                  />
                  <Button
                    onClick={() => saveMutation.mutate(key.trim())}
                    disabled={!key.trim() || saveMutation.isPending}
                    loading={saveMutation.isPending}
                  >
                    {tr('common.save')}
                  </Button>
                  {status?.valid ? (
                    <Button
                      variant="plain"
                      color="neutral"
                      disabled={saveMutation.isPending}
                      onClick={() => {
                        setKey('')
                        setReplacingLicense(false)
                      }}
                    >
                      {tr('common.cancel')}
                    </Button>
                  ) : null}
                </Stack>
              ) : null}

              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                {status?.valid && !replacingLicense ? (
                  <Button variant="outlined" color="neutral" onClick={() => setReplacingLicense(true)}>
                    {tr('settings.license.replace')}
                  </Button>
                ) : null}
                {/* "Refresh license", not "check for updates": beside the
                    updates-and-support copy that phrase reads as SOFTWARE
                    updates. Shown for a Lifetime key too: renewing the annual
                    addon re-signs the stored key, and this is how an owner who
                    has just paid collects it without hunting for the email. Only
                    a community key has nothing to pull. */}
                {canPullKey ? (
                  <Button variant="outlined" color="neutral" onClick={() => checkMutation.mutate()} loading={checkMutation.isPending}>
                    {tr('settings.license.refresh')}
                  </Button>
                ) : null}
                {status?.valid || isExpired ? (
                  <Button variant="outlined" color="danger" onClick={() => removeMutation.mutate()} loading={removeMutation.isPending}>
                    {tr('common.remove')}
                  </Button>
                ) : null}
              </Stack>
            </Stack>
          ) : null}

          {/* Under the paste box, not instead of it: the box is the route for
              an install with no egress, this is the route for someone who does
              not have a key at all. Nothing to offer once one is installed. */}
          {canManage && !status?.valid ? <CommunityKeyRequestForm /> : null}
        </Stack>
      </CardContent>
    </Card>
  )
}

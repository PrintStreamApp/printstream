/**
 * License banner for self-hosted installs (core). Surfaces enforcement state:
 * a countdown while the install is inside its grace window, and a "paused"
 * notice once printer adds and print dispatch lock.
 *
 * Both self-hosted builds are enforced, and the copy differs only in what
 * satisfies them: Docker/OSS takes a **free community key** for personal,
 * non-commercial use, while the native (paid) app requires a commercial one.
 * Docker/OSS gets the longer window because the requirement is new there, an
 * install that has been running for a year first sees this on upgrade, so the
 * banner has to read as "here is what to do", not "you did something wrong".
 *
 * Deliberately **not dismissible**: it reflects a countdown to real loss of
 * function. (It used to be a dismissible nudge, back when Docker/OSS was pure
 * honour system: do not restore that; a dismissed banner would let an install
 * hit the lock with no warning.)
 *
 * Renders nothing in the cloud (the query only runs when self-hosted) or on a
 * licensed install.
 */
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { Alert, Typography } from '@mui/joy'
import type { LicenseStatusResponse } from '@printstream/shared'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '../lib/apiClient'
import { COMMUNITY_LICENSE_URL } from '../lib/licenseUrls'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { useTr } from '../localization/i18n'
import { RichText } from '../localization/RichText'

export function LicenseBanner() {
  const { tr } = useTr()
  const { selfHosted } = useRuntimePolicy()
  const licenseQuery = useQuery({
    queryKey: ['license'],
    queryFn: ({ signal }) => apiFetch<LicenseStatusResponse>('/api/license', { signal }),
    enabled: selfHosted,
    staleTime: 5 * 60_000,
    meta: { suppressGlobalErrorToast: true }
  })
  const data = licenseQuery.data
  if (!data) return null
  const { status, enforcement } = data
  if (!enforcement.enforced || enforcement.mode === 'unrestricted') return null

  const graceEndsAt = enforcement.graceEndsAt ? new Date(enforcement.graceEndsAt) : null
  const daysLeft = graceEndsAt
    ? Math.max(0, Math.ceil((graceEndsAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000)))
    : 0
  const limited = enforcement.mode === 'limited'
  // An expired key is a different problem from never having had one, and the
  // fix is different too (check the subscription, not "go get a key").
  const expired = status.expired

  return (
    <Alert
      color={limited ? 'danger' : 'warning'}
      variant="soft"
      startDecorator={<WarningAmberRoundedIcon />}
      sx={{ mb: 1 }}
    >
      <Typography level="body-sm">
        {limited
          ? tr('license.banner.paused')
          : expired
            ? tr('license.banner.expired', { count: daysLeft })
            : tr('license.banner.needs-license', { count: daysLeft })}
        {' '}
        {enforcement.native ? (
          tr('license.banner.native')
        ) : (
          <RichText
            i18nKey="license.banner.community"
            tags={{
              link: (children) => (
                <Typography
                  component="a"
                  href={COMMUNITY_LICENSE_URL}
                  target="_blank"
                  rel="noreferrer noopener"
                  level="body-sm"
                  sx={{ color: 'inherit', textDecoration: 'underline' }}
                >
                  {children}
                </Typography>
              )
            }}
          />
        )}
      </Typography>
    </Alert>
  )
}

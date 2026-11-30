import { Button, Card, CardContent, Stack, Typography } from '@mui/joy'
import { type AuthBootstrap, type AuthOauthProviderConfig } from '@printstream/shared'
import { useQuery } from '@tanstack/react-query'
import React from 'react'
import { buildApiUrl } from '../../lib/apiUrl'
import { apiFetch } from '../../lib/apiClient'
import { authQueryKeys, platformAuthScopeKey } from '../../lib/authQuery'
import { useTr } from '../../localization/i18n'

/** OAuth sign-in panel contributed to the core auth screen. */
export function AuthOAuthSignInSection({
  authTitle,
  redirectPath,
  authProviders = [],
  authBootstrapReady = false,
  authScopeKey = platformAuthScopeKey
}: {
  authTitle?: string
  redirectPath?: string
  authProviders?: AuthBootstrap['providers']
  authBootstrapReady?: boolean
  authScopeKey?: string
}) {
  const { tr } = useTr()
  const provider = authProviders.find((entry) => entry.id === 'auth-oauth' && entry.enabled)
  const configQuery = useQuery({
    queryKey: authQueryKeys.oauthConfig(authScopeKey),
    queryFn: () => apiFetch<AuthOauthProviderConfig>('/api/plugins/auth-oauth/config'),
    enabled: authBootstrapReady && Boolean(provider?.enabled && provider.setupRequired),
    meta: { suppressGlobalErrorToast: true }
  })

  const canStartOauth = provider?.setupRequired ? configQuery.data?.configured === true : true

  if (!authBootstrapReady || !provider?.capabilities.signIn || !canStartOauth) {
    return null
  }

  const target = buildApiUrl(`/api/plugins/auth-oauth/authorize${redirectPath && redirectPath !== '/auth' ? `?redirectTo=${encodeURIComponent(redirectPath)}` : ''}`)

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.5}>
          {authTitle && <Typography level="h2">{authTitle}</Typography>}
          <Typography level="body-sm" textColor="text.tertiary">
            {provider.setupRequired
              ? tr('auth-oauth.sign-in.finish-setup', { provider: provider.label })
              : tr('auth-oauth.sign-in.enabled', { provider: provider.label })}
          </Typography>
          <Stack direction="row" justifyContent="flex-end">
            {/* The Android host recognizes this same-origin authorize route and
                keeps its provider redirects in the WebView's OAuth window. */}
            <Button onClick={() => window.location.assign(target)}>
              {tr('auth-oauth.sign-in.continue-with', { provider: provider.label })}
            </Button>
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  )
}

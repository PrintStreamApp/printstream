import { extractErrorMessage, type AuthBootstrap } from '@printstream/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import React from 'react'
import { AuthProviderToggleCard } from '../../components/AuthProviderToggleCard'
import { apiFetch } from '../../lib/apiClient'
import { authQueryKeys, invalidateAuthQueries, platformAuthScopeKey } from '../../lib/authQuery'
import { useTr } from '../../localization/i18n'

/** Workspace-scoped Password provider toggle shown in auth settings. */
export function AuthPasswordProviderSettingsSection({
  authProviders = [],
  authBootstrapReady = false,
  authScopeKey = platformAuthScopeKey,
  canManageAuthProviders = false
}: {
  authProviders?: AuthBootstrap['providers']
  authBootstrapReady?: boolean
  authScopeKey?: string
  canManageAuthProviders?: boolean
}) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const provider = authProviders.find((entry) => entry.id === 'auth-password')
  const toggleMutation = useMutation({
    mutationFn: (enabled: boolean) => apiFetch<{ enabled: boolean }>('/api/plugins/auth-password/enabled', {
      method: 'POST',
      body: { enabled }
    }),
    onSuccess: async () => await invalidateAuthQueries(queryClient, authQueryKeys.bootstrap, authQueryKeys.passwordStatus(authScopeKey))
  })

  if (!authBootstrapReady || !canManageAuthProviders || !provider) {
    return null
  }

  return (
    <AuthProviderToggleCard
      title={tr('auth.password')}
      description={tr('auth-password.provider.description')}
      helperText={provider.enabled
        ? tr('auth-password.provider.enabled-helper')
        : tr('auth-password.provider.disabled-helper')}
      checked={provider.enabled}
      disabled={toggleMutation.isPending}
      errorMessage={toggleMutation.error ? extractErrorMessage(toggleMutation.error) : null}
      onChange={(enabled) => toggleMutation.mutate(enabled)}
    />
  )
}

/**
 * Owns the auth-bootstrap query (who am I / what can I do) and the scoped
 * `authQueryKeys` for every auth-management surface. The bootstrap result is
 * shared through a React context so many components read one in-flight query
 * rather than each refetching; keys are scoped by the auth scope key (workspace
 * vs platform) so switching scope loads the right identity. Bootstrap is
 * cached for `AUTH_BOOTSTRAP_STALE_TIME_MS`; auth surfaces invalidate these keys
 * after a sign-in/out or provider change through this module's invalidation
 * helper so identity/permissions refresh.
 */
import { createContext, createElement, useContext, useEffect, type ReactNode } from 'react'
import { syncNativeNotifications } from '../native/notifications'
import type { AuthBootstrap, Permission } from '@printstream/shared'
import { useQuery, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { apiFetch } from './apiClient'
import { readCurrentWorkspaceScopeKey } from './workspaceScope'

export const AUTH_BOOTSTRAP_STALE_TIME_MS = 60_000
export const platformAuthScopeKey = 'platform'

const authBootstrapQueryContext = createContext<UseQueryResult<AuthBootstrap> | null>(null)

export const authQueryKeys = {
  bootstrap: ['auth-bootstrap'] as const,
  bootstrapScoped: (authScopeKey: string) => ['auth-bootstrap', authScopeKey] as const,
  managementStatus: (authScopeKey: string) => ['auth-management-status', authScopeKey] as const,
  localStatus: (authScopeKey: string) => ['local-auth-status', authScopeKey] as const,
  passwordStatus: (authScopeKey: string) => ['password-auth-status', authScopeKey] as const,
  oauthConfig: (authScopeKey: string) => ['auth-oauth-config', authScopeKey] as const,
  groups: (authScopeKey: string) => ['auth-groups', authScopeKey] as const,
  users: (authScopeKey: string) => ['auth-users', authScopeKey] as const,
  userSessions: (authScopeKey: string, userId: string | null) => ['auth-user-sessions', authScopeKey, userId] as const,
  serviceAccounts: (authScopeKey: string) => ['auth-service-accounts', authScopeKey] as const
}

export function resolveAuthScope(authBootstrap?: Pick<AuthBootstrap, 'workspace'> | null): {
  authWorkspaceId: string | undefined
  authScopeKey: string
} {
  const authWorkspaceId = authBootstrap?.workspace?.id
  return {
    authWorkspaceId,
    authScopeKey: authWorkspaceId ?? platformAuthScopeKey
  }
}

export function readCurrentAuthBootstrapScopeKey(): string {
  return readCurrentWorkspaceScopeKey()
}

export function buildAuthBootstrapQueryOptions(authScopeKey: string) {
  return {
    queryKey: authQueryKeys.bootstrapScoped(authScopeKey),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<AuthBootstrap>('/api/auth/bootstrap', { signal }),
    staleTime: AUTH_BOOTSTRAP_STALE_TIME_MS
  }
}

export function AuthBootstrapQueryProvider(
  { children, value }: { children: ReactNode; value: UseQueryResult<AuthBootstrap> }
) {
  useEffect(() => {
    const refresh = () => {
      if (!value.data || document.visibilityState === 'hidden') return
      void syncNativeNotifications(value.data).catch(() => {
        console.warn('Native notification renewal failed; open Account to retry.')
      })
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [value.data])
  return createElement(authBootstrapQueryContext.Provider, { value }, children)
}

export function useAuthBootstrapQuery(options: {
  enabled?: boolean
  suppressGlobalErrorToast?: boolean
} = {}) {
  const sharedQuery = useContext(authBootstrapQueryContext)
  const localQuery = useQuery({
    ...buildAuthBootstrapQueryOptions(readCurrentAuthBootstrapScopeKey()),
    enabled: !sharedQuery && (options.enabled ?? true),
    ...(options.suppressGlobalErrorToast ? { meta: { suppressGlobalErrorToast: true } } : {})
  })

  return sharedQuery ?? localQuery
}

/**
 * Whether the signed-in user holds `permission`. Always true when auth is disabled, and false
 * until the bootstrap has loaded, so a gated control never flashes in for someone who cannot
 * use it.
 */
export function useHasPermission(permission: Permission): boolean {
  const { data } = useAuthBootstrapQuery()
  if (!data) return false
  return !data.authEnabled || data.permissions.includes(permission)
}

export async function invalidateAuthQueries(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  ...queryKeys: Array<readonly unknown[]>
): Promise<void> {
  await Promise.all(queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
}

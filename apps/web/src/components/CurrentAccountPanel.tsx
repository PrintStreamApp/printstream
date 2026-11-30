import BadgeRoundedIcon from '@mui/icons-material/BadgeRounded'
import ForumRoundedIcon from '@mui/icons-material/ForumRounded'
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded'
import DevicesRoundedIcon from '@mui/icons-material/DevicesRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import ManageAccountsRoundedIcon from '@mui/icons-material/ManageAccountsRounded'
import NotificationsRoundedIcon from '@mui/icons-material/NotificationsRounded'
import ShieldRoundedIcon from '@mui/icons-material/ShieldRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { Alert, Box, Button, Card, CardContent, FormControl, FormLabel, Input, Stack, Typography } from '@mui/joy'
import {
  extractErrorMessage,
  type AuthSessionListResponse,
  type AuthUserResponse,
  type UpdateCurrentAuthUserRequest
} from '@printstream/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { apiFetch } from '../lib/apiClient'
import { useAuthBootstrapQuery } from '../lib/authQuery'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { isPlatformWorkspacePath } from '../lib/workspaceRoute'
import { PageSectionHeading, pageSectionStackSpacing } from '../components/dashboard/PageSectionHeading'
import { SectionNav, type SectionNavEntry } from '../components/dashboard/SectionNav'
import { sectionScrollMarginTop } from '../components/dashboard/SectionNav.constants'
import { PluginSlot } from '../plugin/PluginSlot'
import { StaticPluginSlot } from '../plugin/StaticPluginSlot'
import { usePluginSlots } from '../plugin/usePluginSlots'
import { AccountDestinationCard } from './AccountDestinationCard'
import {
  ACCOUNT_MESSAGES_SUBPATH,
  buildAccountPath,
  ACCOUNT_MESSAGES_SLOT
} from '../lib/accountSlots'
import { AuthSessionList } from './AuthSessionList'
import { isNativeApp, PrintStreamInstance } from '../native/bridge'
import { NativeWelcomeButton } from '../native/NativeWelcomeButton'
import { useTr } from '../localization/i18n'

/**
 * Self-service account surface for signed-in end users.
 *
 * This owns browser-session sign-out, active session review, and provider-
 * contributed account-security controls so those actions remain reachable even
 * when the actor cannot open the broader Settings screen.
 */
export function CurrentAccountPanel({
  showHeading = false,
  showSectionNav = false
}: {
  showHeading?: boolean
  showSectionNav?: boolean
} = {}) {
  const { tr } = useTr()
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const { selfHosted } = useRuntimePolicy()
  const authBootstrapQuery = useAuthBootstrapQuery({ suppressGlobalErrorToast: true })

  const actorType = authBootstrapQuery.data?.actor.type ?? 'anonymous'
  const isAuthenticatedUser = actorType === 'user'
  const isSupportUser = isAuthenticatedUser && (authBootstrapQuery.data?.actor.isPlatformUser ?? false)
  const hasWorkspaceContext = authBootstrapQuery.data?.workspace != null
  const isPlatformAccountRoute = isPlatformWorkspacePath(location.pathname)
  const shouldOpenPlatformAccount = isSupportUser && hasWorkspaceContext && !isPlatformAccountRoute
  const authProviders = authBootstrapQuery.data?.providers ?? []
  const hasEnabledAuthProvider = authProviders.some((provider) => provider.enabled)

  const openPlatformAccountMutation = useMutation({
    meta: { suppressGlobalErrorToast: true },
    mutationFn: () => apiFetch<void>('/api/auth/workspace-context', {
      method: 'POST',
      body: { workspaceId: null }
    }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] }),
        queryClient.invalidateQueries({ queryKey: ['auth-self-profile'] }),
        queryClient.invalidateQueries({ queryKey: ['auth-sessions'] }),
        queryClient.invalidateQueries({ queryKey: ['auth-local-self-passkeys'] })
      ])
      navigate('/platform/account', { replace: true })
    }
  })

  const authSessionsQuery = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => apiFetch<AuthSessionListResponse>('/api/auth/sessions'),
    enabled: isAuthenticatedUser && !shouldOpenPlatformAccount,
    meta: { suppressGlobalErrorToast: true }
  })
  const selfProfileQuery = useQuery({
    queryKey: ['auth-self-profile'],
    queryFn: () => apiFetch<AuthUserResponse>('/api/auth/me'),
    enabled: isAuthenticatedUser && !shouldOpenPlatformAccount,
    meta: { suppressGlobalErrorToast: true }
  })
  const [profileDisplayName, setProfileDisplayName] = useState('')

  useEffect(() => {
    const user = selfProfileQuery.data?.user
    if (!user) return
    setProfileDisplayName(user.displayName ?? '')
  }, [selfProfileQuery.data?.user])

  async function handleProfileMutationSuccess(data: AuthUserResponse) {
    setProfileDisplayName(data.user.displayName ?? '')
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] }),
      queryClient.invalidateQueries({ queryKey: ['auth-self-profile'] }),
      queryClient.invalidateQueries({ queryKey: ['auth-users'] })
    ])
  }

  const revokeAuthSessionMutation = useMutation({
    meta: { suppressGlobalErrorToast: true },
    mutationFn: (sessionId: string) =>
      apiFetch<void>(`/api/auth/sessions/${sessionId}/revoke`, {
        method: 'POST'
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
    }
  })
  const updateProfileMutation = useMutation({
    meta: { suppressGlobalErrorToast: true },
    mutationFn: (body: UpdateCurrentAuthUserRequest) =>
      apiFetch<AuthUserResponse>('/api/auth/me', {
        method: 'PATCH',
        body
      }),
    onSuccess: handleProfileMutationSuccess
  })
  const logoutMutation = useMutation({
    meta: { suppressGlobalErrorToast: true },
    mutationFn: async () => {
      const { clearNativeNotifications } = await import('../native/notifications')
      try {
        await clearNativeNotifications()
      } catch {
        // A broken native bridge must not leave the authenticated server session alive.
        console.warn('Could not clear native notifications during sign out; continuing with session revocation.')
      }
      await apiFetch<void>('/api/auth/logout', { method: 'POST' })
    },
    onSuccess: async () => {
      if (isNativeApp()) {
        try {
          await PrintStreamInstance.signedOut()
          await PrintStreamInstance.welcome()
          return
        } catch {
          // The server session is already revoked. Preserve the normal web
          // logout fallback if returning to the native start screen fails.
          console.warn('Could not return to native setup after signing out.')
        }
      }
      // Cloud: leave the app entirely, a hard load of the marketing home
      // drops all signed-in state (WS connection, caches, sticky entered-app
      // branch) and boots the light marketing bundle. Self-hosted has no
      // marketing surface, so stay in the SPA on the sign-in wall.
      if (!selfHosted) {
        window.location.assign('/')
        return
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] }),
        queryClient.invalidateQueries({ queryKey: ['local-auth-status'] }),
        queryClient.invalidateQueries({ queryKey: ['auth-sessions'] }),
        queryClient.invalidateQueries({ queryKey: ['auth-local-self-passkeys'] }),
        queryClient.invalidateQueries({ queryKey: ['auth-self-profile'] })
      ])
      navigate('/auth', { replace: true })
    }
  })

  const bootstrapError = authBootstrapQuery.error
    ? extractErrorMessage(authBootstrapQuery.error)
    : null
  const logoutError = logoutMutation.error
    ? extractErrorMessage(logoutMutation.error)
    : null
  const openPlatformAccountError = openPlatformAccountMutation.error
    ? extractErrorMessage(openPlatformAccountMutation.error)
    : null
  const profileError = selfProfileQuery.error
    ? extractErrorMessage(selfProfileQuery.error)
    : updateProfileMutation.error
      ? extractErrorMessage(updateProfileMutation.error)
      : null
  const sessionsError = authSessionsQuery.error
    ? extractErrorMessage(authSessionsQuery.error)
    : revokeAuthSessionMutation.error
      ? extractErrorMessage(revokeAuthSessionMutation.error)
      : null
  const sessions = authSessionsQuery.data?.sessions ?? []
  const currentProfile = selfProfileQuery.data?.user ?? null
  const normalizedDisplayName = profileDisplayName.trim() ? profileDisplayName.trim() : null
  const hasProfileChanges = currentProfile != null && normalizedDisplayName !== currentProfile.displayName
  const showsAccountSecuritySection = isAuthenticatedUser && hasEnabledAuthProvider
  // Personal notification delivery (this browser, my inbox) belongs to the
  // account, not to workspace settings: it is per-actor, per-device state that
  // every member owns, and Settings is admin-only. Ask the slot first so an
  // install with no notification plugins gets no empty heading.
  //
  // Catalog-AWARE (`usePluginSlots`), unlike the `account.security` slot below
  // it, and deliberately: security uses the static registry because auth
  // surfaces have to render before plugin-catalog state exists, whereas a
  // channel card for a DISABLED plugin would offer a control whose API is not
  // mounted. The cost is that this section and its nav entry appear once the
  // catalog resolves; showing a dead card sooner is the worse trade.
  const accountNotificationSlots = usePluginSlots('account.notifications')
  const accountMessageSlots = usePluginSlots(ACCOUNT_MESSAGES_SLOT)
  const showsAccountNotificationsSection = isAuthenticatedUser && accountNotificationSlots.length > 0
  const accountHeadingTitle = isAuthenticatedUser
    ? tr('account.heading.user')
    : actorType === 'service-account'
      ? tr('account.heading.service-account')
      : tr('account.heading.account')
  const accountHeadingDescription = isAuthenticatedUser
    ? tr('account.heading.user-description')
    : actorType === 'service-account'
      ? tr('account.heading.service-account-description')
      : tr('account.heading.signed-out-description')
  const sections = useMemo<SectionNavEntry[]>(() => {
    if (!showSectionNav || !isAuthenticatedUser) {
      return []
    }

    const nextSections: SectionNavEntry[] = [
      { id: 'general', label: tr('account.sections.general') },
      { id: 'profile', label: tr('account.sections.profile') }
    ]

    if (showsAccountNotificationsSection) {
      nextSections.push({ id: 'notifications', label: tr('account.sections.notifications') })
    }

    if (showsAccountSecuritySection) {
      nextSections.push({ id: 'security', label: tr('account.sections.security') })
    }

    nextSections.push({ id: 'sessions', label: tr('account.sections.sessions') })
    return nextSections
  }, [isAuthenticatedUser, showSectionNav, showsAccountNotificationsSection, showsAccountSecuritySection, tr])

  async function handleProfileSave() {
    if (!currentProfile) {
      return
    }

    await updateProfileMutation.mutateAsync({
      displayName: normalizedDisplayName
    })
  }

  /**
   * Messages is the only destination card left, and only for people who have no
   * other way in.
   *
   * There is no billing card: the account's own scope ("Billing and licensing")
   * is a destination in the context switcher now, so a card here duplicated a
   * button the shell already shows on every page.
   *
   * There is no messages card for an OPERATOR either: the platform nav carries
   * its own Messages tab, so the card restated a tab they can already see. It
   * stays for everyone else, whose workspaces do not all have that tab.
   *
   * It renders only when a plugin fills the slot: empty in a public build,
   * where the route does not exist and the card would be a dead end.
   */
  const showsMessagesDestination = !isSupportUser && accountMessageSlots.length > 0
  const destinationsSection = showsMessagesDestination ? (
    <Box sx={{ scrollMarginTop: sectionScrollMarginTop }}>
      <AccountDestinationCard
        to={buildAccountPath(location.pathname, ACCOUNT_MESSAGES_SUBPATH)}
        icon={<ForumRoundedIcon />}
        title={tr('account.messages.title')}
        description={tr('account.messages.description')}
      />
    </Box>
  ) : null

  if (shouldOpenPlatformAccount) {
    return (
      <Stack spacing={pageSectionStackSpacing}>
        {showHeading && <Typography level="h3">{tr('account.heading.account')}</Typography>}

        {bootstrapError && (
          <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
            {bootstrapError}
          </Alert>
        )}

        {destinationsSection}

        <PageSectionHeading
          icon={<ManageAccountsRoundedIcon />}
          title={tr('account.platform.title')}
          description={tr('account.platform.description')}
        />

        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1.5}>
              <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                {tr('account.platform.notice')}
              </Alert>
              {openPlatformAccountError && (
                <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                  {openPlatformAccountError}
                </Alert>
              )}
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="flex-end">
                <Button onClick={() => openPlatformAccountMutation.mutate()} loading={openPlatformAccountMutation.isPending}>
                  {tr('account.platform.open')}
                </Button>
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      </Stack>
    )
  }

  return (
    <Stack spacing={pageSectionStackSpacing}>
      {sections.length > 0 && <SectionNav aria-label={tr('account.sections.nav-label')} sections={sections} mb={0} />}
      {isNativeApp() && <NativeWelcomeButton label={tr('account.change-server')} />}

      {showHeading && (
        <AccountPageHeading
          title={accountHeadingTitle}
          description={accountHeadingDescription}
          actions={isAuthenticatedUser ? (
            <Button
              variant="soft"
              color="neutral"
              loading={logoutMutation.isPending}
              onClick={() => logoutMutation.mutate()}
              sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              {tr('account.sign-out')}
            </Button>
          ) : undefined}
        />
      )}

      {bootstrapError && (
        <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
          {bootstrapError}
        </Alert>
      )}

      <Box id="general" sx={{ scrollMarginTop: sectionScrollMarginTop }}>
        <Stack spacing={1.25}>
          {!showHeading && (
            <PageSectionHeading
              icon={<ManageAccountsRoundedIcon />}
              title={accountHeadingTitle}
              description={accountHeadingDescription}
              actions={isAuthenticatedUser ? (
                <Button
                  size="sm"
                  variant="soft"
                  color="neutral"
                  loading={logoutMutation.isPending}
                  onClick={() => logoutMutation.mutate()}
                >
                  {tr('account.sign-out')}
                </Button>
              ) : undefined}
            />
          )}

          {logoutError && (
            <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
              {logoutError}
            </Alert>
          )}

          {actorType === 'service-account' && (
            <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
              {tr('account.service-account-notice')}
            </Alert>
          )}
        </Stack>
      </Box>

      {destinationsSection}

      {isAuthenticatedUser && (
        <Box id="profile" sx={{ scrollMarginTop: sectionScrollMarginTop }}>
          <Stack spacing={1.25}>
            <PageSectionHeading
              icon={<BadgeRoundedIcon />}
              title={tr('account.sections.profile')}
              description={tr('account.profile.description')}
            />

          <Card variant="outlined">
            <CardContent>
              <Stack spacing={1.5}>
                {profileError && (
                  <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                    {profileError}
                  </Alert>
                )}

                {selfProfileQuery.isLoading && !currentProfile ? (
                  <Typography level="body-sm" textColor="text.tertiary">
                    {tr('account.profile.loading')}
                  </Typography>
                ) : (
                  <Stack spacing={1.25}>
                    <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} alignItems={{ xs: 'stretch', md: 'flex-end' }}>
                      <FormControl sx={{ flex: 1 }}>
                        <FormLabel>{tr('account.profile.display-name')}</FormLabel>
                        <Input
                          value={profileDisplayName}
                          onChange={(event) => setProfileDisplayName(event.target.value)}
                          onInput={(event) => setProfileDisplayName((event.target as HTMLInputElement).value)}
                          disabled={updateProfileMutation.isPending}
                          placeholder={tr('account.profile.optional')}
                        />
                      </FormControl>
                      <Button
                        onClick={() => void handleProfileSave()}
                        loading={updateProfileMutation.isPending}
                        disabled={!hasProfileChanges}
                        sx={{ flexShrink: 0 }}
                      >
                        {tr('account.profile.save-display-name')}
                      </Button>
                    </Stack>

                    {hasProfileChanges && !updateProfileMutation.isPending && (
                      <Alert color="primary" variant="soft" startDecorator={<InfoOutlinedIcon />}>
                        {tr('account.profile.display-name-note')}
                      </Alert>
                    )}
                  </Stack>
                )}
              </Stack>
            </CardContent>
          </Card>
          </Stack>
        </Box>
      )}

      {showsAccountNotificationsSection && (
        <Box id="notifications" sx={{ scrollMarginTop: sectionScrollMarginTop }}>
          <Stack spacing={1.25}>
            <PageSectionHeading
              icon={<NotificationsRoundedIcon />}
              title={tr('account.sections.notifications')}
              description={tr('account.notifications.description')}
            />

            <PluginSlot name="account.notifications" />
          </Stack>
        </Box>
      )}

      {showsAccountSecuritySection && (
        <Box id="security" sx={{ scrollMarginTop: sectionScrollMarginTop }}>
          <Stack spacing={1.25}>
            <PageSectionHeading
              icon={<ShieldRoundedIcon />}
              title={tr('account.sections.security')}
              description={tr('account.security.description')}
            />

            <StaticPluginSlot
              name="account.security"
              context={{
                actorType,
                currentProfile,
                profileLoading: selfProfileQuery.isLoading,
                authProviders,
                authBootstrapReady: authBootstrapQuery.isSuccess
              }}
            />
            {!selfHosted && isAuthenticatedUser && (
              <Button component="a" href="/delete-account" variant="plain" color="danger" sx={{ alignSelf: 'flex-start' }}>
                {tr('account.delete-account')}
              </Button>
            )}
          </Stack>
        </Box>
      )}

      {isAuthenticatedUser && (
        <Box id="sessions" sx={{ scrollMarginTop: sectionScrollMarginTop }}>
          <Stack spacing={1.25}>
            <PageSectionHeading
              icon={<DevicesRoundedIcon />}
              title={tr('account.sessions.title')}
              description={tr('account.sessions.description')}
              count={sessions.length}
            />

          <Card variant="outlined">
            <CardContent>
              <Stack spacing={1.5}>
                {sessionsError && (
                  <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                    {sessionsError}
                  </Alert>
                )}

                {!authSessionsQuery.isLoading && sessions.length > 0 && (
                  <Alert color="success" variant="soft" startDecorator={<CheckCircleOutlineRoundedIcon />}>
                    {tr('account.sessions.review-notice')}
                  </Alert>
                )}

                {authSessionsQuery.isLoading ? (
                  <Typography level="body-sm" textColor="text.tertiary">
                    {tr('account.sessions.loading')}
                  </Typography>
                ) : (
                  <AuthSessionList
                    sessions={sessions}
                    emptyMessage={tr('account.sessions.none')}
                    revokingSessionId={revokeAuthSessionMutation.isPending ? revokeAuthSessionMutation.variables ?? null : null}
                    onRevoke={(sessionId) => revokeAuthSessionMutation.mutate(sessionId)}
                  />
                )}
              </Stack>
            </CardContent>
          </Card>
          </Stack>
        </Box>
      )}
    </Stack>
  )
}

/**
 * The panel's own page heading. Distinct from {@link PageSectionHeading}, which titles the
 * sections BELOW it, this one has no icon, count, or rule so the sections cannot outweigh it.
 */
function AccountPageHeading({
  title,
  description,
  actions
}: {
  title: string
  description?: string
  actions?: React.ReactNode
}) {
  return (
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      spacing={1.25}
      justifyContent="space-between"
      alignItems={{ xs: 'flex-start', sm: 'flex-start' }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography level="h3">{title}</Typography>
        {description && (
          <Typography level="body-sm" textColor="text.tertiary">
            {description}
          </Typography>
        )}
      </Box>
      {actions}
    </Stack>
  )
}

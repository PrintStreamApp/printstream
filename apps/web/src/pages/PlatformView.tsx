import React from 'react'
import KeyboardArrowRightRoundedIcon from '@mui/icons-material/KeyboardArrowRightRounded'
import { Alert, Card, Stack, Typography } from '@mui/joy'
import { extractErrorMessage, type AppThemeSetting, type AuthManagementStatus } from '@printstream/shared'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import { AuthAccessSection } from '../components/AuthAccessSection'
import { NestedViewHeader } from '../components/NestedViewHeader'
import { NotificationChannelsPanel } from '../components/NotificationChannelsPanel'
import { useNotificationChannelEntries } from '../hooks/useNotificationChannelEntries'
import { NotificationTemplatesPanel } from '../components/NotificationTemplatesPanel'
import { PluginManagerSection } from '../components/PluginManagerSection'
import { PlatformAuthSummarySection } from '../components/PlatformAuthSummarySection'
import { apiFetch } from '../lib/apiClient'
import { authQueryKeys, resolveAuthScope, useAuthBootstrapQuery } from '../lib/authQuery'
import { ThemeSettingCard } from '../components/settings/ThemeSettingCard'
import { resolveSettingsAuthState } from '../lib/settingsAuth'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { ServerBackupsSection } from '../components/settings/ServerBackupsSection'
import { StaticPluginSlot } from '../plugin/StaticPluginSlot'
import { useTr } from '../localization/i18n'
import { LogsPanel } from './LogsView'

type PlatformSubview = 'root' | 'general' | 'authentication' | 'plugins' | 'notifications' | 'backups' | 'logs' | 'auth-users' | 'auth-roles'

/**
 * Dedicated workspace for platform-wide operations.
 *
 * The theme props mirror the workspace Settings view: the shared value is
 * the platform-scoped `/api/settings` record (the API stores workspaceless
 * requests under a `platform:` key prefix) and the device override is the
 * platform-specific localStorage key owned by App.
 */
export function PlatformView({
  sharedAppTheme,
  deviceAppThemeOverride,
  sharedSettingsError,
  sharedSettingsSaving,
  sharedSettingsSaveError,
  onSetSharedAppTheme,
  onSetDeviceAppTheme,
  onClearDeviceAppThemeOverride
}: {
  sharedAppTheme: AppThemeSetting
  deviceAppThemeOverride: AppThemeSetting | null
  sharedSettingsError: string | null
  sharedSettingsSaving: boolean
  sharedSettingsSaveError: string | null
  onSetSharedAppTheme: (value: AppThemeSetting) => void
  onSetDeviceAppTheme: (value: AppThemeSetting) => void
  onClearDeviceAppThemeOverride: () => void
}) {
  const { tr } = useTr()
  const location = useLocation()
  const navigate = useNavigate()
  const authBootstrapQuery = useAuthBootstrapQuery()
  const { authScopeKey } = resolveAuthScope(authBootstrapQuery.data)
  const authState = authBootstrapQuery.data
    ? resolveSettingsAuthState(authBootstrapQuery.data)
    : null
  const bootstrapCapabilities = authBootstrapQuery.data?.capabilities
  const authProviders = authState?.authProviders ?? []
  const showsAuthSetup = authState?.showsAuthSetup ?? false
  const canViewAuth = authState?.canViewAuth ?? false
  const canManageAuthProviders = authState?.canManageAuthProviders ?? false
  const showsAuthenticationSection = authState?.showsAuthenticationSection ?? false
  const canManageSettings = bootstrapCapabilities?.canManageSettings ?? false
  const canManageSupportAccess = bootstrapCapabilities?.canManageSupportAccess ?? false
  const canManagePlugins = bootstrapCapabilities?.canManagePlugins ?? false
  const canViewLogs = bootstrapCapabilities?.canViewLogs ?? false
  // The Notifications section exists when any notification channel runs on
  // the platform surface (enabled or not: the panel's empty state guides
  // enabling); deployments with none hide the section entirely.
  const hasPlatformNotificationChannels = useNotificationChannelEntries().availableChannels.length > 0
  // Cloud only: on self-hosted installs the same section lives in the
  // workspace Settings (install = workspace there), and showing it twice would
  // present one system as two.
  const { selfHosted } = useRuntimePolicy()
  const showsBackups = canManageSettings && !selfHosted
  const authManagementStatusQuery = useQuery({
    queryKey: authQueryKeys.managementStatus(authScopeKey),
    queryFn: () => apiFetch<AuthManagementStatus>('/api/auth/status'),
    enabled: canViewAuth
  })
  const authManagementStatusError = authManagementStatusQuery.error
    ? extractErrorMessage(authManagementStatusQuery.error)
    : null

  const currentSubview = resolvePlatformSubview(location.pathname)
  const visibleSubview = resolveVisiblePlatformSubview(currentSubview, {
    showsAuthenticationSection,
    canViewAuth,
    canManagePlugins,
    canViewLogs,
    showsBackups
  })

  return (
    <Stack spacing={2}>
      {visibleSubview === 'root' && <Typography level="h3">{tr('platform.title')}</Typography>}

      {visibleSubview === 'root' ? (
        <Stack spacing={1.5}>
          <PlatformOverviewCard
            title={tr('settings.general.title')}
            description={tr('platform.general.summary')}
            onAction={() => navigate('/platform/settings/general')}
          />
          {showsAuthenticationSection && (
            <PlatformOverviewCard
              title={tr('settings.auth.title')}
              description={tr('platform.auth.description')}
              onAction={() => navigate('/platform/settings/authentication')}
            />
          )}
          {canManagePlugins && (
            <PlatformOverviewCard
              title={tr('settings.plugins.title')}
              description={tr('platform.plugins.description')}
              onAction={() => navigate('/platform/settings/plugins')}
            />
          )}
          {hasPlatformNotificationChannels && (
            <PlatformOverviewCard
              title={tr('settings.notifications.title')}
              description={tr('platform.notifications.description')}
              onAction={() => navigate('/platform/settings/notifications')}
            />
          )}
          {showsBackups && (
            <PlatformOverviewCard
              title={tr('settings.backups.title')}
              description={tr('platform.backups.description')}
              onAction={() => navigate('/platform/settings/backups')}
            />
          )}
          {canViewLogs && (
            <PlatformOverviewCard
              title={tr('settings.logs.title')}
              description={tr('platform.logs.description')}
              onAction={() => navigate('/platform/settings/logs')}
            />
          )}
        </Stack>
      ) : visibleSubview === 'general' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('platform.title'), onClick: () => navigate('/platform/settings') },
              { label: tr('settings.general.title') }
            ]}
            description={tr('platform.general.description')}
          />

          {(sharedSettingsError || sharedSettingsSaveError) && (
            <Alert color="danger">
              {sharedSettingsSaveError ?? sharedSettingsError}
            </Alert>
          )}

          <ThemeSettingCard
            sharedAppTheme={sharedAppTheme}
            deviceAppThemeOverride={deviceAppThemeOverride}
            canManageSettings={canManageSettings}
            sharedSettingsSaving={sharedSettingsSaving}
            onSetSharedAppTheme={onSetSharedAppTheme}
            onSetDeviceAppTheme={onSetDeviceAppTheme}
            onClearDeviceAppThemeOverride={onClearDeviceAppThemeOverride}
          />
        </Stack>
      ) : visibleSubview === 'auth-users' || visibleSubview === 'auth-roles' ? (
        <Stack spacing={2}>
          <NestedViewHeader
            crumbs={[
              { label: tr('platform.title'), onClick: () => navigate('/platform/settings') },
              { label: tr('settings.auth.title'), onClick: () => navigate('/platform/settings/authentication') },
              { label: visibleSubview === 'auth-users' ? tr('platform.auth.users-title') : tr('platform.auth.roles-title') }
            ]}
            description={visibleSubview === 'auth-users'
              ? tr('platform.auth.users-description')
              : tr('platform.auth.roles-description')}
          />

          <AuthAccessSection
            status={authManagementStatusQuery.data}
            statusLoading={authManagementStatusQuery.isLoading}
            statusError={authManagementStatusError}
            authProviders={authProviders}
            authScopeKey={authScopeKey}
            actorEmail={authBootstrapQuery.data?.actor.email ?? ''}
            canManageSupportAccess={canManageSupportAccess}
            mode={visibleSubview === 'auth-users' ? 'users' : 'roles'}
            onOpenUsers={() => navigate('/platform/settings/auth/users')}
            onOpenRoles={() => navigate('/platform/settings/auth/roles')}
          />
        </Stack>
      ) : visibleSubview === 'authentication' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('platform.title'), onClick: () => navigate('/platform/settings') },
              { label: tr('settings.auth.title') }
            ]}
            description={tr('platform.auth.description')}
          />

          {showsAuthenticationSection ? (
            <Stack spacing={1.5}>
              <StaticPluginSlot
                name="settings.authenticationProviders"
                context={{
                  authProviders,
                  authBootstrapReady: authBootstrapQuery.isSuccess,
                  authScopeKey,
                  canManageAuthProviders
                }}
              />

              {showsAuthSetup && (
                <StaticPluginSlot
                  name="settings.authenticationSetup"
                  context={{
                    authProviders,
                    authSetupRequired: authBootstrapQuery.data?.setupRequired ?? false,
                    authBootstrapReady: authBootstrapQuery.isSuccess,
                    authWorkspaceId: undefined,
                    authScopeKey,
                    authHost: 'settings',
                    actorType: authBootstrapQuery.data?.actor.type ?? 'anonymous',
                    canManageAuthProviders
                  }}
                />
              )}

              {(canViewAuth || canManageAuthProviders) && (
                <Stack spacing={1.5}>
                  <PlatformAuthSummarySection authBootstrap={authBootstrapQuery.data} authProviders={authProviders} />
                  {canViewAuth && (
                    <AuthAccessSection
                      status={authManagementStatusQuery.data}
                      statusLoading={authManagementStatusQuery.isLoading}
                      statusError={authManagementStatusError}
                      authProviders={authProviders}
                      authScopeKey={authScopeKey}
                      actorEmail={authBootstrapQuery.data?.actor.email ?? ''}
                      canManageSupportAccess={canManageSupportAccess}
                      mode="overview"
                      onOpenUsers={() => navigate('/platform/settings/auth/users')}
                      onOpenRoles={() => navigate('/platform/settings/auth/roles')}
                    />
                  )}
                </Stack>
              )}
            </Stack>
          ) : (
            <Typography level="body-sm" textColor="text.secondary">
              {tr('platform.auth.no-plugin')}
            </Typography>
          )}
        </Stack>
      ) : visibleSubview === 'notifications' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('platform.title'), onClick: () => navigate('/platform/settings') },
              { label: tr('settings.notifications.title') }
            ]}
            description={tr('platform.notifications.description')}
          />
          <NotificationChannelsPanel description={tr('platform.notifications.channels-description')} />
          <NotificationTemplatesPanel scope="platform" />
        </Stack>
      ) : visibleSubview === 'backups' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('platform.title'), onClick: () => navigate('/platform/settings') },
              { label: tr('settings.backups.title') }
            ]}
            description={tr('platform.backups.description')}
          />
          <ServerBackupsSection canManage={canManageSettings} />
        </Stack>
      ) : visibleSubview === 'plugins' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('platform.title'), onClick: () => navigate('/platform/settings') },
              { label: tr('settings.plugins.title') }
            ]}
            description={tr('platform.plugins.description')}
          />
          <PluginManagerSection surface="platform" />
        </Stack>
      ) : (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('platform.title'), onClick: () => navigate('/platform/settings') },
              { label: tr('settings.logs.title') }
            ]}
            description={tr('platform.logs.description')}
          />
          <LogsPanel embedded surface="platform" />
        </Stack>
      )}
    </Stack>
  )
}

function resolvePlatformSubview(pathname: string): PlatformSubview {
  if (pathname === '/platform/settings' || pathname === '/platform/settings/') return 'root'
  if (pathname === '/platform/settings/general') return 'general'
  if (pathname === '/platform/settings/authentication') return 'authentication'
  if (pathname === '/platform/settings/plugins') return 'plugins'
  if (pathname === '/platform/settings/notifications') return 'notifications'
  if (pathname === '/platform/settings/backups') return 'backups'
  if (pathname === '/platform/settings/logs') return 'logs'
  if (pathname === '/platform/settings/auth/users') return 'auth-users'
  if (pathname === '/platform/settings/auth/roles') return 'auth-roles'
  return 'root'
}

function resolveVisiblePlatformSubview(
  subview: PlatformSubview,
  options: {
    showsAuthenticationSection: boolean
    canViewAuth: boolean
    canManagePlugins: boolean
    canViewLogs: boolean
    showsBackups: boolean
  }
): PlatformSubview {
  if (subview === 'authentication' && !options.showsAuthenticationSection) return 'root'
  if ((subview === 'auth-users' || subview === 'auth-roles') && !options.showsAuthenticationSection) return 'root'
  if ((subview === 'auth-users' || subview === 'auth-roles') && !options.canViewAuth) return 'authentication'
  if (subview === 'plugins' && !options.canManagePlugins) return 'root'
  if (subview === 'backups' && !options.showsBackups) return 'root'
  if (subview === 'logs' && !options.canViewLogs) return 'root'
  return subview
}

function PlatformOverviewCard({
  title,
  description,
  onAction
}: {
  title: string
  description: string
  onAction: () => void
}) {
  return (
    <Card
      component="button"
      type="button"
      variant="outlined"
      onClick={onAction}
      sx={{
        p: 2,
        textAlign: 'left',
        cursor: 'pointer',
        transition: 'background-color 0.2s ease, border-color 0.2s ease, transform 0.2s ease',
        '&:hover': {
          backgroundColor: 'background.level1',
          borderColor: 'primary.softColor'
        },
        '&:focus-visible': {
          outline: '2px solid',
          outlineColor: 'focusVisible',
          outlineOffset: '2px'
        }
      }}
    >
      <Stack
        direction="row"
        spacing={1.5}
        justifyContent="space-between"
        alignItems="center"
      >
        <Stack spacing={0.4} sx={{ flex: 1, minWidth: 0 }}>
          <Typography level="title-lg">{title}</Typography>
          <Typography level="body-sm" textColor="text.tertiary">{description}</Typography>
        </Stack>
        <Typography
          aria-hidden="true"
          level="title-lg"
          textColor="text.tertiary"
          sx={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
        >
          <KeyboardArrowRightRoundedIcon />
        </Typography>
      </Stack>
    </Card>
  )
}

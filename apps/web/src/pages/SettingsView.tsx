import React from 'react'
import SettingsRoundedIcon from '@mui/icons-material/SettingsRounded'
import { Alert, FormLabel, Option, Select, Stack, Typography } from '@mui/joy'
import {
  type AppLandingPageSetting,
  type AppThemeSetting,
  DEFAULT_APP_LANDING_PAGE,
  extractErrorMessage,
  type AuthManagementStatus
} from '@printstream/shared'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import { AuthAccessSection } from '../components/AuthAccessSection'
import { pageSectionStackSpacing } from '../components/dashboard/PageSectionHeading'
import { NestedViewHeader } from '../components/NestedViewHeader'
import { NotificationChannelsPanel } from '../components/NotificationChannelsPanel'
import { NotificationTemplatesPanel } from '../components/NotificationTemplatesPanel'
import { NativeAppSettingsButton } from '../native/NativeAppSettingsButton'
import { BridgeSettingsSection } from '../components/settings/BridgeManagementSection'
import { ServerBackupsSection } from '../components/settings/ServerBackupsSection'
import { NavTabOrderEditor } from '../components/settings/NavTabOrderEditor'
import { PluginManagerSection } from '../components/PluginManagerSection'
import { apiFetch } from '../lib/apiClient'
import { authQueryKeys, resolveAuthScope, useAuthBootstrapQuery } from '../lib/authQuery'
import { coreLandingPageOptions, withPrinterViewLandingPageOptions, type LandingPageOption } from '../lib/landingPageOptions'
import { isPrinterViewPath } from '../lib/printerViewRoutes'
import { usePrinterViewsQuery } from '../lib/printerViewsQuery'
import { DeviceOverrideNotice, GeneralSettingCard, GeneralSettingSelectRow } from '../components/settings/GeneralSettingControls'
import { ThemeSettingCard } from '../components/settings/ThemeSettingCard'
import { LanguageSettingCard } from '../components/settings/LanguageSettingCard'
import { CurrencySettingCard } from '../components/settings/CurrencySettingCard'
import { resolveSettingsAuthState } from '../lib/settingsAuth'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { buildWorkspacePath, parseWorkspacePathname } from '../lib/workspaceRoute'
import { StaticPluginSlot } from '../plugin/StaticPluginSlot'
import { PluginSlot } from '../plugin/PluginSlot'
import { LicenseSettingsSection } from './LicenseSettingsSection'
import { SlicingPresetsSettingsSection } from '../components/settings/slicing-presets/SlicingPresetsSection'
import { SlicerEngineVisibilityCard } from './SlicerEngineVisibilityCard'
import { SlicerEnginesSection } from './SlicerEnginesSection'
import { LogsPanel } from './LogsView'
import { SettingsOverviewCard } from '../components/settings/SettingsOverviewCard'
import { tr, useTr } from '../localization/i18n'

type LandingPageSettingSelectValue = AppLandingPageSetting
type DeviceLandingPageSettingSelectValue = 'follow-default' | LandingPageSettingSelectValue
type WidthSettingSelectValue = 'centered' | 'full-width'
type DeviceWidthSettingSelectValue = 'follow-default' | WidthSettingSelectValue
type SettingsSubview = 'root' | 'general' | 'authentication' | 'plugins' | 'notifications' | 'logs' | 'bridges' | 'slicing' | 'backups' | 'auth-users' | 'auth-roles'

/**
 * Settings shell. Uses a card index on the root route and dedicated
 * subviews for each settings area to avoid nested accordion chrome.
 */
export function SettingsView({
  sharedAppTheme,
  sharedUnconstrainedWidth,
  sharedLandingPage,
  deviceAppThemeOverride,
  deviceUnconstrainedWidthOverride,
  deviceLandingPageOverride,
  landingPageOptions = coreLandingPageOptions(),
  sharedSettingsError,
  sharedSettingsSaving,
  sharedSettingsSaveError,
  onSetDeviceAppTheme,
  onClearDeviceAppThemeOverride,
  onSetDeviceUnconstrainedWidth,
  onClearDeviceUnconstrainedWidthOverride,
  onSetDeviceLandingPage,
  onClearDeviceLandingPageOverride,
  onSetSharedAppTheme,
  onSetSharedUnconstrainedWidth,
  onSetSharedLandingPage,
  navTabOptions = [],
  sharedNavTabOrder = [],
  deviceNavTabOrder = null,
  onSetSharedNavTabOrder,
  onSetDeviceNavTabOrder,
  onClearDeviceNavTabOrderOverride
}: {
  sharedAppTheme: AppThemeSetting
  sharedUnconstrainedWidth: boolean
  sharedLandingPage: AppLandingPageSetting
  deviceAppThemeOverride: AppThemeSetting | null
  deviceUnconstrainedWidthOverride: boolean | null
  deviceLandingPageOverride: AppLandingPageSetting | null
  landingPageOptions?: ReadonlyArray<LandingPageOption>
  sharedSettingsError: string | null
  sharedSettingsSaving: boolean
  sharedSettingsSaveError: string | null
  onSetDeviceAppTheme: (value: AppThemeSetting) => void
  onClearDeviceAppThemeOverride: () => void
  onSetDeviceUnconstrainedWidth: (value: boolean) => void
  onClearDeviceUnconstrainedWidthOverride: () => void
  onSetDeviceLandingPage: (value: AppLandingPageSetting) => void
  onClearDeviceLandingPageOverride: () => void
  onSetSharedAppTheme: (value: AppThemeSetting) => void
  onSetSharedUnconstrainedWidth: (value: boolean) => void
  onSetSharedLandingPage: (value: AppLandingPageSetting) => void
  /** The reorderable nav tabs (value + label), used to render the order editors. */
  navTabOptions?: ReadonlyArray<{ value: string; label: string }>
  sharedNavTabOrder?: ReadonlyArray<string>
  deviceNavTabOrder?: ReadonlyArray<string> | null
  onSetSharedNavTabOrder?: (order: string[]) => void
  onSetDeviceNavTabOrder?: (order: string[]) => void
  onClearDeviceNavTabOrderOverride?: () => void
}) {
  const { tr } = useTr()
  const location = useLocation()
  const navigate = useNavigate()
  const authBootstrapQuery = useAuthBootstrapQuery()
  const { authWorkspaceId, authScopeKey } = resolveAuthScope(authBootstrapQuery.data)
  const authState = authBootstrapQuery.data
    ? resolveSettingsAuthState(authBootstrapQuery.data)
    : null
  const bootstrapCapabilities = authBootstrapQuery.data?.capabilities
  const authProviders = authState?.authProviders ?? []
  const showsAuthSetup = authState?.showsAuthSetup ?? false
  const canViewAuth = authState?.canViewAuth ?? false
  const canManageAuthProviders = authState?.canManageAuthProviders ?? false
  const canManageSettings = bootstrapCapabilities?.canManageSettings ?? false
  const canManageSupportAccess = bootstrapCapabilities?.canManageSupportAccess ?? false
  const showsAuthenticationSection = authState?.showsAuthenticationSection ?? false
  const hasWorkspaceContext = authBootstrapQuery.data?.workspace != null
  const platformAuthEnabled = authBootstrapQuery.data?.platformAuthEnabled ?? false
  const demoSettingsLocked = authBootstrapQuery.data?.workspace?.slug === 'demo'
  // Managed-bridge installs own a single bundled bridge the operator never
  // manages, so the entire Bridges surface is hidden.
  const { managedBridge, selfHosted } = useRuntimePolicy()
  // Self-hosted (OSS) is a single-workspace install with no platform auth step,
  // so the workspace configures its own sign-in directly; the cloud gates the
  // workspace section on platform auth existing first.
  const showsWorkspaceAuthenticationSection = hasWorkspaceContext
    && showsAuthenticationSection && (platformAuthEnabled || selfHosted)
  const showsWorkspacePluginManager = hasWorkspaceContext && canManageSettings
  const showsWorkspaceNotifications = hasWorkspaceContext && canManageSettings
  const showsWorkspaceLogs = hasWorkspaceContext && canManageSettings
  const showsWorkspaceBridges = hasWorkspaceContext && canManageSettings && !managedBridge
  // Shown everywhere, unlike before. INSTALLING an engine is still self-hosted
  // only: the slicer is shared, so one tenant's removal would break another's
  // slicing, and the API refuses it there. But choosing which engines this
  // workspace SHOWS is a per-workspace preference that matters most on the
  // hosted plan, where every version is installed and most workspaces want one.
  const showsSlicerEngines = hasWorkspaceContext && canManageSettings
  // Whole-install backups exist on self-hosted deployments only; the cloud has
  // operator-level backups and the API 404s the surface there.
  const showsServerBackups = hasWorkspaceContext && canManageSettings && selfHosted
  const workspacePath = parseWorkspacePathname(location.pathname)
  const currentSubview = resolveSettingsSubview(workspacePath.appPathname)
  const settingsPath = (path = '/settings') => workspacePath.workspaceSlug
    ? buildWorkspacePath(workspacePath.workspaceSlug, path)
    : path
  const visibleSubview = resolveVisibleWorkspaceSettingsSubview(currentSubview, {
    showsWorkspaceAuthenticationSection,
    showsWorkspacePluginManager,
    showsWorkspaceNotifications,
    showsWorkspaceLogs,
    showsWorkspaceBridges,
    showsSlicerEngines,
    showsServerBackups,
    canViewAuth
  })
  const authManagementStatusQuery = useQuery({
    queryKey: authQueryKeys.managementStatus(authScopeKey),
    queryFn: () => apiFetch<AuthManagementStatus>('/api/auth/status'),
    enabled: canViewAuth
  })
  const authManagementStatusError = authManagementStatusQuery.error
    ? extractErrorMessage(authManagementStatusQuery.error)
    : null
  const sharedLandingPageSelectValue: LandingPageSettingSelectValue = sharedLandingPage
  const deviceLandingPageSelectValue: DeviceLandingPageSettingSelectValue = deviceLandingPageOverride ?? 'follow-default'
  const sharedWidthSelectValue: WidthSettingSelectValue = sharedUnconstrainedWidth ? 'full-width' : 'centered'
  const deviceWidthSelectValue: DeviceWidthSettingSelectValue = deviceUnconstrainedWidthOverride == null
    ? 'follow-default'
    : deviceUnconstrainedWidthOverride
      ? 'full-width'
      : 'centered'
  // Saved printer views are offered as landing targets alongside the core
  // pages. Fetched only while the General section is open: the rest of the
  // settings shell has no use for the list.
  const printerViewsQuery = usePrinterViewsQuery(visibleSubview === 'general' && hasWorkspaceContext)
  const landingPageOptionsWithViews = React.useMemo(
    () => withPrinterViewLandingPageOptions(landingPageOptions, printerViewsQuery.data?.views ?? []),
    [landingPageOptions, printerViewsQuery.data]
  )
  const resolvedLandingPageOptions = React.useMemo(
    () => ensureLandingPageOptions(landingPageOptionsWithViews, [sharedLandingPage, deviceLandingPageOverride]),
    [deviceLandingPageOverride, landingPageOptionsWithViews, sharedLandingPage]
  )
  return (
    <Stack spacing={2}>
      {visibleSubview === 'root' && <Typography level="h3" startDecorator={<SettingsRoundedIcon />}>{tr('settings.title')}</Typography>}
      {demoSettingsLocked && (
        <Alert color="warning" variant="soft">
          {tr('settings.demo-locked')}
        </Alert>
      )}

      {visibleSubview === 'root' ? (
        <Stack spacing={1.5}>
          <NativeAppSettingsButton />
          <SettingsOverviewCard
            title={tr('settings.general.title')}
            description={tr('settings.general.description')}
            onAction={() => navigate(settingsPath('/settings/general'))}
          />

          {selfHosted && <LicenseSettingsSection canManage={canManageSettings} />}

          {showsWorkspaceAuthenticationSection && (
            <SettingsOverviewCard
              title={tr('settings.auth.title')}
              description={selfHosted
                ? tr('settings.auth.overview-self-hosted')
                : tr('settings.auth.overview-cloud')}
              onAction={() => navigate(settingsPath('/settings/authentication'))}
            />
          )}

          {showsWorkspacePluginManager && (
            <SettingsOverviewCard
              title={tr('settings.plugins.title')}
              description={tr('settings.plugins.description')}
              onAction={() => navigate(settingsPath('/settings/plugins'))}
            />
          )}

          <PluginSlot name="settings.overview" />

          {showsWorkspaceNotifications && (
            <SettingsOverviewCard
              title={tr('settings.notifications.title')}
              description={tr('settings.notifications.description')}
              onAction={() => navigate(settingsPath('/settings/notifications'))}
            />
          )}

          {showsWorkspaceBridges && (
            <SettingsOverviewCard
              title={tr('settings.bridges.title')}
              description={tr('settings.bridges.overview')}
              onAction={() => navigate(settingsPath('/settings/bridges'))}
            />
          )}

          {showsSlicerEngines && (
            <SettingsOverviewCard
              title={tr('settings.slicing.title')}
              description={tr('settings.slicing.overview')}
              onAction={() => navigate(settingsPath('/settings/slicing'))}
            />
          )}

          {showsServerBackups && (
            <SettingsOverviewCard
              title={tr('settings.backups.title')}
              description={tr('settings.backups.description')}
              onAction={() => navigate(settingsPath('/settings/backups'))}
            />
          )}

          {showsWorkspaceLogs && (
            <SettingsOverviewCard
              title={tr('settings.logs.title')}
              description={tr('settings.logs.description')}
              onAction={() => navigate(settingsPath('/settings/logs'))}
            />
          )}
        </Stack>
      ) : visibleSubview === 'auth-users' || visibleSubview === 'auth-roles' ? (
        <Stack spacing={pageSectionStackSpacing}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.auth.title'), onClick: () => navigate(settingsPath('/settings/authentication')) },
              { label: visibleSubview === 'auth-users' ? tr('settings.auth.users') : tr('settings.auth.roles') }
            ]}
            description={visibleSubview === 'auth-users'
              ? tr('settings.auth.users-description')
              : tr('settings.auth.roles-description')}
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
            onOpenUsers={() => navigate(settingsPath('/settings/auth/users'))}
            onOpenRoles={() => navigate(settingsPath('/settings/auth/roles'))}
          />
        </Stack>
      ) : visibleSubview === 'general' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.general.title') }
            ]}
            description={tr('settings.general.description')}
          />

          {(sharedSettingsError || sharedSettingsSaveError) && (
            <Alert color="danger">
              {sharedSettingsSaveError ?? sharedSettingsError}
            </Alert>
          )}

          <LanguageSettingCard />

          <CurrencySettingCard />

          <ThemeSettingCard
            sharedAppTheme={sharedAppTheme}
            deviceAppThemeOverride={deviceAppThemeOverride}
            canManageSettings={canManageSettings}
            sharedSettingsSaving={sharedSettingsSaving}
            onSetSharedAppTheme={onSetSharedAppTheme}
            onSetDeviceAppTheme={onSetDeviceAppTheme}
            onClearDeviceAppThemeOverride={onClearDeviceAppThemeOverride}
          />

          {/*
            Hidden where there is nothing to choose between. A self-hosted
            workspace has exactly one destination, and the shell forces it, a
            picker that silently loses every time is worse than no picker. The
            nav-order card below hides itself the same way, via its own empty
            option list.
          */}
          {landingPageOptions.length > 0 && (
          <GeneralSettingCard
            title={tr('settings.general.default-page')}
            description={tr('settings.general.default-page-description')}
            resetDisabled={deviceLandingPageOverride == null && !(canManageSettings && sharedLandingPage !== DEFAULT_APP_LANDING_PAGE)}
            onReset={() => {
              if (canManageSettings) onSetSharedLandingPage(DEFAULT_APP_LANDING_PAGE)
              onClearDeviceLandingPageOverride()
            }}
          >
            <GeneralSettingSelectRow label={tr('settings.general.default-setting')}>
              <Select<LandingPageSettingSelectValue>
                value={sharedLandingPageSelectValue}
                disabled={sharedSettingsSaving}
                onChange={(_event, value) => {
                  if (!value) return
                  onSetSharedLandingPage(value)
                }}
              >
                {resolvedLandingPageOptions.map((option) => <Option key={option.value} value={option.value}>{option.label}</Option>)}
              </Select>
            </GeneralSettingSelectRow>

            <GeneralSettingSelectRow label={tr('settings.general.this-device')}>
              <Select<DeviceLandingPageSettingSelectValue>
                value={deviceLandingPageSelectValue}
                onChange={(_event, value) => {
                  if (!value) return
                  if (value === 'follow-default') {
                    onClearDeviceLandingPageOverride()
                    return
                  }
                  onSetDeviceLandingPage(value)
                }}
              >
                <Option value="follow-default">{tr('settings.general.follow-default')}</Option>
                {resolvedLandingPageOptions.map((option) => (
                  <Option key={option.value} value={option.value}>{tr('settings.printer-view.on-this-device', { name: option.label })}</Option>
                ))}
              </Select>
            </GeneralSettingSelectRow>

            {deviceLandingPageOverride != null && (
              <DeviceOverrideNotice
                message={tr('settings.general.landing-override')}
                onClear={onClearDeviceLandingPageOverride}
              />
            )}
          </GeneralSettingCard>
          )}

          <GeneralSettingCard
            title={tr('settings.general.width')}
            description={tr('settings.general.width-description')}
            resetDisabled={deviceUnconstrainedWidthOverride == null && !(canManageSettings && sharedUnconstrainedWidth)}
            onReset={() => {
              if (canManageSettings) onSetSharedUnconstrainedWidth(false)
              onClearDeviceUnconstrainedWidthOverride()
            }}
          >
            <GeneralSettingSelectRow label={tr('settings.general.default-setting')}>
              <Select<WidthSettingSelectValue>
                value={sharedWidthSelectValue}
                disabled={sharedSettingsSaving}
                onChange={(_event, value) => {
                  if (!value) return
                  onSetSharedUnconstrainedWidth(value === 'full-width')
                }}
              >
                <Option value="centered">{tr('settings.general.width-centered')}</Option>
                <Option value="full-width">{tr('settings.general.width')}</Option>
              </Select>
            </GeneralSettingSelectRow>

            <GeneralSettingSelectRow label={tr('settings.general.this-device')}>
              <Select<DeviceWidthSettingSelectValue>
                value={deviceWidthSelectValue}
                onChange={(_event, value) => {
                  if (!value) return
                  if (value === 'follow-default') {
                    onClearDeviceUnconstrainedWidthOverride()
                    return
                  }
                  onSetDeviceUnconstrainedWidth(value === 'full-width')
                }}
              >
                <Option value="follow-default">{tr('settings.general.follow-default')}</Option>
                <Option value="centered">{tr('settings.general.width-centered-device')}</Option>
                <Option value="full-width">{tr('settings.general.width-full-device')}</Option>
              </Select>
            </GeneralSettingSelectRow>

            {deviceUnconstrainedWidthOverride != null && (
              <DeviceOverrideNotice
                message={tr('settings.general.width-override')}
                onClear={onClearDeviceUnconstrainedWidthOverride}
              />
            )}
          </GeneralSettingCard>

          {onSetSharedNavTabOrder && onSetDeviceNavTabOrder && onClearDeviceNavTabOrderOverride && navTabOptions.length > 0 && (
            <GeneralSettingCard
              title={tr('settings.general.nav-order')}
              description={tr('settings.general.nav-order-description')}
              resetDisabled={deviceNavTabOrder == null && !(canManageSettings && sharedNavTabOrder.length > 0)}
              onReset={() => {
                if (canManageSettings) onSetSharedNavTabOrder?.([])
                onClearDeviceNavTabOrderOverride?.()
              }}
            >
              <Stack spacing={0.5}>
                <FormLabel>{tr('settings.general.default-order')}</FormLabel>
                <NavTabOrderEditor
                  options={navTabOptions}
                  order={sharedNavTabOrder}
                  onChange={onSetSharedNavTabOrder}
                  disabled={!canManageSettings || sharedSettingsSaving}
                />
              </Stack>

              <Stack spacing={0.5}>
                <FormLabel>{tr('settings.general.this-device')}</FormLabel>
                <NavTabOrderEditor
                  options={navTabOptions}
                  order={deviceNavTabOrder ?? sharedNavTabOrder}
                  onChange={onSetDeviceNavTabOrder}
                />
              </Stack>

              {deviceNavTabOrder != null && (
                <DeviceOverrideNotice
                  message={tr('settings.general.nav-order-override')}
                  onClear={onClearDeviceNavTabOrderOverride}
                />
              )}
            </GeneralSettingCard>
          )}
        </Stack>
      ) : visibleSubview === 'authentication' ? (
        // Section spacing, not card spacing: the provider panels and `AuthAccessSection`'s own
        // sections stack as peers here, so they need the same gap as sections anywhere else.
        <Stack spacing={pageSectionStackSpacing}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.auth.title') }
            ]}
            description={selfHosted
              ? tr('settings.auth.page-self-hosted')
              : tr('settings.auth.page-cloud')}
          />

          {/* The provider panels are a CARD LIST, so they keep card spacing among themselves; the
              section gap belongs between this group and the sections below, not inside it. */}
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

            {showsAuthSetup && (!hasWorkspaceContext || selfHosted) && (
              <StaticPluginSlot
                name="settings.authenticationSetup"
                context={{
                  authProviders,
                  authSetupRequired: authBootstrapQuery.data?.setupRequired ?? false,
                  authBootstrapReady: authBootstrapQuery.isSuccess,
                  authWorkspaceId,
                  authScopeKey,
                  authHost: 'settings',
                  actorType: authBootstrapQuery.data?.actor.type ?? 'anonymous',
                  canManageAuthProviders
                }}
              />
            )}
          </Stack>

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
              onOpenUsers={() => navigate(settingsPath('/settings/auth/users'))}
              onOpenRoles={() => navigate(settingsPath('/settings/auth/roles'))}
            />
          )}
        </Stack>
      ) : visibleSubview === 'plugins' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.plugins.title') }
            ]}
            description={tr('settings.plugins.description')}
          />
          <PluginManagerSection surface="workspace" />
        </Stack>
      ) : visibleSubview === 'bridges' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.bridges.title') }
            ]}
            description={tr('settings.bridges.page')}
          />
          <BridgeSettingsSection />
        </Stack>
      ) : visibleSubview === 'slicing' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.slicing.title') }
            ]}
            description={tr('settings.slicing.page')}
          />
          <SlicerEngineVisibilityCard canManage={canManageSettings} />
          {/* Installing and removing stays self-hosted: the slicer is shared by
              every workspace, so on the hosted plan one admin's removal would
              break slicing for the rest. */}
          {selfHosted && <SlicerEnginesSection canManage={canManageSettings} />}

          {/* The SAME manager the editor opens from its gear, not a second one.
              Presets were reachable only from inside the editor, which meant
              curating a workspace's shared presets required opening a model
              first. Mirrored rather than moved: picking a preset mid-edit and
              curating the library are different jobs, and the editor's dialog
              is the right surface for the first. */}
          {/* Heading only: the section carries its own explanation, and two
              descriptions stacked read as a rendering fault. */}
          <Typography level="title-sm">{tr('settings.slicing.presets')}</Typography>
          <SlicingPresetsSettingsSection />
        </Stack>
      ) : visibleSubview === 'backups' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.backups.title') }
            ]}
            description={tr('settings.backups.description')}
          />
          <ServerBackupsSection canManage={canManageSettings} />
        </Stack>
      ) : visibleSubview === 'notifications' ? (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.notifications.title') }
            ]}
            description={tr('settings.notifications.description')}
          />
          {/* Says the scope, as the platform side already does. The same panel
              configures two different stores depending on where it is opened,
              and only one of them said which. */}
          <NotificationChannelsPanel description={tr('settings.notifications.channels-scope')} />
          <NotificationTemplatesPanel />
        </Stack>
      ) : (
        <Stack spacing={1.5}>
          <NestedViewHeader
            crumbs={[
              { label: tr('settings.title'), onClick: () => navigate(settingsPath()) },
              { label: tr('settings.logs.title') }
            ]}
            description={tr('settings.logs.description')}
          />
          <LogsPanel embedded surface="workspace" />
        </Stack>
      )}
    </Stack>
  )
}

function resolveSettingsSubview(pathname: string): SettingsSubview {
  if (pathname === '/settings' || pathname === '/settings/') return 'root'
  if (pathname === '/settings/authentication') return 'authentication'
  if (pathname === '/settings/plugins') return 'plugins'
  if (pathname === '/settings/notifications') return 'notifications'
  if (pathname === '/settings/logs') return 'logs'
  if (pathname === '/settings/bridges') return 'bridges'
  if (pathname === '/settings/slicing') return 'slicing'
  if (pathname === '/settings/backups') return 'backups'
  if (pathname === '/settings/auth/users') return 'auth-users'
  if (pathname === '/settings/auth/roles') return 'auth-roles'
  if (pathname === '/settings/general') return 'general'
  return 'root'
}

function resolveVisibleWorkspaceSettingsSubview(
  subview: SettingsSubview,
  options: {
    showsWorkspaceAuthenticationSection: boolean
    showsWorkspacePluginManager: boolean
    showsWorkspaceNotifications: boolean
    showsWorkspaceLogs: boolean
    showsWorkspaceBridges: boolean
    showsSlicerEngines: boolean
    showsServerBackups: boolean
    canViewAuth: boolean
  }
) {
  if (subview === 'authentication' && !options.showsWorkspaceAuthenticationSection) return 'root'
  if ((subview === 'auth-users' || subview === 'auth-roles') && !options.showsWorkspaceAuthenticationSection) return 'root'
  if ((subview === 'auth-users' || subview === 'auth-roles') && !options.canViewAuth) return 'authentication'
  if (subview === 'plugins' && !options.showsWorkspacePluginManager) return 'root'
  if (subview === 'notifications' && !options.showsWorkspaceNotifications) return 'root'
  if (subview === 'logs' && !options.showsWorkspaceLogs) return 'root'
  if (subview === 'bridges' && !options.showsWorkspaceBridges) return 'root'
  if (subview === 'slicing' && !options.showsSlicerEngines) return 'root'
  if (subview === 'backups' && !options.showsServerBackups) return 'root'
  return subview
}

function ensureLandingPageOptions(
  options: ReadonlyArray<LandingPageOption>,
  selectedValues: ReadonlyArray<AppLandingPageSetting | null>
): ReadonlyArray<LandingPageOption> {
  const result = [...options]
  const seen = new Set(result.map((option) => option.value))

  for (const value of selectedValues) {
    if (!value || seen.has(value)) {
      continue
    }
    result.push({
      value,
      label: tr('settings.general.landing-unavailable', { label: formatLandingPageLabel(value) })
    })
    seen.add(value)
  }

  return result
}

function formatLandingPageLabel(value: string): string {
  // A stored view address whose view has not loaded (or was deleted): the raw
  // path would render as a meaningless id, so name the kind instead.
  if (isPrinterViewPath(value)) return tr('settings.general.printers-view')
  return value
    .replace(/^\//, '')
    .split('/')
    .flatMap((segment) => segment.split('-'))
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(' ')
}

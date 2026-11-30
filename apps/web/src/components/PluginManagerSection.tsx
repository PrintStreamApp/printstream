import React, { useRef, useState, type ReactNode } from 'react'
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  DialogActions,
  DialogContent,
  DialogTitle,
  ModalClose,
  ModalDialog,
  Stack,
  Switch,
  Typography
} from '@mui/joy'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded'
import KeyboardArrowRightRoundedIcon from '@mui/icons-material/KeyboardArrowRightRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  extractErrorMessage,
  type PluginManagementEntry,
  type PluginManagementResponse,
  type PluginSurface,
  type UpdateWorkspacePluginAvailabilityInput
} from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { buildApiUrl } from '../lib/apiUrl'
import { invalidatePluginRelatedQueries } from '../lib/pluginQueryInvalidation'
import { usePluginCatalogQuery } from '../lib/pluginCatalogQuery'
import {
  comparePluginEntriesByDisplayName,
  getPluginDescription,
  getPluginDisplayName,
  isAuthPlugin,
  isNotificationPlugin,
  isPluginAvailableInCurrentContext,
  isPluginEnabled,
  isPluginInstalled,
  mergePlugins,
  pluginSupportsDeployment,
  pluginHasManagerSurface,
  shouldRenderPluginSettingsPanel,
  type ApiPluginInfo,
  type MergedPluginEntry
} from '../lib/pluginSettings'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { toast } from '../lib/toast'
import { webPluginRegistry } from '../plugin/registry'
import { BackAwareModal as Modal } from './BackAwareModal'
import { ListSkeleton } from '../components/ListSkeleton'
import { RichText } from '../localization/RichText'
import { tr, trText, useTr } from '../localization/i18n'

type PluginManagerSectionProps = {
  surface: PluginSurface
}

/**
 * Split plugin manager used by both the platform workspace and workspace settings.
 *
 * Platform mode manages installation for platform-only plugins and workspace-use
 * policy for workspace plugins. Workspace mode shows only the allowed plugins and
 * lets each workspace enable or disable them locally.
 */
export function PluginManagerSection({ surface }: PluginManagerSectionProps) {
  const { tr } = useTr()
  const { demoMode, selfHosted } = useRuntimePolicy()
  const queryClient = useQueryClient()
  const isPlatformManager = surface === 'platform'
  const platformQuery = useQuery({
    queryKey: ['admin-plugins'],
    queryFn: () => apiFetch<PluginManagementResponse>('/api/admin/plugins'),
    enabled: isPlatformManager
  })
  const workspaceQuery = usePluginCatalogQuery({
    enabled: !isPlatformManager,
    suppressGlobalErrorToast: true
  })

  const apiPlugins = isPlatformManager
    ? (platformQuery.data?.plugins ?? [])
    : (workspaceQuery.data?.plugins ?? [])

  const setEnabled = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      apiFetch(`/api/admin/plugins/${name}/enabled`, {
        method: 'POST',
        body: { enabled }
      }),
    onSuccess: async (_data, variables) => {
      await invalidatePluginRelatedQueries(queryClient)
      toast.success(pluginToggleMessage(variables.name, variables.enabled))
    }
  })

  const setPlatformEnabled = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      apiFetch(`/api/admin/plugins/${name}/platform-enabled`, {
        method: 'POST',
        body: { enabled }
      }),
    onSuccess: async (_data, variables) => {
      await invalidatePluginRelatedQueries(queryClient)
      toast.success(pluginToggleMessage(variables.name, variables.enabled))
    }
  })

  const install = useMutation({
    mutationFn: (name: string) => apiFetch(`/api/admin/plugins/${name}/install`, { method: 'POST' }),
    onSuccess: () => invalidatePluginRelatedQueries(queryClient)
  })

  const uninstall = useMutation({
    mutationFn: (name: string) => apiFetch(`/api/admin/plugins/${name}/uninstall`, { method: 'POST' }),
    onSuccess: () => invalidatePluginRelatedQueries(queryClient)
  })

  const setWorkspaceAvailability = useMutation({
    mutationFn: ({ name, body }: { name: string; body: UpdateWorkspacePluginAvailabilityInput }) =>
      apiFetch(`/api/admin/plugins/${name}/workspace-availability`, {
        method: 'PUT',
        body
      }),
    onSuccess: () => invalidatePluginRelatedQueries(queryClient)
  })

  const setWorkspaceEnabled = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      apiFetch(`/api/plugin-catalog/${name}/enabled`, {
        method: 'POST',
        body: { enabled }
      }),
    onSuccess: async (_data, variables) => {
      await invalidatePluginRelatedQueries(queryClient)
      toast.success(pluginToggleMessage(variables.name, variables.enabled))
    }
  })

  const uploadInputRef = useRef<HTMLInputElement | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const uploadInstall = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData()
      form.append('package', file)
      const response = await fetch(buildApiUrl('/api/admin/plugins/upload'), {
        method: 'POST',
        body: form
      })
      const contentType = response.headers.get('content-type') ?? ''
      const payload = contentType.includes('application/json')
        ? await response.json()
        : await response.text()
      if (!response.ok) {
        throw new Error(extractErrorMessage(payload, tr('uploads.failed-status', { status: response.status }), trText))
      }
      return payload
    },
    onSuccess: () => {
      setUploadError(null)
      void invalidatePluginRelatedQueries(queryClient)
    },
    onError: (error: Error) => setUploadError(error.message)
  })

  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null)
  const pendingName =
    install.variables
    ?? uninstall.variables
    ?? setEnabled.variables?.name
    ?? setPlatformEnabled.variables?.name
    ?? setWorkspaceAvailability.variables?.name
    ?? setWorkspaceEnabled.variables?.name

  const webPlugins = webPluginRegistry.list()
  const hasPluginState = isPlatformManager
    ? platformQuery.data?.plugins != null
    : workspaceQuery.data?.plugins != null
  const merged = hasPluginState
    ? mergePlugins(apiPlugins, webPlugins)
      .filter((entry) => !isAuthPlugin(entry.name))
      // Deployment-specific web companions have no backend on the other host.
      .filter((entry) => pluginSupportsDeployment(entry.web ?? {}, selfHosted))
    : []
  const platformEntries = merged.filter((entry) => pluginHasManagerSurface(entry, 'platform') && !pluginHasManagerSurface(entry, 'workspace'))
  const workspaceEntries = merged.filter((entry) => pluginHasManagerSurface(entry, 'workspace'))
  const visibleEntries = isPlatformManager
    ? []
    : workspaceEntries.filter((entry) => isPluginAvailableInCurrentContext(entry))
  const installedCount = (isPlatformManager ? workspaceEntries : visibleEntries)
    .filter((entry) => isPluginInstalled(entry))
    .length
  const activeQuery = isPlatformManager ? platformQuery : workspaceQuery
  const confirmUninstallSource = apiPlugins.find((plugin) => plugin.name === confirmUninstall)?.source
  const confirmUninstallName = confirmUninstall ? getPluginDisplayName(confirmUninstall, confirmUninstallSource) : ''

  return (
    <Stack spacing={1.5}>
      {isPlatformManager && selfHosted && demoMode && (
        <Typography level="body-sm" textColor="text.tertiary">
          {tr('plugins.demo-uploads-disabled')}
        </Typography>
      )}

      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        justifyContent="space-between"
      >
        <Typography level="body-sm" textColor="text.tertiary">
          {tr('plugins.installed-count', { installed: installedCount, total: (isPlatformManager ? workspaceEntries : visibleEntries).length })}
        </Typography>
        {/* External plugin installs are self-hosted only; hosted deployments ship every plugin with the codebase. */}
        {isPlatformManager && selfHosted && (
          <Stack direction="row" spacing={1} alignItems="center">
            {!demoMode && (
              <>
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept=".zip"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file) uploadInstall.mutate(file)
                    event.target.value = ''
                  }}
                />
                <Button
                  size="sm"
                  variant="solid"
                  color="primary"
                  loading={uploadInstall.isPending}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  {tr('plugins.install-upload')}
                </Button>
              </>
            )}
          </Stack>
        )}
      </Stack>

      {uploadError && (
        <Typography level="body-sm" color="danger">
          {uploadError}
        </Typography>
      )}

      {activeQuery.isLoading && <ListSkeleton rows={3} />}
      {activeQuery.error && (
        <Typography color="danger" level="body-sm">
          {(activeQuery.error as Error).message}
        </Typography>
      )}

      {isPlatformManager ? (
        <>
          <PluginSectionCard
            title={tr('plugins.platform.title')}
            summary={tr('plugins.platform.summary')}
            entries={platformEntries}
            surface={surface}
            pendingName={pendingName}
            setEnabled={setEnabled.mutate}
            setPlatformEnabled={setPlatformEnabled.mutate}
            install={install.mutate}
            uninstall={setConfirmUninstall}
            installPending={install.isPending}
            uninstallPending={uninstall.isPending}
            setEnabledPending={setEnabled.isPending}
          />
          <PluginSectionCard
            title={tr('plugins.workspace.title')}
            summary={tr('plugins.workspace.summary')}
            entries={workspaceEntries}
            surface={surface}
            pendingName={pendingName}
            setEnabled={setEnabled.mutate}
            setPlatformEnabled={setPlatformEnabled.mutate}
            install={install.mutate}
            uninstall={setConfirmUninstall}
            installPending={install.isPending}
            uninstallPending={uninstall.isPending}
            setEnabledPending={setEnabled.isPending}
            renderExtra={(entry) => {
              const plugin = asManagementPlugin(entry.api)
              if (!plugin?.workspaceAvailability) return null
              return (
                <WorkspaceAvailabilityEditor
                  plugin={plugin}
                  busy={pendingName === entry.name && setWorkspaceAvailability.isPending}
                  onChange={(next) => {
                    setWorkspaceAvailability.mutate({
                      name: plugin.name,
                      body: next
                    })
                  }}
                />
              )
            }}
          />
        </>
      ) : (
        <PluginSectionCard
          title={tr('plugins.title')}
          summary={tr('plugins.summary')}
          entries={visibleEntries}
          surface={surface}
          showHeader={false}
          pendingName={pendingName}
          setEnabled={setWorkspaceEnabled.mutate}
          install={install.mutate}
          uninstall={setConfirmUninstall}
          installPending={install.isPending}
          uninstallPending={uninstall.isPending}
          setEnabledPending={setWorkspaceEnabled.isPending}
          emptyMessage={tr('plugins.empty-workspace')}
        />
      )}

      <Modal open={confirmUninstall != null} onClose={() => setConfirmUninstall(null)}>
        <ModalDialog variant="outlined" role="alertdialog">
          <ModalClose />
          <DialogTitle>{tr('plugins.uninstall.title')}</DialogTitle>
          <DialogContent>
            <Typography level="body-sm">
              <RichText
                i18nKey="plugins.uninstall.confirm-body"
                values={{ name: confirmUninstallName }}
                tags={{ strong: (children) => <strong>{children}</strong> }}
              />
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button variant="plain" color="neutral" onClick={() => setConfirmUninstall(null)}>
              {tr('common.cancel')}
            </Button>
            <Button
              variant="solid"
              color="danger"
              loading={uninstall.isPending}
              startDecorator={<DeleteRoundedIcon />}
              onClick={() => {
                if (confirmUninstall) {
                  uninstall.mutate(confirmUninstall, {
                    onSettled: () => setConfirmUninstall(null)
                  })
                }
              }}
            >
              {tr('plugins.uninstall.action')}
            </Button>
          </DialogActions>
        </ModalDialog>
      </Modal>
    </Stack>
  )
}

function PluginSectionCard({
  title,
  summary,
  entries,
  surface,
  framed = true,
  showHeader = true,
  pendingName,
  setEnabled,
  setPlatformEnabled,
  install,
  uninstall,
  installPending,
  uninstallPending,
  setEnabledPending,
  renderExtra,
  emptyMessage
}: {
  title: string
  summary: string
  entries: MergedPluginEntry[]
  surface: PluginSurface
  framed?: boolean
  showHeader?: boolean
  pendingName: string | undefined
  setEnabled: (input: { name: string; enabled: boolean }) => void
  /** Platform-scope toggle; only provided by the platform manager. */
  setPlatformEnabled?: (input: { name: string; enabled: boolean }) => void
  install: (name: string) => void
  uninstall: (name: string) => void
  installPending: boolean
  uninstallPending: boolean
  setEnabledPending: boolean
  renderExtra?: (entry: MergedPluginEntry) => ReactNode
  emptyMessage?: string
}) {
  const { tr } = useTr()
  const { selfHosted } = useRuntimePolicy()
  const [expandedDetails, setExpandedDetails] = useState<Set<string>>(() => new Set())

  if (entries.length === 0) {
    if (!framed) {
      return (
        <Typography level="body-sm" textColor="text.tertiary">
          {emptyMessage ?? tr('plugins.empty-section')}
        </Typography>
      )
    }

    return (
      <Card variant="outlined">
        <CardContent>
          <Stack spacing={0.5}>
            <Typography level="title-sm">{title}</Typography>
            <Typography level="body-sm" textColor="text.tertiary">
              {emptyMessage ?? tr('plugins.empty-section')}
            </Typography>
          </Stack>
        </CardContent>
      </Card>
    )
  }

  const isPlatformManager = surface === 'platform'
  const content = (
    <Stack spacing={1.25}>
      {showHeader && (
        <Stack spacing={0.25}>
          <Typography level="title-sm">{title}</Typography>
          <Typography level="body-sm" textColor="text.tertiary">
            {summary}
          </Typography>
        </Stack>
      )}

      <Stack spacing={1.25}>
        {[...entries].sort(comparePluginEntriesByDisplayName).map((entry) => {
          const displayName = getPluginDisplayName(entry.name, entry.api?.source)
          const description = getPluginDescription(entry)
          const installed = isPluginInstalled(entry)
          const enabled = isPluginEnabled(entry)
          const available = isPluginAvailableInCurrentContext(entry)
          // Plan-gated (e.g. a Pro plugin on a Free workspace): visible but not
          // togglable, with the reason stated instead of a dead switch.
          const planBlocked = entry.api?.planBlocked === true
          const workspaceManaged = entry.api?.workspaceAccess === 'controlled'
          const platformCapable = entry.api?.runtimeSurfaces.includes('platform') ?? false
          // In the platform manager the main switch is the plugin's own
          // platform/global enablement: platform-capable plugins toggle their
          // platform scope; workspace-only plugins that are not workspace-managed
          // toggle their global flag. Workspace-managed workspace-only plugins are
          // toggled by each workspace instead.
          const togglable = entry.api != null && installed && (
            isPlatformManager
              ? (platformCapable || !workspaceManaged)
              : available
          )
          const showToggle = togglable
          // Install/uninstall are self-hosted operations; hosted deployments
          // manage plugins purely with the enable toggles.
          const canInstall = isPlatformManager && entry.api != null && selfHosted
          const Panel = entry.web?.settingsPanel
          const showPanel = shouldRenderPluginSettingsPanel(entry, 'manager') && (!isPlatformManager || !workspaceManaged)
          const isNotificationSettingsPlugin = isNotificationPlugin(entry.name)
          const busy = pendingName === entry.name && (installPending || uninstallPending || setEnabledPending)
          const detailKey = `${title}:${entry.name}`
          const detailsExpanded = expandedDetails.has(detailKey)
          const extraDetails = renderExtra?.(entry) ?? null
          const detailsContent = showPanel && Panel ? (
            <Panel />
          ) : !installed ? (
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('plugins.details.install-first')}
            </Typography>
          ) : isPlatformManager && workspaceManaged ? (
            <Typography level="body-sm" textColor="text.tertiary">
              {platformCapable
                ? tr('plugins.details.workspace-managed-platform')
                : tr('plugins.details.workspace-managed')}
            </Typography>
          ) : planBlocked ? (
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('plugins.details.plan-blocked')}
            </Typography>
          ) : !enabled ? (
            <Typography level="body-sm" textColor="text.tertiary">
              {entry.name === 'home-assistant'
                ? tr('plugins.details.enable-home-assistant')
                : tr('plugins.details.enable-first')}
            </Typography>
          ) : isNotificationSettingsPlugin ? (
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('plugins.details.notification-channel')}
            </Typography>
          ) : (
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('plugins.details.no-settings')}
            </Typography>
          )

          return (
            <Card key={`${title}:${entry.name}`} variant="outlined">
              <CardContent>
                <Stack spacing={1.5}>
                  <Stack
                    direction={{ xs: 'column', md: 'row' }}
                    spacing={1.25}
                    justifyContent="space-between"
                    alignItems={{ xs: 'flex-start', md: 'flex-start' }}
                  >
                    <Stack spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
                      <Typography level="title-sm">{displayName}</Typography>
                      {description && (
                        <Typography level="body-sm" textColor="text.tertiary">
                          {description}
                        </Typography>
                      )}
                    </Stack>

                    <Stack spacing={1} alignItems={{ xs: 'stretch', md: 'flex-end' }} sx={{ width: { xs: '100%', md: 'auto' } }}>
                      <Stack direction="row" spacing={1} alignItems="center" useFlexGap sx={{ flexWrap: 'wrap', justifyContent: { xs: 'flex-start', md: 'flex-end' } }}>
                        {entry.version && <Chip size="sm" variant="outlined">v{entry.version}</Chip>}
                        {entry.api && entry.web && <Chip size="sm" variant="soft">{tr('plugins.chip.server-and-app')}</Chip>}
                        {entry.api && !entry.web && <Chip size="sm" variant="soft">{tr('plugins.chip.server')}</Chip>}
                        {!entry.api && entry.web && <Chip size="sm" variant="soft">{tr('plugins.chip.app')}</Chip>}
                        {entry.api && entry.api.source !== 'builtin' && (
                          <Chip size="sm" variant="soft" color="primary">{entry.api.source}</Chip>
                        )}
                        {!installed && <Chip size="sm" variant="soft" color="neutral">{tr('plugins.chip.not-installed')}</Chip>}
                        {!available && !planBlocked && <Chip size="sm" variant="soft" color="warning">{tr('plugins.chip.not-available')}</Chip>}
                        {planBlocked && <Chip size="sm" variant="outlined" color="warning">{tr('settings.license.edition-pro')}</Chip>}
                      </Stack>

                      {showToggle && (
                        <Stack direction="row" spacing={1} alignItems="center" justifyContent={{ xs: 'space-between', md: 'flex-end' }} sx={{ width: { xs: '100%', md: 'auto' } }}>
                          <Typography level="body-sm" textColor="text.tertiary">
                            {isPlatformManager && platformCapable && workspaceManaged
                              ? (entry.api?.platformEnabled ? tr('plugins.state.enabled-platform') : tr('plugins.state.disabled-platform'))
                              : installed && enabled ? tr('plugins.state.enabled') : tr('plugins.state.disabled')}
                          </Typography>
                          <Switch
                            checked={isPlatformManager && platformCapable
                              ? (installed && (entry.api?.platformEnabled ?? false))
                              : installed && enabled}
                            disabled={!togglable || planBlocked || busy}
                            onChange={(event) => {
                              if (!entry.api || !installed) return
                              if (isPlatformManager && platformCapable && setPlatformEnabled) {
                                setPlatformEnabled({ name: entry.name, enabled: event.target.checked })
                              } else {
                                setEnabled({ name: entry.name, enabled: event.target.checked })
                              }
                            }}
                          />
                        </Stack>
                      )}
                    </Stack>
                  </Stack>

                  <Stack spacing={1}>
                    <Button
                      size="sm"
                      variant="plain"
                      color="neutral"
                      aria-expanded={detailsExpanded}
                      aria-label={detailsExpanded ? tr('plugins.details.hide-label', { name: displayName }) : tr('plugins.details.show-label', { name: displayName })}
                      startDecorator={detailsExpanded ? <KeyboardArrowDownRoundedIcon /> : <KeyboardArrowRightRoundedIcon />}
                      onClick={() => setExpandedDetails((current) => toggleExpandedDetails(current, detailKey))}
                      sx={{ alignSelf: 'flex-start', px: 0 }}
                    >
                      {tr('plugins.details.toggle')}
                    </Button>

                    {detailsExpanded && (
                      <Stack spacing={1.25}>
                        {detailsContent}
                        {extraDetails}
                      </Stack>
                    )}
                  </Stack>

                  {canInstall && (
                    <Stack direction="row" spacing={1} justifyContent="flex-end">
                      {installed ? (
                        <Button
                          size="sm"
                          variant="outlined"
                          color="danger"
                          loading={busy && uninstallPending}
                          disabled={busy}
                          startDecorator={<DeleteRoundedIcon />}
                          onClick={() => uninstall(entry.name)}
                        >
                          {tr('plugins.uninstall.action')}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="solid"
                          color="primary"
                          loading={busy && installPending}
                          disabled={busy}
                          onClick={() => install(entry.name)}
                        >
                          {tr('plugins.install')}
                        </Button>
                      )}
                    </Stack>
                  )}
                </Stack>
              </CardContent>
            </Card>
          )
        })}
      </Stack>
    </Stack>
  )

  return content
}

function toggleExpandedDetails(current: Set<string>, key: string): Set<string> {
  const next = new Set(current)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return next
}

function pluginToggleMessage(name: string, enabled: boolean): string {
  return enabled
    ? tr('plugins.toast.enabled', { name: getPluginDisplayName(name) })
    : tr('plugins.toast.disabled', { name: getPluginDisplayName(name) })
}

function WorkspaceAvailabilityEditor({
  plugin,
  busy,
  onChange
}: {
  plugin: PluginManagementEntry
  busy: boolean
  onChange: (next: UpdateWorkspacePluginAvailabilityInput) => void
}) {
  const { tr } = useTr()
  const allowed = plugin.workspaceAvailability?.allowed ?? false
  const enabledByDefault = plugin.workspaceAvailability?.enabledByDefault ?? false

  return (
    <Card variant="soft">
      <CardContent>
        <Stack spacing={1.25}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
            <Box>
              <Typography level="title-sm">{tr('plugins.availability.allow')}</Typography>
              <Typography level="body-xs" textColor="text.tertiary">
                {tr('plugins.availability.allow-help')}
              </Typography>
            </Box>
            <Switch
              checked={allowed}
              disabled={busy}
              onChange={(event) => onChange({
                allowed: event.target.checked,
                enabledByDefault
              })}
            />
          </Stack>

          <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
            <Box>
              <Typography level="title-sm">{tr('plugins.availability.default-on')}</Typography>
              <Typography level="body-xs" textColor="text.tertiary">
                {tr('plugins.availability.default-on-help')}
              </Typography>
            </Box>
            <Switch
              checked={enabledByDefault}
              disabled={busy || !allowed}
              onChange={(event) => onChange({
                allowed,
                enabledByDefault: event.target.checked
              })}
            />
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  )
}

function asManagementPlugin(plugin: ApiPluginInfo | null): PluginManagementEntry | null {
  if (!plugin || !('workspaceAvailability' in plugin)) {
    return null
  }
  return plugin
}

/**
 * Plugin Manager panel for remote imports.
 *
 * Holds the MakerWorld opt-in, plus a note about what is not importable yet.
 *
 * Says nothing about the companion browser helper: it is unadvertised until it is on
 * the Chrome Web Store, so no surface offers a download or install steps (see
 * `browserAssistState.ts`).
 *
 * The opt-in is its own switch rather than something implied by having a Bambu Lab
 * account connected: that account is connected for preset sync, and using the same
 * credential to fetch models is a separate decision, one that also affects other
 * members, since a workspace shares one connection. The copy therefore names the
 * account rather than just saying "connected".
 *
 * Rendered by `PluginManagerSection` through the `settingsPanel` extension point;
 * core knows nothing about this plugin by name.
 */
import Alert from '@mui/joy/Alert'
import Stack from '@mui/joy/Stack'
import Switch from '@mui/joy/Switch'
import Typography from '@mui/joy/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { RemoteImportCapabilitiesResponse, RemoteImportMakerWorldCapability } from '@printstream/shared'
import { HelperText } from '../../components/HelperText'
import { apiFetch } from '../../lib/apiClient'
import { extractErrorMessage } from '@printstream/shared'
import { toast } from '../../lib/toast'
import { useTr } from '../../localization/i18n'

export function RemoteImportsSettingsPanel() {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const capabilitiesQuery = useQuery({
    queryKey: ['remote-import-capabilities'],
    queryFn: ({ signal }) => apiFetch<RemoteImportCapabilitiesResponse>('/api/plugins/remote-imports/capabilities', { signal })
  })
  const makerWorld = capabilitiesQuery.data?.makerWorld

  const setEnabled = useMutation({
    mutationFn: async (enabled: boolean) => await apiFetch<RemoteImportMakerWorldCapability>(
      '/api/plugins/remote-imports/makerworld-settings',
      { method: 'PUT', body: { enabled } }
    ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['remote-import-capabilities'] })
    },
    onError: (error: unknown) => {
      toast.error(extractErrorMessage(error, tr('remote-imports.settings.update-failed')))
    }
  })

  return (
    <Stack spacing={1.5}>
      <Stack spacing={1}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <Stack spacing={0.25} sx={{ minWidth: 0 }}>
            <Typography level="title-sm">{tr('remote-imports.settings.makerworld-title')}</Typography>
            <Typography level="body-sm">
              {tr('remote-imports.settings.makerworld-description')}
            </Typography>
          </Stack>
          <Switch
            // Default ON (absent means enabled), so an unloaded state must not paint an
            // unchecked switch, that reads as "someone turned this off".
            checked={makerWorld?.enabled ?? true}
            disabled={capabilitiesQuery.isPending || setEnabled.isPending}
            onChange={(event) => setEnabled.mutate(event.target.checked)}
          />
        </Stack>

        {makerWorld?.enabled && !makerWorld.accountConnected && (
          <Alert size="sm" variant="soft" color="warning">
            <Typography level="body-sm">
              {tr('remote-imports.settings.no-account')}
            </Typography>
          </Alert>
        )}

        {makerWorld?.enabled && makerWorld.accountConnected && (
          <Alert size="sm" variant="soft" color="neutral">
            <Typography level="body-sm">
              {makerWorld.accountLabel
                ? tr('remote-imports.settings.downloads-run-as', { account: makerWorld.accountLabel })
                : tr('remote-imports.settings.downloads-run-as-connected')}
            </Typography>
          </Alert>
        )}
      </Stack>

      <HelperText>
        {tr('remote-imports.settings.printables-note')}
      </HelperText>
    </Stack>
  )
}

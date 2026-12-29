/**
 * Email notifications opt-in panel. Each member toggles whether they receive
 * print notification emails for the current workspace (delivered to their
 * account address). When no email transport is configured the toggle is disabled
 * with a hint (self-hosted operators configure SMTP first).
 */
import { Alert, FormControl, FormLabel, Stack, Switch, } from '@mui/joy'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FieldHelperText } from '../../components/HelperText'
import { apiFetch } from '../../lib/apiClient'
import { useAuthBootstrapQuery } from '../../lib/authQuery'
import { extractErrorMessage } from '@printstream/shared'
import { useTr } from '../../localization/i18n'

interface EmailNotificationsStatus {
  emailConfigured: boolean
  subscribed: boolean
}

const QUERY_KEY = ['plugin-settings', 'notifications-email']

export function EmailNotificationsPanel() {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  // The panel renders on both surfaces; the platform workspace (no workspace
  // context) opts into platform events rather than a workspace's print events.
  const isPlatformScope = useAuthBootstrapQuery().data?.workspace == null
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => apiFetch<EmailNotificationsStatus>('/api/plugins/notifications-email')
  })

  const toggle = useMutation({
    mutationFn: (subscribe: boolean) => apiFetch<{ subscribed: boolean }>('/api/plugins/notifications-email/subscription', {
      method: subscribe ? 'POST' : 'DELETE'
    }),
    onSuccess: (data) => {
      queryClient.setQueryData<EmailNotificationsStatus>(QUERY_KEY, (current) =>
        current ? { ...current, subscribed: data.subscribed } : current)
    }
  })

  const emailConfigured = Boolean(query.data?.emailConfigured)
  const subscribed = Boolean(query.data?.subscribed)
  const error = toggle.error ? extractErrorMessage(toggle.error) : null

  return (
    <Stack spacing={1.25}>
      {!emailConfigured && (
        <Alert color="warning" variant="soft" startDecorator={<InfoOutlinedIcon />}>
          {tr('notifications.email.not-configured')}
        </Alert>
      )}

      {error && (
        <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>{error}</Alert>
      )}

      <FormControl orientation="horizontal" sx={{ justifyContent: 'space-between', gap: 2, alignItems: 'center' }}>
        <Stack spacing={0.25} sx={{ minWidth: 0 }}>
          <FormLabel sx={{ m: 0 }}>{isPlatformScope ? tr('notifications.email.toggle-platform') : tr('notifications.email.toggle-workspace')}</FormLabel>
          <FieldHelperText>
            {isPlatformScope
              ? tr('notifications.email.toggle-platform-description')
              : tr('notifications.email.toggle-workspace-description')}
          </FieldHelperText>
        </Stack>
        <Switch
          checked={subscribed}
          disabled={!emailConfigured || query.isLoading || toggle.isPending}
          onChange={(event) => toggle.mutate(event.target.checked)}
        />
      </FormControl>
    </Stack>
  )
}

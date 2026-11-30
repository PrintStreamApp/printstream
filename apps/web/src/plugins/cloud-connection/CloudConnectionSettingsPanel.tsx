/** Privacy and entitlement status for the self-hosted cloud connection. */
import { Alert, Stack, Typography } from '@mui/joy'
import { useQuery } from '@tanstack/react-query'
import type { LocalizedText } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { trTextOr, useTr } from '../../localization/i18n'

interface CloudConnectionStatus {
  eligible: boolean
  reason: string | null
  /** The reason as catalog text; absent from older servers. */
  reasonText?: LocalizedText | null
  suggestionsEligible: boolean
}

export function CloudConnectionSettingsPanel() {
  const { tr } = useTr()
  const query = useQuery({
    queryKey: ['plugin-settings', 'cloud-connection'],
    queryFn: ({ signal }) => apiFetch<CloudConnectionStatus>('/api/plugins/cloud-connection/status', { signal })
  })

  return (
    <Stack spacing={1.25}>
      <Typography level="body-sm" textColor="text.tertiary">
        {tr('cloud-connection.privacy')}
      </Typography>
      {query.data && (
        <Stack spacing={1}>
          <Alert color={query.data.eligible ? 'success' : 'warning'} variant="soft">
            {query.data.eligible ? tr('cloud-connection.support-available') : trTextOr(query.data.reasonText, query.data.reason)}
          </Alert>
          <Alert color={query.data.suggestionsEligible ? 'success' : 'warning'} variant="soft">
            {query.data.suggestionsEligible
              ? tr('cloud-connection.suggestions-available')
              : tr('cloud-connection.suggestions-unavailable')}
          </Alert>
        </Stack>
      )}
    </Stack>
  )
}

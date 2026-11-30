import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { Alert, Card, CardContent, Chip, Stack, Typography } from '@mui/joy'
import { getPluginDisplayName } from '../lib/pluginSettings'
import { useNotificationChannelEntries } from '../hooks/useNotificationChannelEntries'
import { useTr } from '../localization/i18n'

export function NotificationChannelsPanel({
  description
}: {
  /** Section intro copy; the default describes the workspace print channels. */
  description?: string
} = {}) {
  const { tr } = useTr()
  const { pluginCatalogQuery, channels } = useNotificationChannelEntries()

  return (
    <Stack spacing={1.5}>
      <Typography level="body-sm" textColor="text.tertiary">
        {description ?? tr('notifications.channels.description')}
      </Typography>
      <Alert color="primary" variant="soft" startDecorator={<InfoOutlinedIcon />}>
        {tr('notifications.channels.availability')}
      </Alert>
      {pluginCatalogQuery.isLoading && <Typography level="body-sm">{tr('notifications.channels.loading')}</Typography>}
      {pluginCatalogQuery.error && (
        <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
          {(pluginCatalogQuery.error as Error).message}
        </Alert>
      )}
      {!pluginCatalogQuery.isLoading && !pluginCatalogQuery.error && channels.length === 0 && (
        <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
          {tr('notifications.channels.none')}
        </Alert>
      )}
      {channels.map((entry) => {
        const Panel = entry.web?.settingsPanel
        return (
          <Card key={entry.name} variant="outlined">
            <CardContent>
              <Stack spacing={1.25}>
                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                  <Typography level="title-sm">{getPluginDisplayName(entry.name)}</Typography>
                  {entry.api && entry.web && <Chip size="sm" variant="soft">{tr('plugins.chip.server-and-app')}</Chip>}
                </Stack>
                {entry.description ? (
                  <Typography level="body-xs" textColor="text.tertiary">
                    {entry.description}
                  </Typography>
                ) : null}
                {Panel ? (
                  <Panel />
                ) : (
                  <Typography level="body-sm" textColor="text.tertiary">
                    {tr('notifications.channels.no-settings')}
                  </Typography>
                )}
              </Stack>
            </CardContent>
          </Card>
        )
      })}
    </Stack>
  )
}
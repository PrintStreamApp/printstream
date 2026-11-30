/** Account shortcut to device-local desktop notification preferences. */
import { useState } from 'react'
import { Alert, Button, Stack, Typography } from '@mui/joy'
import NotificationsActiveRoundedIcon from '@mui/icons-material/NotificationsActiveRounded'
import { AccountNotificationChannelCard } from '../../components/AccountNotificationChannelCard'
import { desktopRequest, supportsDesktopNotifications } from '../../native/desktopBridge'
import { useTr } from '../../localization/i18n'

/** Browser and Android clients contribute no Windows-only account controls. */
export function DesktopNotificationAccountSection() {
  const { tr } = useTr()
  const [error, setError] = useState(false)
  if (!supportsDesktopNotifications()) return null
  return <AccountNotificationChannelCard icon={<NotificationsActiveRoundedIcon />} title={tr('notifications.desktop.account-title')}>
    <Stack spacing={1}>
      <Typography level="body-sm">{tr('notifications.desktop.account-description')}</Typography>
      {error && <Alert color="danger">{tr('notifications.desktop.open-settings-failed')}</Alert>}
      <Button size="sm" onClick={() => {
        void desktopRequest('menu', { view: 'settings' }).catch(() => setError(true))
      }}>{tr('native.app-settings.title')}</Button>
    </Stack>
  </AccountNotificationChannelCard>
}

/**
 * Settings panel for browser push notifications.
 *
 * The enable/disable state it shows is PER WORKSPACE (resolved server-side
 * via the scope lookup), while permission and the underlying push
 * subscription are per device: the panel surfaces both so "enabled in
 * another workspace but not here" reads as exactly that instead of a
 * mystery toggle.
 */
import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Stack, Typography } from '@mui/joy'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import NotificationsActiveRoundedIcon from '@mui/icons-material/NotificationsActiveRounded'
import NotificationsOffRoundedIcon from '@mui/icons-material/NotificationsOffRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { HelperText } from '../../components/HelperText'
import { useAuthBootstrapQuery } from '../../lib/authQuery'
import { useTr } from '../../localization/i18n'
import {
  detectBrowserNotificationsSupport,
  disableBrowserNotificationsInCurrentWorkspace,
  enableBrowserNotificationsInCurrentWorkspace,
  getBrowserNotificationsScopeState,
  type BrowserNotificationsScopeState
} from './subscription'

export function BrowserNotificationsPanel() {
  const { tr } = useTr()
  // The panel renders on both surfaces. At the platform workspace there is no
  // workspace to name, so the copy and the button say what is actually being
  // enabled, matching how `EmailNotificationsPanel` handles the same split.
  const isPlatformScope = useAuthBootstrapQuery().data?.workspace == null
  const support = detectBrowserNotificationsSupport()
  const fullySupported = support.notification && support.serviceWorker && support.pushManager
  const [permission, setPermission] = useState<NotificationPermission>(
    support.notification ? Notification.permission : 'denied'
  )
  const [scopeState, setScopeState] = useState<BrowserNotificationsScopeState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!fullySupported) return
    try {
      setScopeState(await getBrowserNotificationsScopeState())
    } catch {
      // Leave the state unknown; the enable action still works and refreshes.
      setScopeState(null)
    }
  }, [fullySupported])

  useEffect(() => { void refresh() }, [refresh])

  const enable = async () => {
    setError(null)
    setBusy(true)
    try {
      await enableBrowserNotificationsInCurrentWorkspace()
      setPermission(Notification.permission)
      setScopeState({ deviceSubscribed: true, registeredInWorkspace: true })
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const disable = async () => {
    setError(null)
    setBusy(true)
    try {
      await disableBrowserNotificationsInCurrentWorkspace()
      setScopeState({ deviceSubscribed: true, registeredInWorkspace: false })
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!support.secureContext) {
    return (
      <Alert color="warning" variant="soft" size="sm" startDecorator={<WarningAmberRoundedIcon />}>
        {tr('notifications.browser.insecure-context')}
      </Alert>
    )
  }

  if (!fullySupported) {
    return (
      <Alert color="warning" variant="soft" size="sm" startDecorator={<WarningAmberRoundedIcon />}>
        {tr('notifications.browser.unsupported')}
      </Alert>
    )
  }

  const enabledHere = scopeState?.registeredInWorkspace === true
  const enabledElsewhereOnly = scopeState?.deviceSubscribed === true && !enabledHere

  return (
    <Stack spacing={1}>
      <Typography level="body-sm" textColor="text.tertiary">
        {isPlatformScope
          ? tr('notifications.browser.description-platform')
          : tr('notifications.browser.description-workspace')}
      </Typography>
      {permission === 'denied' && (
        <Alert color="danger" variant="soft" size="sm" startDecorator={<ErrorOutlineRoundedIcon />}>
          {tr('notifications.browser.blocked')}
        </Alert>
      )}
      {enabledElsewhereOnly && (
        <HelperText>
          {isPlatformScope ? tr('notifications.browser.elsewhere-platform') : tr('notifications.browser.elsewhere-workspace')}
        </HelperText>
      )}
      {error && <Alert color="danger" variant="soft" size="sm" startDecorator={<ErrorOutlineRoundedIcon />}>{error}</Alert>}
      <Stack direction="row" spacing={1}>
        {enabledHere ? (
          <Button size="sm" color="neutral" variant="outlined" startDecorator={<NotificationsOffRoundedIcon />} loading={busy} onClick={disable}>
            {isPlatformScope ? tr('notifications.browser.disable-platform') : tr('notifications.browser.disable-workspace')}
          </Button>
        ) : (
          <Button size="sm" loading={busy} startDecorator={<NotificationsActiveRoundedIcon />} onClick={enable} disabled={permission === 'denied'}>
            {isPlatformScope ? tr('notifications.browser.enable-platform') : tr('notifications.browser.enable-workspace')}
          </Button>
        )}
      </Stack>
    </Stack>
  )
}

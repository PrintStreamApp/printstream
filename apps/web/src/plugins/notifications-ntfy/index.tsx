/**
 * ntfy notifications plugin (web side).
 *
 * Pairs with the API plugin `notifications-ntfy`. Contributes a settings
 * panel managing the workspace's ntfy destinations: shared topics that
 * receive the workspace's notifications, and personal topics that receive
 * only the current user's targeted messages.
 */
/* eslint-disable react-refresh/only-export-components -- plugin entry exports a component intentionally */
import type { WebPlugin } from '../../plugin/types'
import { WebhookRecipientsPanel } from '../../plugin/WebhookRecipientsPanel'
import { useTr } from '../../localization/i18n'

function NtfyPanel() {
  const { tr } = useTr()
  return (
    <WebhookRecipientsPanel
      pluginName="notifications-ntfy"
      urlLabel={tr('notifications.ntfy.url-label')}
      placeholder="https://ntfy.sh/your-topic"
      description={tr('notifications.ntfy.description')}
    />
  )
}

export const notificationsNtfyPlugin: WebPlugin = {
  name: 'notifications-ntfy',
  version: '0.3.0',
  description: 'Forward printer notifications to ntfy topics (shared and personal).',
  settingsPanel: NtfyPanel
}

/**
 * Discord notifications plugin (web side).
 *
 * Pairs with the API plugin `notifications-discord`. Contributes a settings
 * panel managing the workspace's Discord destinations: shared webhooks that
 * receive the workspace's notifications, and personal webhooks that receive
 * only the current user's targeted messages.
 */
/* eslint-disable react-refresh/only-export-components -- plugin entry exports a component intentionally */
import type { WebPlugin } from '../../plugin/types'
import { WebhookRecipientsPanel } from '../../plugin/WebhookRecipientsPanel'
import { useTr } from '../../localization/i18n'

function DiscordPanel() {
  const { tr } = useTr()
  return (
    <WebhookRecipientsPanel
      pluginName="notifications-discord"
      urlLabel={tr('notifications.discord.url-label')}
      placeholder="https://discord.com/api/webhooks/…"
      description={tr('notifications.discord.description')}
    />
  )
}

export const notificationsDiscordPlugin: WebPlugin = {
  name: 'notifications-discord',
  version: '0.2.0',
  description: 'Forward printer notifications to Discord webhooks (shared channels and personal ones).',
  settingsPanel: DiscordPanel
}

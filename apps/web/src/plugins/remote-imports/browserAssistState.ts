/**
 * What to say about the in-tab probe for the companion browser helper.
 *
 * The helper is deliberately UNADVERTISED: it is being published to the Chrome Web
 * Store rather than handed out as an unpacked GitHub build, so nothing here offers a
 * download, install steps, or a link. The endpoints it uses still work, so anyone
 * already running it keeps their handoff, this only governs what we say.
 *
 * The rule: mention the helper ONLY to someone who already has it. A user without it
 * gets an honest statement of what this browser cannot do, never a pitch for
 * something they have no way to obtain. `null` while the probe is still out, so a
 * flash of the wrong answer never appears.
 */
import { tr } from '../../localization/i18n'

export function getBrowserAssistStatusCopy(extensionDetected: boolean | null) {
  if (extensionDetected == null) {
    return null
  }

  return extensionDetected
    ? {
        color: 'success' as const,
        title: tr('remote-imports.assist.helper-connected-title'),
        message: tr('remote-imports.assist.helper-connected-message')
      }
    : {
        color: 'neutral' as const,
        title: tr('remote-imports.assist.no-helper-title'),
        message: tr('remote-imports.assist.no-helper-message')
      }
}

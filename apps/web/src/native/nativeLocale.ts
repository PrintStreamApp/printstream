/**
 * Keeps an installed host's own text (tray and app menus, native dialogs, notification channels,
 * the local shell's pages) in the language the web shows. The host stores what it is told and uses
 * it offline and after a restart; until it has been told, it follows the device's language.
 */
import type { Locale, NativeLocale } from '@printstream/shared'
import { isNativeApp, PrintStreamInstance } from './bridge'

/** The payload a host receives (`nativeLocaleSchema` in @printstream/shared). */
export function nativeLocalePayload(resolvedLocale: Locale, workspaceLanguage: Locale | null): NativeLocale {
  return { version: 1, resolvedLocale, workspaceLanguage }
}

let lastSent: string | null = null

/**
 * Sends the shown language to the host when it changed since the last send. An older host without
 * the call refuses it; that is ignored, and the host keeps following the device.
 *
 * @param send The host call; replaced in tests.
 */
export async function syncNativeLocale(
  resolvedLocale: Locale,
  workspaceLanguage: Locale | null,
  send: (payload: NativeLocale) => Promise<void> = (payload) => PrintStreamInstance.setNativeLocale(payload),
  enabled: boolean = isNativeApp()
): Promise<void> {
  if (!enabled) return
  const payload = nativeLocalePayload(resolvedLocale, workspaceLanguage)
  const fingerprint = JSON.stringify(payload)
  if (fingerprint === lastSent) return
  try {
    await send(payload)
    lastSent = fingerprint
  } catch {
    // An older host; it keeps its device language.
  }
}

/** Forgets what was sent, so tests start clean. */
export function resetNativeLocaleSyncForTests(): void {
  lastSent = null
}

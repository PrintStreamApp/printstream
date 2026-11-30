/**
 * The catalog name and description of each built-in plugin, keyed by plugin id.
 *
 * A plugin's id (`filament-manager`, `notifications-ntfy`) is a persisted identifier, not wording,
 * so the plugin manager, toasts and API errors show the catalog name instead. Both sides read this
 * one table: the API passes the name as a nested message in errors such as "The {{name}} plugin is
 * not available in this workspace." (`apps/api/src/plugin/registry.ts`), and the web renders it on
 * the plugin cards and in toasts (`getPluginDisplayName` in `apps/web/src/lib/pluginSettings.ts`).
 *
 * Plugins a self-hosted server installs from an upload have no entry: they keep the description
 * their own manifest ships and are titled from their id (`fallbackPluginTitle`, "my-printer-tool"
 * reads "My Printer Tool"). Callers that know a plugin's source pass it,
 * so an uploaded plugin is never shown under a built-in's name (see {@link isBuiltInPluginSource}).
 *
 * Every key is written out literally so `check:l10n` sees it; never build one from the id.
 */
import { text, type LocalizedText } from './messages/localized-text.js'
import type { PluginSource } from './plugins.js'

interface BuiltInPluginText {
  readonly name: LocalizedText
  readonly description: LocalizedText
}

const BUILT_IN_PLUGIN_TEXT: Readonly<Record<string, BuiltInPluginText>> = {
  'auth-local': {
    name: text('plugins.display-name.auth-local'),
    description: text('plugins.description.auth-local')
  },
  'auth-oauth': {
    name: text('plugins.display-name.auth-oauth'),
    description: text('plugins.description.auth-oauth')
  },
  'auth-password': {
    name: text('plugins.display-name.auth-password'),
    description: text('plugins.description.auth-password')
  },
  'bambu-cloud-sync': {
    name: text('plugins.display-name.bambu-cloud-sync'),
    description: text('plugins.description.bambu-cloud-sync')
  },
  calibration: {
    name: text('plugins.display-name.calibration'),
    description: text('plugins.description.calibration')
  },
  'cloud-connection': {
    name: text('plugins.display-name.cloud-connection'),
    description: text('plugins.description.cloud-connection')
  },
  'email-smtp': {
    name: text('plugins.display-name.email-smtp'),
    description: text('plugins.description.email-smtp')
  },
  'filament-manager': {
    name: text('plugins.display-name.filament-manager'),
    description: text('plugins.description.filament-manager')
  },
  'firmware-updates': {
    name: text('plugins.display-name.firmware-updates'),
    description: text('plugins.description.firmware-updates')
  },
  'home-assistant': {
    name: text('plugins.display-name.home-assistant'),
    description: text('plugins.description.home-assistant')
  },
  maintenance: {
    name: text('plugins.display-name.maintenance'),
    description: text('plugins.description.maintenance')
  },
  'model-studio': {
    name: text('plugins.display-name.model-studio'),
    description: text('plugins.description.model-studio')
  },
  'notifications-browser': {
    name: text('plugins.display-name.notifications-browser'),
    description: text('plugins.description.notifications-browser')
  },
  'notifications-desktop': {
    name: text('plugins.display-name.notifications-desktop'),
    description: text('plugins.description.notifications-desktop')
  },
  'notifications-discord': {
    name: text('plugins.display-name.notifications-discord'),
    description: text('plugins.description.notifications-discord')
  },
  'notifications-email': {
    name: text('plugins.display-name.notifications-email'),
    description: text('plugins.description.notifications-email')
  },
  'notifications-mobile': {
    name: text('plugins.display-name.notifications-mobile'),
    description: text('plugins.description.notifications-mobile')
  },
  'notifications-ntfy': {
    name: text('plugins.display-name.notifications-ntfy'),
    description: text('plugins.description.notifications-ntfy')
  },
  orders: {
    name: text('plugins.display-name.orders'),
    description: text('plugins.description.orders')
  },
  'plate-clearing': {
    name: text('plugins.display-name.plate-clearing'),
    description: text('plugins.description.plate-clearing')
  },
  'print-queue': {
    name: text('plugins.display-name.print-queue'),
    description: text('plugins.description.print-queue')
  },
  'remote-imports': {
    name: text('plugins.display-name.remote-imports'),
    description: text('plugins.description.remote-imports')
  }
}

/**
 * Whether a plugin of this source may use the built-in table. An absent source (a web-only entry,
 * or a caller that only has the id from an error message) counts as built-in, because an upload
 * cannot take the id of a plugin the server already registered.
 */
export function isBuiltInPluginSource(source: PluginSource | null | undefined): boolean {
  return source == null || source === 'builtin'
}

/** The catalog text for a built-in plugin, or null for an id this table does not know. */
function builtInPluginText(pluginId: string, source?: PluginSource | null): BuiltInPluginText | null {
  if (!isBuiltInPluginSource(source)) return null
  return Object.hasOwn(BUILT_IN_PLUGIN_TEXT, pluginId) ? BUILT_IN_PLUGIN_TEXT[pluginId]! : null
}

/**
 * The title of a plugin with no catalog name: its kebab-case id in title case ("my-printer-tool"
 * reads "My Printer Tool"). An uploaded plugin's manifest has no display name, and its id is its
 * own wording, so this is not translated.
 */
export function fallbackPluginTitle(pluginId: string): string {
  return pluginId
    .split('-')
    .filter(Boolean)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(' ')
}

/** A built-in plugin's catalog name, or null for any other plugin (see {@link fallbackPluginTitle}). */
export function builtInPluginNameText(pluginId: string, source?: PluginSource | null): LocalizedText | null {
  return builtInPluginText(pluginId, source)?.name ?? null
}

/** A built-in plugin's catalog description, or null for any other plugin (which keeps its manifest's). */
export function builtInPluginDescriptionText(pluginId: string, source?: PluginSource | null): LocalizedText | null {
  return builtInPluginText(pluginId, source)?.description ?? null
}

/**
 * A plugin's name as a message value: the catalog name for a built-in, else its title-cased id. For a
 * sentence that names a plugin, such as an API error, so each reader sees the name in their language.
 */
export function pluginNameParam(pluginId: string, source?: PluginSource | null): LocalizedText | string {
  return builtInPluginNameText(pluginId, source) ?? fallbackPluginTitle(pluginId)
}

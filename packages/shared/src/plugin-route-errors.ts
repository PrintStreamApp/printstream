/**
 * The two refusals the API's plugin route guard sends for a plugin that cannot serve a request, and
 * how a client recognizes them.
 *
 * - Disabled (503): installed but switched off here. The body's `code` is `error.plugins.plugin-disabled`.
 * - Not installed (404): `error.plugins.plugin-not-installed`.
 *
 * Both carry the plugin's id as the `plugin` param, so a client identifies the plugin from that
 * field rather than from the sentence, which the web shows in its user's language. The English
 * `error` keeps the older "Plugin disabled: <id>" and "Plugin not installed: <id>" text, because
 * released web and companion builds find the plugin by matching it (see `apps/api/src/plugin/registry.ts`).
 */
import type { ApiErrorBody } from './errors.js'
import { text, type LocalizedText } from './messages/localized-text.js'
import { pluginNameParam } from './plugin-text.js'
import type { PluginSource } from './plugins.js'

/** Why the plugin route guard refused a request. */
export type PluginRouteRefusalReason = 'disabled' | 'not-installed'

/** A plugin route refusal: which plugin, and why. */
export interface PluginRouteRefusal {
  readonly plugin: string
  readonly reason: PluginRouteRefusalReason
}

const PLUGIN_DISABLED_CODE = 'error.plugins.plugin-disabled'
const PLUGIN_NOT_INSTALLED_CODE = 'error.plugins.plugin-not-installed'

const LEGACY_DISABLED_PREFIX = 'Plugin disabled:'
const LEGACY_NOT_INSTALLED_PREFIX = 'Plugin not installed:'

/**
 * "The {{name}} plugin is disabled. Enable it in Settings, then try again.", naming a built-in by its
 * catalog name and an uploaded plugin by its title-cased id, with the id itself as `plugin`.
 */
export function pluginDisabledText(pluginId: string, source?: PluginSource | null): LocalizedText {
  return text('error.plugins.plugin-disabled', { name: pluginNameParam(pluginId, source), plugin: pluginId })
}

/** "Plugin is not installed.", with the plugin's id as `plugin`. */
export function pluginNotInstalledText(pluginId: string): LocalizedText {
  return text('error.plugins.plugin-not-installed', { plugin: pluginId })
}

/** The English `error` a released client matches for a disabled plugin: "Plugin disabled: <id>". */
export function legacyPluginDisabledEnglish(pluginId: string): string {
  return `${LEGACY_DISABLED_PREFIX} ${pluginId}`
}

/** The English `error` a released client matches for a plugin that is not installed. */
export function legacyPluginNotInstalledEnglish(pluginId: string): string {
  return `${LEGACY_NOT_INSTALLED_PREFIX} ${pluginId}`
}

/**
 * The plugin route refusal an error stands for, or null for any other error.
 *
 * @param value An API error body, an error carrying one as `payload` (the web's `ApiError`), or a
 *   plain error or message. A body with a `code` is recognized by that code and its `plugin` param
 *   only. A body without one (a server older than these codes), or a plain error, is recognized by
 *   the older English text instead.
 */
export function pluginRouteRefusal(value: unknown): PluginRouteRefusal | null {
  const body = errorBodyOf(value)
  if (body && body.code !== undefined) return refusalFromCode(body)

  const english = body ? body.error : englishOf(value)
  return typeof english === 'string' ? refusalFromLegacyEnglish(english) : null
}

/** The API error body in `value`, when it is one or carries one as `payload`. */
function errorBodyOf(value: unknown): ApiErrorBody | null {
  if (!value || typeof value !== 'object') return null
  if ('payload' in value) {
    const payload = (value as { payload?: unknown }).payload
    return payload && typeof payload === 'object' ? (payload as ApiErrorBody) : null
  }
  if (value instanceof Error) return null
  return value as ApiErrorBody
}

/** The message of a plain error or string, for the legacy English match. */
function englishOf(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.message
  return null
}

const REASON_BY_CODE: Readonly<Record<string, PluginRouteRefusalReason>> = {
  [PLUGIN_DISABLED_CODE]: 'disabled',
  [PLUGIN_NOT_INSTALLED_CODE]: 'not-installed'
}

/** A coded body's refusal: the code names the reason and the `plugin` param the plugin. */
function refusalFromCode(body: ApiErrorBody): PluginRouteRefusal | null {
  if (typeof body.code !== 'string' || !Object.hasOwn(REASON_BY_CODE, body.code)) return null
  const reason = REASON_BY_CODE[body.code]!

  const params = body.params && typeof body.params === 'object' ? (body.params as Record<string, unknown>) : null
  const plugin = params?.plugin
  // "Plugin is not installed." is also the admin route's refusal, which names no plugin.
  return typeof plugin === 'string' && plugin.length > 0 ? { plugin, reason } : null
}

/** A refusal from a server too old to send codes, read from its "Plugin disabled: <id>" English. */
function refusalFromLegacyEnglish(message: string): PluginRouteRefusal | null {
  const trimmed = message.trim()
  const disabled = legacyPluginId(trimmed, LEGACY_DISABLED_PREFIX)
  if (disabled) return { plugin: disabled, reason: 'disabled' }
  const notInstalled = legacyPluginId(trimmed, LEGACY_NOT_INSTALLED_PREFIX)
  return notInstalled ? { plugin: notInstalled, reason: 'not-installed' } : null
}

function legacyPluginId(message: string, prefix: string): string | null {
  if (!message.startsWith(prefix)) return null
  const id = message.slice(prefix.length).trim()
  return id.length > 0 ? id : null
}

/**
 * Plugin presentation helpers for the settings/manager surfaces: merges the API
 * plugin catalog with web-registered plugins by name, derives install/enable/
 * availability state, classifies plugins (notification vs auth) and orders them,
 * resolves display names and the platform/workspace surfaces a plugin supports, and
 * parses disabled/not-installed plugin names out of API error messages.
 */
import type { AuthActorSummary, PluginCatalogEntry, PluginManagementEntry, PluginSurface } from '@printstream/shared'
import type { WebPlugin, WebPluginSlot } from '../plugin/types'
import type { RegisteredWebPluginSlot } from '../plugin/registry'
import { tr } from '../localization/i18n'

export type ApiPluginInfo = PluginCatalogEntry | PluginManagementEntry

export interface MergedPluginEntry {
  name: string
  version?: string
  description?: string
  api: ApiPluginInfo | null
  web: WebPlugin | null
}

export type PluginSettingsSurface = 'notifications' | 'manager'

export interface PluginStateSnapshot {
  scopeKey: string
  plugins: ReadonlyArray<ApiPluginInfo>
}

export function isNotificationPlugin(name: string): boolean {
  return name.startsWith('notifications-')
}

export function isAuthPlugin(name: string): boolean {
  return name.startsWith('auth-')
}

export function mergePlugins(api: ApiPluginInfo[], web: WebPlugin[]): MergedPluginEntry[] {
  const byName = new Map<string, MergedPluginEntry>()
  for (const plugin of api) {
    byName.set(plugin.name, {
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      api: plugin,
      web: null
    })
  }
  for (const plugin of web) {
    const existing = byName.get(plugin.name)
    if (existing) {
      existing.web = plugin
      existing.version ??= plugin.version
      existing.description ??= plugin.description
    } else {
      byName.set(plugin.name, {
        name: plugin.name,
        version: plugin.version,
        description: plugin.description,
        api: null,
        web: plugin
      })
    }
  }
  return Array.from(byName.values()).sort((left, right) => left.name.localeCompare(right.name))
}

export function isPluginInstalled(entry: MergedPluginEntry): boolean {
  return entry.api ? entry.api.installed : true
}

export function isPluginEnabled(entry: MergedPluginEntry): boolean {
  return entry.api ? entry.api.enabled : true
}

export function isPluginAvailableInCurrentContext(entry: MergedPluginEntry): boolean {
  return entry.api ? entry.api.availableInCurrentContext : true
}

export function isPluginActiveByName(
  pluginName: string,
  apiPluginsByName: ReadonlyMap<string, ApiPluginInfo>,
  hasPluginState: boolean
): boolean {
  if (!hasPluginState) return false
  const plugin = apiPluginsByName.get(pluginName)
  return plugin ? plugin.availableInCurrentContext && plugin.installed && plugin.enabled : true
}

/** Whether the current actor satisfies a slot's person-identity requirement. */
export function pluginSlotSupportsActor(
  slot: Pick<WebPluginSlot, 'requiresAuthenticatedUser'>,
  actorType: AuthActorSummary['type'] | undefined
): boolean {
  return !slot.requiresAuthenticatedUser || actorType === 'user'
}

/** Whether a web contribution belongs in the current deployment mode. */
export function pluginSupportsDeployment(
  plugin: Pick<WebPlugin, 'selfHostedOnly' | 'cloudOnly'>,
  selfHosted: boolean
): boolean {
  if (plugin.selfHostedOnly && !selfHosted) return false
  if (plugin.cloudOnly && selfHosted) return false
  return true
}

/**
 * Apply the deployment, actor, surface, and persisted-state gates shared by
 * `<PluginSlot />` and shell decisions that need to know whether a slot exists.
 */
export function activePluginSlots(
  slots: readonly RegisteredWebPluginSlot[],
  options: {
    selfHosted: boolean
    actorType: AuthActorSummary['type'] | undefined
    currentSurface: PluginSurface
    apiPluginsByName: ReadonlyMap<string, ApiPluginInfo>
    hasPluginState: boolean
  }
): RegisteredWebPluginSlot[] {
  return slots
    .filter((slot) => pluginSupportsDeployment(slot, options.selfHosted))
    .filter((slot) => pluginSlotSupportsActor(slot, options.actorType))
    .filter((slot) => pluginSupportsRuntimeSurface(slot, options.currentSurface))
    .filter((slot) => isPluginActiveByName(slot.pluginName, options.apiPluginsByName, options.hasPluginState))
}

/**
 * Whether a plugin's ROUTE should stay mounted, as opposed to whether its nav tab
 * should show ({@link isPluginActiveByName}).
 *
 * The two differ only before plugin state has loaded: a tab must not appear until
 * we know the plugin is active, but a route must: unmounting it during that
 * window 404s a deep link that was perfectly valid, which is how an external
 * hand-off (the remote-import Chrome helper posting to `/library/import`) loses
 * its payload on a cold load.
 */
export function shouldMountPluginRouteByName(
  pluginName: string,
  apiPluginsByName: ReadonlyMap<string, ApiPluginInfo>,
  hasPluginState: boolean
): boolean {
  if (!hasPluginState) return true
  return isPluginActiveByName(pluginName, apiPluginsByName, hasPluginState)
}

export function getNewlyDisabledPluginNames(
  previous: ReadonlyArray<ApiPluginInfo>,
  next: ReadonlyArray<ApiPluginInfo>
): string[] {
  const previousByName = new Map(previous.map((plugin) => [plugin.name, plugin] as const))
  return next.flatMap((plugin) => {
    const prior = previousByName.get(plugin.name)
    if (!prior?.availableInCurrentContext || !prior.installed || !prior.enabled) return []
    if (!plugin.availableInCurrentContext || !plugin.installed || plugin.enabled) return []
    return [plugin.name]
  })
}

export function getNewlyDisabledPluginNamesForSnapshot(
  previous: PluginStateSnapshot | null,
  next: PluginStateSnapshot
): string[] {
  if (!previous || previous.scopeKey !== next.scopeKey) return []
  return getNewlyDisabledPluginNames(previous.plugins, next.plugins)
}

export function extractDisabledPluginNameFromErrorMessage(message: string): string | null {
  const match = /^Plugin disabled:\s*(.+?)\s*$/.exec(message.trim())
  return match?.[1] ?? null
}

export function extractUnavailablePluginNameFromErrorMessage(message: string): string | null {
  const normalized = message.trim()
  const disabled = extractDisabledPluginNameFromErrorMessage(normalized)
  if (disabled) return disabled
  const notInstalled = /^Plugin not installed:\s*(.+?)\s*$/.exec(normalized)
  return notInstalled?.[1] ?? null
}

export function shouldRenderPluginSettingsPanel(entry: MergedPluginEntry, surface: PluginSettingsSurface): boolean {
  if (!entry.web?.settingsPanel) return false
  if (isAuthPlugin(entry.name)) return false
  if (!isPluginInstalled(entry) || !isPluginEnabled(entry) || !isPluginAvailableInCurrentContext(entry)) return false
  return surface === 'notifications'
    ? isNotificationPlugin(entry.name)
    : !isNotificationPlugin(entry.name)
}

export function pluginHasManagerSurface(
  entry: Pick<MergedPluginEntry, 'api' | 'web'>,
  surface: PluginSurface
): boolean {
  return resolveManagerSurfaces(entry).includes(surface)
}

export function pluginSupportsRuntimeSurface(
  entry: Pick<MergedPluginEntry, 'api' | 'web'> | { runtimeSurfaces: PluginSurface[] },
  surface: PluginSurface
): boolean {
  if ('runtimeSurfaces' in entry) {
    return entry.runtimeSurfaces.includes(surface)
  }
  return resolveRuntimeSurfaces(entry).includes(surface)
}

export function compareNotificationPluginEntries(left: MergedPluginEntry, right: MergedPluginEntry): number {
  const leftPriority = notificationPluginPriority(left.name)
  const rightPriority = notificationPluginPriority(right.name)
  if (leftPriority !== rightPriority) return leftPriority - rightPriority
  return left.name.localeCompare(right.name)
}

/** Catalog titles for the built-in plugins whose title is not just their name in title case. */
const PLUGIN_DISPLAY_NAMES: Record<string, () => string> = {
  'notifications-browser': () => tr('plugins.display-name.notifications-browser'),
  'notifications-discord': () => tr('plugins.display-name.notifications-discord'),
  'notifications-ntfy': () => tr('plugins.display-name.notifications-ntfy'),
  'firmware-updates': () => tr('plugins.display-name.firmware-updates')
}

/**
 * A plugin's title for the plugin manager and notification channels. Known built-ins read from
 * the catalog; any other plugin name (including Home Assistant, a product name) is title-cased
 * from its kebab-case name, since a third-party plugin's name is its own.
 */
export function getPluginDisplayName(name: string): string {
  if (Object.hasOwn(PLUGIN_DISPLAY_NAMES, name)) return PLUGIN_DISPLAY_NAMES[name]!()
  switch (name) {
    case 'home-assistant':
      return 'Home Assistant'
    default:
      return name
        .split('-')
        .filter(Boolean)
        .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
        .join(' ')
    }
}

function notificationPluginPriority(name: string): number {
  if (name === 'notifications-browser') return 0
  if (name === 'notifications-discord') return 1
  if (name === 'notifications-ntfy') return 2
  return 10
}

function resolveRuntimeSurfaces(entry: Pick<MergedPluginEntry, 'api' | 'web'>): PluginSurface[] {
  return entry.api?.runtimeSurfaces ?? entry.web?.runtimeSurfaces ?? ['workspace']
}

function resolveManagerSurfaces(entry: Pick<MergedPluginEntry, 'api' | 'web'>): PluginSurface[] {
  return entry.api?.managerSurfaces ?? entry.web?.managerSurfaces ?? ['platform', 'workspace']
}

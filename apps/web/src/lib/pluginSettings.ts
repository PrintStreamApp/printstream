/**
 * Plugin presentation helpers for the settings/manager surfaces: merges the API
 * plugin catalog with web-registered plugins by name, derives install/enable/
 * availability state, classifies plugins (notification vs auth) and orders them,
 * resolves display names and descriptions and the platform/workspace surfaces a plugin supports, and
 * parses disabled/not-installed plugin names out of API error messages.
 */
import {
  builtInPluginDescriptionText,
  builtInPluginNameText,
  fallbackPluginTitle,
  type AuthActorSummary,
  type PluginCatalogEntry,
  type PluginManagementEntry,
  type PluginSource,
  type PluginSurface
} from '@printstream/shared'
import type { WebPlugin, WebPluginSlot } from '../plugin/types'
import type { RegisteredWebPluginSlot } from '../plugin/registry'
import { currentDisplayLocale, trText } from '../localization/i18n'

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

/**
 * A plugin's title wherever the app names it: plugin cards, notification channels, toasts. A
 * built-in reads its catalog name (`builtInPluginNameText` in `@printstream/shared`, which the API
 * uses for the same plugin in its errors); any other plugin is titled from its id
 * (`fallbackPluginTitle`, shared with the API), since an uploaded plugin's manifest has no name of
 * its own.
 *
 * @param source The plugin's source when known, so an uploaded plugin never takes a built-in's name.
 */
export function getPluginDisplayName(name: string, source?: PluginSource | null): string {
  const catalogName = builtInPluginNameText(name, source)
  return catalogName ? trText(catalogName) : fallbackPluginTitle(name)
}

/**
 * A plugin's description for its card: a built-in's catalog description, else the description its
 * own manifest ships (English, as its author wrote it), or undefined when it has none.
 */
export function getPluginDescription(entry: Pick<MergedPluginEntry, 'name' | 'description' | 'api'>): string | undefined {
  const catalogDescription = builtInPluginDescriptionText(entry.name, entry.api?.source)
  return catalogDescription ? trText(catalogDescription) : entry.description
}

/** Orders plugin cards by the title they show, in the shown language, rather than by id. */
export function comparePluginEntriesByDisplayName(left: MergedPluginEntry, right: MergedPluginEntry): number {
  return getPluginDisplayName(left.name, left.api?.source)
    .localeCompare(getPluginDisplayName(right.name, right.api?.source), currentDisplayLocale())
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

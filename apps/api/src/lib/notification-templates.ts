/**
 * Editable notification templates.
 *
 * Notification plugins (ntfy, Discord, browser push, …) all derive
 * their title/body from a small set of printer-domain triggers. The
 * exact wording and which triggers are delivered should be tunable by
 * the user without touching code, so we keep a per-event template
 * (title, body, enabled) in the `Setting` table and render it at
 * dispatch time.
 *
 * State is global (shared across all channels). Per-channel overrides
 * are intentionally not supported in v1: most users want one set of
 * messages everywhere; if that changes we can layer a per-plugin
 * override on top without breaking this contract.
 *
 * Storage key: `core:notifications:template:<event>` → JSON
 * `{ title, body, enabled }`. Missing fields fall back to the
 * built-in defaults below, so partial customisations stay valid even
 * if we add a new field later.
 *
 * Language: the built-in wording is in the catalogs and follows the
 * workspace's message language. Wording someone edited stays exactly as
 * typed. Saving any change stores every field, so a stored title or body
 * equal to the ENGLISH default counts as unedited and still follows the
 * language (templates saved before translation existed hold English).
 */
import {
  notificationTemplateEventSchema,
  notificationTemplateVariables,
  type NotificationTemplate,
  type NotificationTemplateEvent,
  type NotificationTemplateUpdate
} from '@printstream/shared'
import type { Printer } from '@printstream/shared'
import { DEFAULT_LOCALE, renderText, text, type Locale, type LocalizedText } from '@printstream/shared'
import { supportsChamberCamera } from './camera.js'
import { prisma } from './prisma.js'
import { getSettingScopePrefix, scopeSettingKey } from './workspace-settings.js'

interface TemplateBody {
  enabled: boolean
  title: string
  body: string
  includeSnapshot: boolean
}

interface TemplateDefinition {
  event: NotificationTemplateEvent
  label: string
  /** The built-in wording, as catalog keys: each workspace gets it in its own language. */
  defaults: Omit<TemplateBody, 'title' | 'body'> & { title: LocalizedText; body: LocalizedText }
}

const DEFINITIONS: TemplateDefinition[] = [
  {
    event: 'job.started',
    label: 'Print started',
    defaults: {
      enabled: false,
      title: text('notification.template.job-started.title'),
      body: text('notification.template.job-started.body'),
      includeSnapshot: false
    }
  },
  {
    event: 'job.paused',
    label: 'Print paused',
    defaults: {
      enabled: true,
      title: text('notification.template.job-paused.title'),
      body: text('notification.template.job-paused.body'),
      includeSnapshot: true
    }
  },
  {
    event: 'job.error',
    label: 'Print error',
    defaults: {
      enabled: true,
      title: text('notification.template.job-error.title'),
      body: text('notification.template.job-error.body'),
      includeSnapshot: true
    }
  },
  {
    event: 'job.finished.success',
    label: 'Print finished: success',
    defaults: {
      enabled: true,
      title: text('notification.template.job-finished-success.title'),
      body: text('notification.template.job-finished-success.body'),
      includeSnapshot: true
    }
  },
  {
    event: 'job.finished.failed',
    label: 'Print finished: failed',
    defaults: {
      enabled: true,
      title: text('notification.template.job-finished-failed.title'),
      body: text('notification.template.job-finished-failed.body'),
      includeSnapshot: true
    }
  },
  {
    event: 'job.finished.cancelled',
    label: 'Print finished: cancelled',
    defaults: {
      enabled: true,
      title: text('notification.template.job-finished-cancelled.title'),
      body: text('notification.template.job-finished-cancelled.body'),
      includeSnapshot: false
    }
  },
  {
    event: 'bridge.crashed',
    label: 'Bridge crashed',
    defaults: {
      enabled: true,
      title: text('notification.template.bridge-crashed.title'),
      body: text('notification.template.bridge-crashed.body'),
      includeSnapshot: false
    }
  }
]

const DEFINITION_BY_EVENT = new Map(DEFINITIONS.map((entry) => [entry.event, entry]))

const SETTING_PREFIX = 'core:notifications:template:'
const settingKey = (event: NotificationTemplateEvent) => scopeSettingKey(`${SETTING_PREFIX}${event}`)

/** In-memory cache so renderTemplate stays sync and cheap on the hot path. */
const cache = new Map<string, Partial<TemplateBody>>()
const loadedScopes = new Set<string>()
const loadingByScope = new Map<string, Promise<void>>()

function parseStored(value: string): Partial<TemplateBody> | null {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    const out: Partial<TemplateBody> = {}
    if (typeof record.enabled === 'boolean') out.enabled = record.enabled
    if (typeof record.title === 'string') out.title = record.title
    if (typeof record.body === 'string') out.body = record.body
    if (typeof record.includeSnapshot === 'boolean') out.includeSnapshot = record.includeSnapshot
    return out
  } catch {
    return null
  }
}

/** An event's built-in template in one language. */
function defaultsFor(event: NotificationTemplateEvent, locale: Locale): TemplateBody {
  const defaults = DEFINITION_BY_EVENT.get(event)!.defaults
  return { ...defaults, title: renderText(locale, defaults.title), body: renderText(locale, defaults.body) }
}

/** A stored wording, unless it is the English default (unedited; see the module comment). */
function editedText(stored: string | undefined, englishDefault: string): string | undefined {
  return stored === undefined || stored === englishDefault ? undefined : stored
}

function effectiveBody(event: NotificationTemplateEvent, locale: Locale = DEFAULT_LOCALE): TemplateBody {
  const defaults = defaultsFor(event, locale)
  const english = defaultsFor(event, DEFAULT_LOCALE)
  const stored = cache.get(cacheKey(event))
  return {
    enabled: stored?.enabled ?? defaults.enabled,
    title: editedText(stored?.title, english.title) ?? defaults.title,
    body: editedText(stored?.body, english.body) ?? defaults.body,
    includeSnapshot: stored?.includeSnapshot ?? defaults.includeSnapshot
  }
}

function isCustomized(event: NotificationTemplateEvent): boolean {
  const stored = cache.get(cacheKey(event))
  if (!stored) return false
  const defaults = defaultsFor(event, DEFAULT_LOCALE)
  return (
    (stored.enabled !== undefined && stored.enabled !== defaults.enabled) ||
    editedText(stored.title, defaults.title) !== undefined ||
    editedText(stored.body, defaults.body) !== undefined ||
    (stored.includeSnapshot !== undefined && stored.includeSnapshot !== defaults.includeSnapshot)
  )
}

function toView(event: NotificationTemplateEvent, locale: Locale = DEFAULT_LOCALE, printer?: Printer): NotificationTemplate {
  const definition = DEFINITION_BY_EVENT.get(event)!
  const effective = effectiveBody(event, locale)
  return {
    event,
    label: definition.label,
    variables: [...notificationTemplateVariables[event]],
    enabled: effective.enabled,
    title: effective.title,
    body: effective.body,
    includeSnapshot: effective.includeSnapshot,
    snapshotSupported: printer ? supportsChamberCamera(printer.model) : undefined,
    customized: isCustomized(event),
    defaults: defaultsFor(definition.event, locale)
  }
}

/**
 * Lazy-load every persisted template into the in-memory cache. Safe to
 * call repeatedly; the underlying read happens at most once.
 */
export async function loadNotificationTemplates(): Promise<void> {
  const scopePrefix = getSettingScopePrefix()
  if (loadedScopes.has(scopePrefix)) return
  const inflight = loadingByScope.get(scopePrefix)
  if (inflight) return inflight
  const scopedPrefix = scopeSettingKey(SETTING_PREFIX)
  const loading = (async () => {
    const rows = await prisma.setting.findMany({
      where: { key: { startsWith: scopedPrefix } }
    })
    for (const row of rows) {
      const event = row.key.slice(scopedPrefix.length)
      const parsedEvent = notificationTemplateEventSchema.safeParse(event)
      if (!parsedEvent.success) continue
      const body = parseStored(row.value)
      if (!body) continue
      // Absent fields stay absent: effectiveBody fills them from the defaults in the right language.
      cache.set(cacheKey(parsedEvent.data), body)
    }
    loadedScopes.add(scopePrefix)
    loadingByScope.delete(scopePrefix)
  })()
  loadingByScope.set(scopePrefix, loading)
  return loading
}

/** Every template as the settings screen shows it, built-in wording in `locale`. */
export function listNotificationTemplates(locale: Locale = DEFAULT_LOCALE): NotificationTemplate[] {
  return DEFINITIONS.map((definition) => toView(definition.event, locale))
}

export function getNotificationTemplate(event: NotificationTemplateEvent, locale: Locale = DEFAULT_LOCALE): NotificationTemplate {
  return toView(event, locale)
}

export async function updateNotificationTemplate(
  event: NotificationTemplateEvent,
  update: NotificationTemplateUpdate,
  locale: Locale = DEFAULT_LOCALE
): Promise<NotificationTemplate> {
  // Only what was changed, or edited before, is stored: an untouched title or body keeps
  // following the workspace language. Wording equal to this language's default is unedited too.
  const stored = cache.get(cacheKey(event)) ?? {}
  const localDefaults = defaultsFor(event, locale)
  const english = defaultsFor(event, DEFAULT_LOCALE)
  const keepEdited = (value: string | undefined, local: string, englishDefault: string) =>
    value === undefined || value === local || value === englishDefault ? undefined : value
  const next: Partial<TemplateBody> = {
    enabled: update.enabled ?? stored.enabled,
    includeSnapshot: update.includeSnapshot ?? stored.includeSnapshot,
    title: keepEdited(update.title ?? stored.title, localDefaults.title, english.title),
    body: keepEdited(update.body ?? stored.body, localDefaults.body, english.body)
  }
  for (const key of Object.keys(next) as Array<keyof TemplateBody>) {
    if (next[key] === undefined) delete next[key]
  }
  cache.set(cacheKey(event), next)
  await prisma.setting.upsert({
    where: { key: settingKey(event) },
    create: { key: settingKey(event), value: JSON.stringify(next) },
    update: { value: JSON.stringify(next) }
  })
  return toView(event, locale)
}

export async function resetNotificationTemplate(
  event: NotificationTemplateEvent,
  locale: Locale = DEFAULT_LOCALE
): Promise<NotificationTemplate> {
  cache.delete(cacheKey(event))
  await prisma.setting.deleteMany({ where: { key: settingKey(event) } })
  return toView(event, locale)
}

function cacheKey(event: NotificationTemplateEvent): string {
  return `${getSettingScopePrefix()}:${event}`
}

const TOKEN_PATTERN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g

function substitute(template: string, vars: Record<string, string>): string {
  return template.replace(TOKEN_PATTERN, (match: string, name: string) => {
    return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] ?? match : match
  })
}

export interface RenderedTemplate {
  enabled: boolean
  includeSnapshot: boolean
  title: string
  body: string
}

/**
 * Render the (possibly user-edited) template for an event. Returns
 * `enabled: false` when the user has muted that event so callers can
 * suppress delivery entirely. Callers should pass every variable
 * declared in {@link notificationTemplateVariables} for the event;
 * missing keys leave the raw `{{token}}` so the issue is visible.
 */
export function renderNotificationTemplate(
  event: NotificationTemplateEvent,
  vars: Record<string, string>,
  locale: Locale = DEFAULT_LOCALE
): RenderedTemplate {
  const effective = effectiveBody(event, locale)
  const title = substitute(effective.title, vars).trim()
  const rawBody = substitute(effective.body, vars).trim()
  // Some channels (ntfy, web push) require a non-empty body; if the
  // user's template renders empty (e.g. the only token is `{{jobName}}`
  // and we got no job name), fall back to the title so the message is
  // still useful.
  const body = rawBody.length > 0 ? rawBody : title
  return {
    enabled: effective.enabled,
    includeSnapshot: effective.includeSnapshot,
    title,
    body
  }
}

export function setNotificationTemplateOverrideForTests(
  event: NotificationTemplateEvent,
  update: Partial<{ enabled: boolean; title: string; body: string; includeSnapshot: boolean }> | null
): void {
  const key = cacheKey(event)
  if (!update) {
    cache.delete(key)
    return
  }
  cache.set(key, { ...update })
}

export function resetNotificationTemplateCacheForTests(): void {
  cache.clear()
  loadedScopes.clear()
  loadingByScope.clear()
}

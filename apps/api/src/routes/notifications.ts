/**
 * Editable notification template endpoints.
 *
 * Templates are core (shared across notification plugins) so they live
 * outside `/api/plugins/<name>` and have their own router. Reads return
 * every known template plus its defaults so the UI can render a "reset
 * to default" affordance without a second round trip.
 */
import { Router } from 'express'
import {
  SETTINGS_MANAGE_PERMISSION,
  notificationTemplateEventSchema,
  notificationTemplateUpdateSchema,
  platformNotificationTemplateListResponseSchema,
  platformNotificationTemplateUpdateSchema,
  loadCatalog,
  workspaceMessageLocale,
  type Locale,
  text
} from '@printstream/shared'
import { getGeneralSettings } from '../lib/general-settings.js'
import { annotateRequestAuditLog } from '../lib/audit-logs.js'
import { requireRequestPermission } from '../lib/authorization.js'
import { notFound } from '../lib/http-error.js'
import {
  getNotificationTemplate,
  listNotificationTemplates,
  resetNotificationTemplate,
  updateNotificationTemplate
} from '../lib/notification-templates.js'
import {
  isKnownPlatformNotificationEvent,
  listPlatformNotificationTemplates,
  resetPlatformNotificationTemplate,
  updatePlatformNotificationTemplate
} from '../lib/platform-notification-events.js'
import { getSnapshot } from '../lib/notification-snapshots.js'
import { broadcastNotificationTemplatesChanged } from '../lib/ws-resource-events.js'
import { invalidRequest } from '../lib/validation-error.js'

export const notificationsRouter = Router()

/**
 * The language the request's workspace sends notifications in, with its catalog loaded: the
 * editor shows the built-in wording the way recipients will get it.
 */
async function templateLocale(): Promise<Locale> {
  const locale = workspaceMessageLocale(await getGeneralSettings())
  await loadCatalog(locale)
  return locale
}

notificationsRouter.get('/templates', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (_request, response) => {
  response.json({ templates: listNotificationTemplates(await templateLocale()) })
})

notificationsRouter.get('/templates/:event', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
  const parsed = notificationTemplateEventSchema.safeParse(request.params.event)
  if (!parsed.success) {
    throw notFound(text('error.notifications.unknown-notification-event', { event: String(request.params.event) }))
  }
  response.json({ template: getNotificationTemplate(parsed.data, await templateLocale()) })
})

notificationsRouter.put('/templates/:event', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
  const parsedEvent = notificationTemplateEventSchema.safeParse(request.params.event)
  if (!parsedEvent.success) {
    throw notFound(text('error.notifications.unknown-notification-event', { event: String(request.params.event) }))
  }
  const parsedBody = notificationTemplateUpdateSchema.safeParse(request.body ?? {})
  if (!parsedBody.success) {
    throw invalidRequest(parsedBody.error)
  }
  const template = await updateNotificationTemplate(parsedEvent.data, parsedBody.data, await templateLocale())
  annotateRequestAuditLog(request, {
    action: 'update-notification-template',
    resource: 'notification template',
    summary: `Updated the notification template for ${parsedEvent.data}.`,
    metadata: {
      event: parsedEvent.data
    }
  })
  broadcastNotificationTemplatesChanged()
  response.json({ template })
})

notificationsRouter.delete('/templates/:event', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
  const parsed = notificationTemplateEventSchema.safeParse(request.params.event)
  if (!parsed.success) {
    throw notFound(text('error.notifications.unknown-notification-event', { event: String(request.params.event) }))
  }
  const template = await resetNotificationTemplate(parsed.data, await templateLocale())
  annotateRequestAuditLog(request, {
    action: 'reset-notification-template',
    resource: 'notification template',
    summary: `Reset the notification template for ${parsed.data} to its default.`,
    metadata: {
      event: parsed.data
    }
  })
  broadcastNotificationTemplatesChanged()
  response.json({ template })
})


/**
 * Platform-scope template endpoints. The event set is the deployment's
 * registered platform events (dynamic, unlike the printer-event enum), and
 * the templates live under the platform settings scope, so these routes are
 * platform-workspace only: a workspace-context request must not reach platform
 * configuration with workspace-scoped authority.
 */
function requirePlatformContext(request: import('express').Request): void {
  if (request.workspace) {
    throw notFound(text('error.notifications.platform-notification-templates-managed-from'))
  }
}

notificationsRouter.get('/platform-templates', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
  requirePlatformContext(request)
  response.json(platformNotificationTemplateListResponseSchema.parse({
    templates: await listPlatformNotificationTemplates()
  }))
})

notificationsRouter.put('/platform-templates/:event', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
  requirePlatformContext(request)
  const event = String(request.params.event ?? '')
  if (!isKnownPlatformNotificationEvent(event)) {
    throw notFound(text('error.notifications.unknown-platform-notification-event', { event }))
  }
  const parsedBody = platformNotificationTemplateUpdateSchema.safeParse(request.body ?? {})
  if (!parsedBody.success) {
    throw invalidRequest(parsedBody.error)
  }
  const template = await updatePlatformNotificationTemplate(event, parsedBody.data)
  annotateRequestAuditLog(request, {
    action: 'update-platform-notification-template',
    resource: 'platform notification template',
    summary: `Updated the platform notification template for ${event}.`,
    metadata: { event }
  })
  response.json({ template })
})

notificationsRouter.delete('/platform-templates/:event', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
  requirePlatformContext(request)
  const event = String(request.params.event ?? '')
  if (!isKnownPlatformNotificationEvent(event)) {
    throw notFound(text('error.notifications.unknown-platform-notification-event', { event }))
  }
  const template = await resetPlatformNotificationTemplate(event)
  annotateRequestAuditLog(request, {
    action: 'reset-platform-notification-template',
    resource: 'platform notification template',
    summary: `Reset the platform notification template for ${event} to its default.`,
    metadata: { event }
  })
  response.json({ template })
})

/**
 * Serve a transient JPEG captured at notification dispatch time. The id
 * is an unguessable UUID; entries expire after a short TTL (see
 * `notification-snapshots`). Returns 404 once expired so dead links
 * don't surprise users.
 */
notificationsRouter.get('/snapshots/:id', (request, response) => {
  const entry = getSnapshot(request.params.id)
  if (!entry) {
    throw notFound(text('error.notifications.snapshot-not-available'))
  }
  response.setHeader('Content-Type', entry.contentType)
  response.setHeader('Cache-Control', 'public, max-age=60')
  response.send(entry.buffer)
})

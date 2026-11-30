/**
 * Email delivery for the `notifications-email` channel.
 *
 * Resolves the opted-in members of the event's workspace to their account email
 * addresses and sends one message per recipient through the core email-transport
 * registry. Recipients are filtered to *current, enabled* members so a removed or
 * login-disabled user stops receiving mail even if their opt-in row lingers.
 *
 * User-targeted messages (`targetUserIds`) instead mail the target users'
 * account addresses directly, transactional semantics, independent of the
 * digest opt-in, and messages flagged `emailHandledExternally` are skipped
 * because their emitter already sent its own email.
 */
import { DEFAULT_LOCALE, renderText, text, type NotificationMessage } from '@printstream/shared'
import { env } from '../../lib/env.js'
import { isEmailDeliveryConfigured, sendEmail } from '../../lib/email-delivery.js'
import { emailActionButton, emailParagraph, escapeEmailHtml } from '../../lib/email-template.js'
import type { ApiPluginContext } from '../../plugin/types.js'
import { messageNotificationScope } from '../../lib/notification-scope.js'
import { readEmailSubscribers } from '../../lib/notification-subscribers.js'

/** Builds the notification handler that emails the scope's opted-in users. */
export function createEmailNotificationHandler(context: ApiPluginContext) {
  const deliver = createEmailDelivery(context, false)
  return async (message: NotificationMessage): Promise<void> => { await deliver(message) }
}

/** Durable producers receive actual transport acknowledgement using the SAME opt-ins and scope gates. */
export function createAcknowledgedEmailNotificationHandler(context: ApiPluginContext) {
  return createEmailDelivery(context, true)
}

function createEmailDelivery(context: ApiPluginContext, strict: boolean) {
  return async function handle(message: NotificationMessage): Promise<boolean> {
    if (context.isEnabledForWorkspace && !context.isEnabledForWorkspace(message.workspaceId ?? null)) return false
    // The emitter already sends its own transactional email for this event
    // (e.g. support messaging): delivering it here would double-mail.
    if (message.emailHandledExternally) return false
    // Skip cheaply when no transport can deliver (e.g. OSS before SMTP is set up).
    if (!(await isEmailDeliveryConfigured())) return false

    const recipients = message.targetUserIds && message.targetUserIds.length > 0
      ? await resolveTargetedRecipients(context, message.targetUserIds)
      : await resolveScopeSubscriberRecipients(context, message.workspaceId)
    if (recipients.length === 0) return false

    const html = buildEmailHtml(message)
    let accepted = true
    for (const to of recipients) {
      try {
        await sendEmail({ to, subject: message.title, text: message.body, html })
      } catch (error) {
        if (strict) throw error
        accepted = false
        // One bad recipient/transport hiccup must not drop the rest.
        context.logger.warn('failed to send notification email', error)
      }
    }
    return accepted
  }
}

/** The scope's opted-in subscribers, resolved to their account emails. */
async function resolveScopeSubscriberRecipients(
  context: ApiPluginContext,
  workspaceId: string | null | undefined
): Promise<string[]> {
  const scope = messageNotificationScope(context, workspaceId)
  const subscriberIds = await readEmailSubscribers(scope.settings)
  if (subscriberIds.length === 0) return []
  return scope.workspaceId
    ? await resolveWorkspaceRecipients(context, scope.workspaceId, subscriberIds)
    : await resolvePlatformRecipients(context, subscriberIds)
}

/**
 * Recipients for a user-targeted message: the target users' account emails.
 * Deliberately NOT intersected with the per-scope digest opt-in: targeted
 * messages are personally addressed (a reply to your suggestion, a support
 * thread you handle), so they behave like transactional mail.
 */
async function resolveTargetedRecipients(context: ApiPluginContext, targetUserIds: readonly string[]): Promise<string[]> {
  const users = await context.prisma.authUser.findMany({
    where: { id: { in: [...targetUserIds] } },
    select: { email: true }
  })
  return [...new Set(users.map((user) => user.email).filter((email): email is string => Boolean(email)))]
}

/** Opted-in members of the workspace, filtered to current enabled memberships. */
async function resolveWorkspaceRecipients(context: ApiPluginContext, workspaceId: string, subscriberIds: string[]): Promise<string[]> {
  const members = await context.prisma.authWorkspaceMembership.findMany({
    where: { workspaceId, userId: { in: subscriberIds }, loginDisabled: false },
    select: { user: { select: { email: true } } }
  })
  return [...new Set(
    members.map((member) => member.user?.email).filter((email): email is string => Boolean(email))
  )]
}

/** Opted-in platform users; a revoked platform flag stops delivery even if the opt-in row lingers. */
async function resolvePlatformRecipients(context: ApiPluginContext, subscriberIds: string[]): Promise<string[]> {
  const users = await context.prisma.authUser.findMany({
    where: { id: { in: subscriberIds }, isPlatformUser: true },
    select: { email: true }
  })
  return [...new Set(users.map((user) => user.email).filter((email): email is string => Boolean(email)))]
}

/** The email for a notification; its own words use the message's language (`message.locale`). */
function buildEmailHtml(message: NotificationMessage): string {
  const locale = message.locale ?? DEFAULT_LOCALE
  const parts = [emailParagraph(message.body, { lineBreaks: 'preserve' })]
  const link = resolvePublicNotificationUrl(message.url)
  if (link) {
    parts.push(emailActionButton(renderText(locale, text('email.notification.view-in-printstream')), link))
  }
  if (message.imageUrl && /^https?:\/\//i.test(message.imageUrl)) {
    parts.push(`<p><img src="${escapeEmailHtml(message.imageUrl)}" alt="${escapeEmailHtml(renderText(locale, text('email.notification.snapshot-alt')))}" style="max-width:100%;border-radius:8px" /></p>`)
  }
  return parts.join('')
}

function resolvePublicNotificationUrl(path: string | undefined): string | undefined {
  if (!path) return undefined
  if (/^https?:\/\//i.test(path)) return path
  if (!env.PUBLIC_BASE_URL) return undefined
  try {
    return new URL(path, `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/`).toString()
  } catch {
    return undefined
  }
}

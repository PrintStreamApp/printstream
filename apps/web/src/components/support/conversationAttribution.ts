/**
 * Public-facing attribution for support conversations.
 *
 * Hosted conversations identify the local user and workspace. A self-hosted
 * install is represented by the account that owns its licence, so local user,
 * workspace, credential, and installation details do not crowd the public
 * identity shown in the inbox or thread.
 */
import type { SupportConversation, SupportMessage } from '@printstream/shared'
import { tr } from '../../localization/i18n'

/** Describe who is in the conversation without exposing internal identifiers. */
export function supportConversationAttribution(conversation: SupportConversation): string {
  if (conversation.licenseId) {
    return [
      conversation.customerName ?? tr('support.attribution.unknown-account'),
      conversation.licenseName ?? tr('support.attribution.self-hosted-license')
    ].join(' · ')
  }

  const submitter = conversation.userName ?? conversation.userEmail ?? tr('support.attribution.unknown-user')
  return [
    conversation.userEmail && conversation.userName
      ? `${submitter} <${conversation.userEmail}>`
      : submitter,
    conversation.userRoles.length > 0 ? conversation.userRoles.join(', ') : null,
    conversation.workspaceName ? tr('support.attribution.workspace', { name: conversation.workspaceName }) : null
  ].filter((part): part is string => part !== null).join(' · ')
}

/** Attribute self-hosted user messages to the licence-owning account. */
export function supportMessageSenderName(
  conversation: SupportConversation,
  message: SupportMessage
): string {
  if (conversation.licenseId && message.side === 'user') {
    return conversation.customerName ?? tr('support.attribution.unknown-account')
  }
  return message.senderName
}

/**
 * "Help & feedback" dialog: starts a support conversation with the PrintStream
 * team (feedback, bug report, or question), available to signed-in users and
 * the implicit administrator of an auth-disabled self-hosted install.
 * On the hosted deployment it opens a two-way conversation via
 * `POST /api/support/conversations`, with markdown support and optional file
 * attachments, and the `help.conversations` plugin slot below the form lists
 * the user's existing conversations so replies are readable from the same
 * footer button (the Account → Messages composer passes
 * `showConversations={false}` because that page already shows the list).
 * After a successful send, the composer stays mounted and opens the new
 * conversation so delivery is visible in context and the user can continue
 * the thread immediately.
 * Self-hosted installs use the opt-out cloud-connection relay only while their
 * commercial support window is current. Email remains the fallback when that
 * connection is disabled, ineligible, or unreachable.
 */
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Box, Button, DialogTitle, FormControl, FormLabel, ModalClose, Radio, RadioGroup, Stack, Textarea, Typography } from '@mui/joy'
import {
  SUPPORT_CONTACT_EMAIL,
  hasInAppSupport,
  inAppSupportUnavailabilityReason,
  type CreateSupportConversationRequest,
  type CreateSupportConversationResponse,
  type LicenseStatusResponse
} from '@printstream/shared'
import { FieldHelperText } from './HelperText'
import { apiFetch } from '../lib/apiClient'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { PluginSlot } from '../plugin/PluginSlot'
import { usePluginSlots } from '../plugin/usePluginSlots'
import { resolveHelpSupportTransport } from '../lib/helpSupport'
import { useSupportAttachmentDrafts } from '../hooks/useSupportAttachmentDrafts'
import { useSupportImagePaste } from '../hooks/useSupportImagePaste'
import { BackAwareModal as Modal } from './BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { SupportAttachmentsField } from './SupportAttachmentsField'
import { ConversationDialog } from './support/ConversationDialog'
import { tr, trText, useTr } from '../localization/i18n'

type HelpKind = CreateSupportConversationRequest['kind']

const KIND_LABELS: Record<HelpKind, () => string> = {
  feedback: () => tr('support.kind.feedback'),
  bug: () => tr('support.kind.bug'),
  question: () => tr('support.kind.question')
}

const KIND_PLACEHOLDERS: Record<HelpKind, () => string> = {
  feedback: () => tr('help.placeholder.feedback'),
  bug: () => tr('help.placeholder.bug'),
  question: () => tr('help.placeholder.question')
}

/** The mail subject for each kind, one sentence per kind rather than a label lowercased into one. */
const KIND_EMAIL_SUBJECTS: Record<HelpKind, () => string> = {
  feedback: () => tr('help.email-subject.feedback'),
  bug: () => tr('help.email-subject.bug'),
  question: () => tr('help.email-subject.question')
}

const COMPOSE_FORM_ID = 'help-feedback-compose'

export function HelpFeedbackDialog({
  onClose,
  showConversations = true
}: {
  onClose: () => void
  /** Hide the `help.conversations` slot when the host page already lists them. */
  showConversations?: boolean
}) {
  // Re-renders on a language change; the label tables call the module-level `tr`.
  useTr()
  const { selfHosted } = useRuntimePolicy()
  const conversationSlots = usePluginSlots('help.conversations')
  const cloudConnectionActive = conversationSlots.some((slot) => slot.pluginName === 'cloud-connection')
  const licenseQuery = useQuery({
    queryKey: ['license'],
    queryFn: ({ signal }) => apiFetch<LicenseStatusResponse>('/api/license', { signal }),
    enabled: selfHosted && cloudConnectionActive,
    staleTime: 5 * 60_000,
    meta: { suppressGlobalErrorToast: true }
  })
  const selfHostedEligible = licenseQuery.data ? hasInAppSupport(licenseQuery.data.status) : false
  let supportUnavailableReason: string | null = null
  if (selfHosted && cloudConnectionActive) {
    if (licenseQuery.isError) {
      supportUnavailableReason = tr('help.license-check-failed', { error: licenseQuery.error.message })
    } else if (licenseQuery.data) {
      const reason = inAppSupportUnavailabilityReason(licenseQuery.data.status)
      supportUnavailableReason = reason ? trText(reason) : null
    }
  }
  const checkingSupport = selfHosted && cloudConnectionActive && licenseQuery.isPending
  const supportTransport = resolveHelpSupportTransport(
    selfHosted,
    conversationSlots.map((slot) => slot.pluginName),
    selfHostedEligible
  )
  const inAppSupport = supportTransport.inApp
  const supportBase = supportTransport.base
  const queryClient = useQueryClient()
  const [kind, setKind] = useState<HelpKind>('question')
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [openConversationId, setOpenConversationId] = useState<string | null>(null)
  const attachmentDrafts = useSupportAttachmentDrafts(`${supportBase}/attachments`)
  const handleImagePaste = useSupportImagePaste(attachmentDrafts, setMessage)
  const canSubmit = message.trim().length > 0 && !attachmentDrafts.uploading && !checkingSupport

  /** Open the composed message in the user's mail client. Mailto cannot carry attachments. */
  const openEmailDraft = () => {
    const subject = KIND_EMAIL_SUBJECTS[kind]()
    window.location.href = `mailto:${SUPPORT_CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message.trim())}`
    onClose()
  }

  const submit = async () => {
    if (!inAppSupport) {
      openEmailDraft()
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const response = await apiFetch<CreateSupportConversationResponse>(`${supportBase}/conversations`, {
        method: 'POST',
        body: {
          kind,
          message: message.trim(),
          pageUrl: window.location.pathname,
          attachmentIds: attachmentDrafts.attachmentIds
        }
      })
      // Refresh every mounted conversation list (this dialog's slot and
      // Account → Messages) so the new thread appears without a reload.
      void queryClient.invalidateQueries({ queryKey: ['support'] })
      setMessage('')
      attachmentDrafts.reset()
      setSubmitting(false)
      setOpenConversationId(response.conversationId)
    } catch (err) {
      setError((err as Error).message)
      setSubmitting(false)
    }
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || submitting) return
    void submit()
  }

  let transportDescription: string
  if (checkingSupport) {
    transportDescription = tr('help.transport.checking')
  } else if (!inAppSupport) {
    transportDescription = tr('help.transport.email', { email: SUPPORT_CONTACT_EMAIL })
  } else if (selfHosted) {
    transportDescription = tr('help.transport.self-hosted')
  } else {
    transportDescription = tr('help.transport.cloud')
  }

  return (
    <>
      <Modal open onClose={onClose}>
        <ScrollableModalDialog sx={{ maxWidth: 520 }}>
          <ModalClose />
          <DialogTitle>{tr('help.title')}</DialogTitle>
          <Typography level="body-sm" textColor="text.tertiary">
            {transportDescription}
          </Typography>
          <ScrollableDialogBody>
            <Stack spacing={1.5} sx={{ pt: 0.5 }}>
              {supportUnavailableReason && (
                <Alert color="warning" variant="soft">{supportUnavailableReason}</Alert>
              )}
              <Box
                component="form"
                id={COMPOSE_FORM_ID}
                onSubmit={handleSubmit}
                sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
              >
                <FormControl>
                  <FormLabel>{tr('help.kind-label')}</FormLabel>
                  <RadioGroup
                    orientation="horizontal"
                    value={kind}
                    onChange={(event) => setKind(event.target.value as HelpKind)}
                    sx={{ gap: 2, flexWrap: 'wrap' }}
                  >
                    <Radio value="question" label={KIND_LABELS.question()} />
                    <Radio value="feedback" label={KIND_LABELS.feedback()} />
                    <Radio value="bug" label={KIND_LABELS.bug()} />
                  </RadioGroup>
                </FormControl>
                <FormControl>
                  <FormLabel>{tr('help.message')}</FormLabel>
                  <Textarea
                    value={message}
                    autoFocus
                    minRows={4}
                    maxRows={10}
                    placeholder={KIND_PLACEHOLDERS[kind]()}
                    onChange={(event) => setMessage(event.target.value)}
                    slotProps={!inAppSupport ? undefined : { textarea: { onPaste: handleImagePaste } }}
                  />
                  {inAppSupport && <FieldHelperText>{tr('help.markdown-hint')}</FieldHelperText>}
                </FormControl>
                {/* Self-hosted submissions become a mailto: draft, which cannot carry uploads. */}
                {inAppSupport && <SupportAttachmentsField drafts={attachmentDrafts} disabled={submitting} />}
                {error ? (
                  <Stack spacing={0.5} alignItems="flex-start">
                    <Typography color="danger" level="body-sm">{error}</Typography>
                    {selfHosted ? (
                      <Button size="sm" variant="plain" color="neutral" onClick={openEmailDraft}>
                        {tr('help.open-email-instead')}
                      </Button>
                    ) : null}
                  </Stack>
                ) : null}
              </Box>
              {showConversations && inAppSupport ? <PluginSlot name="help.conversations" /> : null}
            </Stack>
          </ScrollableDialogBody>
          <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 0.5 }}>
            <Button type="button" variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
            <Button type="submit" form={COMPOSE_FORM_ID} loading={submitting || checkingSupport} disabled={!canSubmit}>
              {inAppSupport ? tr('support.send') : tr('help.open-email')}
            </Button>
          </Stack>
        </ScrollableModalDialog>
      </Modal>
      {openConversationId ? (
        <ConversationDialog
          conversationId={openConversationId}
          viewer="user"
          userBase={supportBase}
          onClose={() => setOpenConversationId(null)}
        />
      ) : null}
    </>
  )
}

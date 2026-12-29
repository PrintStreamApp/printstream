/**
 * "New suggestion" dialog: title + optional details, posted to the shared
 * platform-wide board. Self-contained: performs its own `apiFetch` POST and
 * reports the created post via `onCreated`.
 */
import { useState } from 'react'
import { Button, FormControl, FormLabel, Input, ModalClose, ModalDialog, Stack, Textarea, Typography } from '@mui/joy'
import type { SuggestionResponse } from '@printstream/shared'
import { FieldHelperText } from '../HelperText'
import { apiFetch } from '../../lib/apiClient'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { useTr } from '../../localization/i18n'

export function NewSuggestionDialog({
  apiBase = '/api/plugins/suggestions',
  onClose,
  onCreated
}: {
  apiBase?: string
  onClose: () => void
  onCreated: (suggestionId: string) => void
}) {
  const { tr } = useTr()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const canSubmit = title.trim().length > 0

  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      const response = await apiFetch<SuggestionResponse>(apiBase, {
        method: 'POST',
        body: { title: title.trim(), body: body.trim() }
      })
      onCreated(response.suggestion.id)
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

  return (
    <Modal open onClose={onClose}>
      <ModalDialog component="form" onSubmit={handleSubmit} sx={{ maxWidth: 520, width: '100%', gap: 1.5 }}>
        <ModalClose />
        <Typography level="h4">{tr('suggestions.new-title')}</Typography>
        <FormControl>
          <FormLabel>{tr('suggestions.title-label')}</FormLabel>
          <Input
            value={title}
            autoFocus
            placeholder={tr('suggestions.title-placeholder')}
            onChange={(event) => setTitle(event.target.value)}
          />
        </FormControl>
        <FormControl>
          <FormLabel>{tr('suggestions.details-label')}</FormLabel>
          <Textarea
            value={body}
            minRows={3}
            maxRows={10}
            placeholder={tr('suggestions.details-placeholder')}
            onChange={(event) => setBody(event.target.value)}
          />
          <FieldHelperText>{tr('suggestions.markdown-supported')}</FieldHelperText>
        </FormControl>
        {error && <Typography color="danger" level="body-sm">{error}</Typography>}
        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 0.5 }}>
          <Button type="button" variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button type="submit" loading={submitting} disabled={!canSubmit}>{tr('suggestions.post')}</Button>
        </Stack>
      </ModalDialog>
    </Modal>
  )
}

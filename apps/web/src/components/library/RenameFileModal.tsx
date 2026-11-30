/**
 * Rename-file dialog: edits only a library file's base name, keeping its
 * extension (and the sliced/printable classification that hangs off it) fixed.
 * Self-contained and props-only: performs its own `apiFetch` PATCH and reports
 * success via `onSaved`.
 */
import { useState } from 'react'
import { Box, Button, FormControl, FormLabel, Input, ModalClose, ModalDialog, Stack, Typography } from '@mui/joy'
import type { LibraryFile } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { splitLibraryFileNameForRename } from '../../lib/libraryDisplay'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { useNameInputProps } from '../../hooks/useNameInputProps'
import { useTr } from '../../localization/i18n'

export function RenameFileModal({
  file,
  onClose,
  onSaved
}: {
  file: LibraryFile
  onClose: () => void
  onSaved: () => void
}) {
  const { tr } = useTr()
  // The extension is fixed: renaming must never change a file's type (and the
  // sliced/printable classification that hangs off it), so only the base name is
  // editable: the extension renders read-only after the input, like the save dialogs.
  const { baseName: initialBaseName, extension } = splitLibraryFileNameForRename(file.name)
  const [baseName, setBaseName] = useState(initialBaseName)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const nextName = `${baseName.trim()}${extension}`
  const canSubmit = baseName.trim().length > 0 && nextName !== file.name
  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      await apiFetch(`/api/library/${file.id}`, { method: 'PATCH', body: { name: nextName } })
      onSaved()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }
  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || submitting) return
    void submit()
  }
  // Focused, selected, and Enter-committed: the base name is the only thing this dialog asks for.
  const nameInputProps = useNameInputProps({ onAccept: () => void submit(), canAccept: canSubmit && !submitting })
  return (
    <Modal open onClose={onClose}>
      <ModalDialog sx={{ maxWidth: 480, width: '100%' }}>
        <ModalClose />
        <Box component="form" onSubmit={handleSubmit} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Typography level="h4">{tr('library.rename-file')}</Typography>
          <FormControl>
            <FormLabel>{tr('library.name')}</FormLabel>
            <Input
              {...nameInputProps}
              value={baseName}
              onChange={(event) => setBaseName(event.target.value)}
              endDecorator={extension ? (
                <Typography level="body-sm" textColor="text.tertiary" sx={{ userSelect: 'none' }}>
                  {extension}
                </Typography>
              ) : undefined}
            />
          </FormControl>
          {error && <Typography color="danger" level="body-sm">{error}</Typography>}
          <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1 }}>
            <Button type="button" variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
            <Button
              type="submit"
              loading={submitting}
              disabled={!canSubmit}
            >
              {tr('common.save')}
            </Button>
          </Stack>
        </Box>
      </ModalDialog>
    </Modal>
  )
}

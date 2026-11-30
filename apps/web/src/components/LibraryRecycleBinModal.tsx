/**
 * Library recycle bin dialog: lists soft-deleted files with restore and
 * permanent-delete actions, plus an "Empty recycle bin" action. Permanent
 * deletion reuses the background delete-job pipeline, so progress keeps
 * reporting after the dialog closes. Entries also age out automatically on
 * the server after the recycle retention window.
 */
import { useMemo } from 'react'
import { Box, Button, Chip, DialogActions, ModalClose, Stack, Typography } from '@mui/joy'
import DeleteForeverRoundedIcon from '@mui/icons-material/DeleteForeverRounded'
import RestoreFromTrashRoundedIcon from '@mui/icons-material/RestoreFromTrashRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { LibraryRecycleBinEntry, LibraryRecycleBinResponse } from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { formatLibraryFileKindLabel, formatLibraryFileName } from '../lib/libraryDisplay'
import { invalidateLibraryQueries } from '../lib/libraryQueryInvalidation'
import { formatDateTime } from '../lib/time'
import { toast } from '../lib/toast'
import { BackAwareModal as Modal } from './BackAwareModal'
import { EmptyState } from './EmptyState'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { usePromptDialog } from './PromptDialogProvider'
import { ListSkeleton } from '../components/ListSkeleton'
import { useTr } from '../localization/i18n'

export function LibraryRecycleBinModal({ onClose }: { onClose: () => void }) {
  const { tr } = useTr()
  const queryClient = useQueryClient()
  const { confirm } = usePromptDialog()
  const binQuery = useQuery({
    queryKey: ['library-recycle-bin'],
    queryFn: ({ signal }) => apiFetch<LibraryRecycleBinResponse>('/api/library/recycle-bin', { signal })
  })
  const files = useMemo(() => binQuery.data?.files ?? [], [binQuery.data])

  const invalidate = async () => {
    await invalidateLibraryQueries(queryClient)
    await queryClient.invalidateQueries({ queryKey: ['library-recycle-bin'] })
  }

  const restore = useMutation({
    mutationFn: (entry: LibraryRecycleBinEntry) =>
      apiFetch('/api/library/recycle-bin/restore', { method: 'POST', body: { fileIds: [entry.id] } }),
    onSuccess: (_response, entry) => {
      toast.success(tr('library.recycle-bin.restored', { name: formatLibraryFileName(entry.name) }))
      void invalidate()
    }
  })
  const deleteForever = useMutation({
    mutationFn: (entry: LibraryRecycleBinEntry) =>
      apiFetch('/api/library/delete-jobs', { method: 'POST', body: { fileIds: [entry.id] } }),
    onSuccess: () => {
      void invalidate()
      void queryClient.invalidateQueries({ queryKey: ['delete-operations'] })
    }
  })
  const emptyBin = useMutation({
    mutationFn: () => apiFetch('/api/library/recycle-bin', { method: 'DELETE' }),
    onSuccess: () => {
      void invalidate()
      void queryClient.invalidateQueries({ queryKey: ['delete-operations'] })
    }
  })

  const pending = restore.isPending || deleteForever.isPending || emptyBin.isPending

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ maxWidth: 560, width: '100%' }}>
        <ModalClose />
        <Typography level="h4">{tr('library.recycle-bin.title')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">
          {tr('library.recycle-bin.description')}
        </Typography>
        <ScrollableDialogBody sx={{ mt: 1 }}>
          {binQuery.isLoading ? (
            <ListSkeleton rows={2} />
          ) : files.length === 0 ? (
            <EmptyState
              icon={<RestoreFromTrashRoundedIcon />}
              title={tr('library.recycle-bin.empty-title')}
              description={tr('library.recycle-bin.empty-description')}
            />
          ) : (
            <Stack spacing={0.75}>
              {files.map((entry) => (
                <Stack
                  key={entry.id}
                  direction="row"
                  spacing={1}
                  alignItems="center"
                  sx={{ p: 1, borderRadius: 'sm', bgcolor: 'background.level1' }}
                >
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
                      <Typography level="body-sm" noWrap sx={{ minWidth: 0 }}>
                        {formatLibraryFileName(entry.name)}
                      </Typography>
                      <Chip size="sm" variant="soft" color="neutral">
                        {formatLibraryFileKindLabel(entry.name, entry.kind)}
                      </Chip>
                    </Stack>
                    <Typography level="body-xs" textColor="text.tertiary">
                      {tr('library.recycle-bin.deleted-at', { time: formatDateTime(entry.deletedAt) })}
                    </Typography>
                  </Box>
                  <Button
                    size="sm"
                    variant="soft"
                    startDecorator={<RestoreFromTrashRoundedIcon />}
                    disabled={pending}
                    onClick={() => restore.mutate(entry)}
                  >
                    {tr('library.recycle-bin.restore')}
                  </Button>
                  <Button
                    size="sm"
                    variant="soft"
                    color="danger"
                    startDecorator={<DeleteForeverRoundedIcon />}
                    disabled={pending}
                    onClick={async () => {
                      const confirmed = await confirm({
                        title: tr('library.recycle-bin.delete-forever-title'),
                        description: tr('library.recycle-bin.delete-forever-description', { name: formatLibraryFileName(entry.name) }),
                        confirmLabel: tr('library.recycle-bin.delete-forever'),
                        color: 'danger'
                      })
                      if (confirmed) deleteForever.mutate(entry)
                    }}
                  >
                    {tr('library.recycle-bin.delete-forever')}
                  </Button>
                </Stack>
              ))}
            </Stack>
          )}
        </ScrollableDialogBody>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.close')}</Button>
          <Button
            color="danger"
            startDecorator={<DeleteForeverRoundedIcon />}
            disabled={files.length === 0 || pending}
            loading={emptyBin.isPending}
            onClick={async () => {
              const confirmed = await confirm({
                title: tr('library.recycle-bin.empty-bin-title'),
                description: tr('library.recycle-bin.empty-bin-description', { count: files.length }),
                confirmLabel: tr('library.recycle-bin.empty-bin'),
                color: 'danger'
              })
              if (confirmed) emptyBin.mutate()
            }}
          >
            {tr('library.recycle-bin.empty-bin')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

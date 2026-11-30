/**
 * Move-file(s) dialogs. `MoveFilesDialog` is the shared folder-browser modal that
 * PATCHes each file's `folderId`; `MoveFileModal` and `MoveFilesModal` are thin,
 * fixed-title wrappers for the single- and multi-file cases. All are props-only and
 * report success via `onSaved`.
 */
import { useState } from 'react'
import { Typography } from '@mui/joy'
import DriveFileMoveRoundedIcon from '@mui/icons-material/DriveFileMoveRounded'
import type { LibraryFile, LibraryFolder } from '@printstream/shared'
import { apiFetch } from '../../lib/apiClient'
import { formatLibraryFileName } from '../../lib/libraryDisplay'
import { LibraryDestinationDialog } from '../LibraryDestinationDialog'
import { useTr } from '../../localization/i18n'

export function MoveFileModal({
  file,
  folders,
  bridgeId,
  bridgeName,
  showRoot,
  onClose,
  onSaved
}: {
  file: LibraryFile
  folders: LibraryFolder[]
  bridgeId: string | null
  bridgeName: string | null
  showRoot: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const { tr } = useTr()
  return (
    <MoveFilesDialog
      files={[file]}
      folders={folders}
      bridgeId={bridgeId}
      bridgeName={bridgeName}
      showRoot={showRoot}
      title={tr('library.move.move-file')}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

export function MoveFilesDialog({
  files,
  folders,
  bridgeId,
  bridgeName,
  showRoot,
  title,
  onClose,
  onSaved
}: {
  files: LibraryFile[]
  folders: LibraryFolder[]
  bridgeId: string | null
  bridgeName: string | null
  showRoot: boolean
  title: string
  onClose: () => void
  onSaved: () => void
}) {
  const { tr } = useTr()
  const initialFolderId = files.every((entry) => entry.folderId === (files[0]?.folderId ?? null))
    ? (files[0]?.folderId ?? null)
    : null
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submit = async (outputFolderId: string | null) => {
    if (!files.some((entry) => entry.folderId !== outputFolderId)) return
    setSubmitting(true)
    setError(null)
    try {
      await Promise.all(
        files
          .filter((entry) => entry.folderId !== outputFolderId)
          .map((entry) => apiFetch(`/api/library/${entry.id}`, {
            method: 'PATCH',
            body: { folderId: outputFolderId, bridgeId }
          }))
      )
      onSaved()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <LibraryDestinationDialog
      title={title}
      description={tr('library.move.description', { count: files.length })}
      details={(
        <Typography level="body-sm" textColor="text.tertiary">
          {files.length === 1
            ? formatLibraryFileName(files[0]?.name ?? '')
            : tr('library.move.selected-files', { count: files.length })}
        </Typography>
      )}
      initialFolderId={initialFolderId}
      folders={folders}
      bridgeId={bridgeId}
      bridgeName={bridgeName}
      showRoot={showRoot}
      submitting={submitting}
      error={error}
      confirmStartDecorator={<DriveFileMoveRoundedIcon />}
      confirmActionLabel={({ outputFolderId, rootDestinationLabel: nextRootDestinationLabel }) => outputFolderId ? tr('library.move.move-here') : tr('library.move.move-to', { destination: nextRootDestinationLabel })}
      emptyStateDescription={({ outputFolderId, rootDestinationLabel: nextRootDestinationLabel }) => outputFolderId
        ? tr('library.move.empty-in-folder')
        : tr('library.move.empty-at-root', { destination: nextRootDestinationLabel })}
      onClose={onClose}
      onSubmit={({ outputFolderId }) => void submit(outputFolderId ?? null)}
    />
  )
}

export function MoveFilesModal({
  files,
  folders,
  bridgeId,
  bridgeName,
  showRoot,
  onClose,
  onSaved
}: {
  files: LibraryFile[]
  folders: LibraryFolder[]
  bridgeId: string | null
  bridgeName: string | null
  showRoot: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const { tr } = useTr()
  return (
    <MoveFilesDialog
      files={files}
      folders={folders}
      bridgeId={bridgeId}
      bridgeName={bridgeName}
      showRoot={showRoot}
      title={tr('library.move.move-files')}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

/**
 * Folder-picker dialog for "save / move into the library" flows. Save flows
 * (`showFiles`) also list the files in the destination folder. Clicking a file
 * of the type being saved asks to replace it straight away; files of any other
 * type are shown disabled with the reason, since this save cannot replace them.
 * Submitting a name whose final form (base name + declared extension) exactly
 * matches an existing file asks the same question (the server archives the
 * replaced content as a version).
 */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Box, Button, FormControl, FormHelperText, FormLabel, IconButton, Input, ModalClose, Sheet, Stack, Tooltip, Typography } from '@mui/joy'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import GridViewRoundedIcon from '@mui/icons-material/GridViewRounded'
import ViewListRoundedIcon from '@mui/icons-material/ViewListRounded'
import { useQuery } from '@tanstack/react-query'
import type { LibraryBrowseResponse, LibraryFile, LibraryFolder, LibrarySaveConflictResponse } from '@printstream/shared'
import { FieldHelperText } from './HelperText'
import { apiFetch } from '../lib/apiClient'
import { formatLibraryFileName } from '../lib/libraryDisplay'
import { findLibrarySaveConflict, librarySaveBaseNameFor } from '../lib/librarySaveConflict'
import { EmptyState } from './EmptyState'
import { LibraryBreadcrumb } from './LibraryBreadcrumb'
import { BackAwareModal as Modal } from './BackAwareModal'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { LibraryBrowser, type LibrarySort, type LibraryViewMode } from './LibraryBrowser'
import { buildLibraryBreadcrumb, isBridgeFolderId } from '../lib/libraryNavigation'
import { usePromptDialog } from './PromptDialogProvider'
import { useNameInputProps } from '../hooks/useNameInputProps'
import { useTr } from '../localization/i18n'

const DESTINATION_DIALOG_SORT: LibrarySort = { key: 'name', dir: 'asc' }

export function LibraryDestinationDialog({
  title,
  description,
  details,
  fileNameField,
  initialFolderId,
  folders,
  bridgeId,
  bridgeName,
  showRoot,
  showFiles = false,
  dialogWidth = 920,
  submitting,
  error,
  confirmStartDecorator,
  confirmActionLabel,
  emptyStateDescription,
  onClose,
  onSubmit
}: {
  title: string
  description: string
  details?: ReactNode
  fileNameField?: {
    label: string
    initialValue: string
    /** Retain edits if a caller switches storage and remounts the folder browser. */
    onChange?: (value: string) => void
    /**
     * Extension the server appends to the saved name (e.g. '.gcode.3mf').
     * Shown read-only at the end of the input so the final filename is clear
     * without letting the user edit it away.
     */
    extension?: string
  }
  initialFolderId: string | null
  folders: LibraryFolder[]
  bridgeId: string | null
  bridgeName: string | null
  showRoot: boolean
  /**
   * List the destination folder's files (save flows): picking a file of the
   * saved type asks to replace it at once, files of other types are disabled,
   * and an exact final-name match on submit asks to replace too.
   */
  showFiles?: boolean
  dialogWidth?: number
  submitting: boolean
  error: string | null
  confirmStartDecorator?: ReactNode
  confirmActionLabel: (input: { outputFolderId: string | null; rootDestinationLabel: string }) => string
  emptyStateDescription?: (input: { outputFolderId: string | null; rootDestinationLabel: string }) => string
  onClose: () => void
  onSubmit: (input: { outputFileName?: string; outputFolderId: string | null }) => void
}) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(initialFolderId)
  const [outputFileName, setOutputFileName] = useState(fileNameField?.initialValue ?? '')
  const [viewMode, setViewMode] = useState<LibraryViewMode>('list')
  const childFolders = useMemo(
    () => folders.filter((folder) => folder.parentId === currentFolderId),
    [folders, currentFolderId]
  )
  const destinationFilesQuery = useQuery({
    queryKey: ['library-browse', 'destination', bridgeId ?? 'none', currentFolderId ?? 'root'],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (currentFolderId) params.set('folderId', currentFolderId)
      if (bridgeId) params.set('bridgeId', bridgeId)
      const search = params.toString()
      return apiFetch<LibraryBrowseResponse>(`/api/library/browse${search ? `?${search}` : ''}`, { signal })
    },
    enabled: showFiles
  })
  const destinationFiles = useMemo(
    () => (showFiles ? destinationFilesQuery.data?.files ?? [] : []),
    [destinationFilesQuery.data, showFiles]
  )
  const breadcrumb = useMemo(
    () => buildLibraryBreadcrumb(folders, currentFolderId, bridgeId, bridgeName, {
      showRoot,
      rootNavigable: false
    }),
    [bridgeId, bridgeName, folders, currentFolderId, showRoot]
  )
  const rootDestinationLabel = bridgeName ?? tr('library.folders.bridge-root')
  // The extension renders read-only after the input; if the user types it
  // anyway, fold it into the suffix instead of letting it double up.
  const rawOutputFileName = outputFileName.trim()
  const trimmedOutputFileName = fileNameField?.extension && rawOutputFileName.toLowerCase().endsWith(fileNameField.extension.toLowerCase())
    ? rawOutputFileName.slice(0, -fileNameField.extension.length).trim()
    : rawOutputFileName
  const needsExactLookup = Boolean(showFiles && fileNameField && destinationFilesQuery.data?.truncated)
  const finalFileName = `${trimmedOutputFileName}${fileNameField?.extension ?? ''}`
  const conflictQuery = useQuery({
    queryKey: ['library-browse', 'save-conflict', bridgeId, currentFolderId, finalFileName],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ bridgeId: bridgeId ?? '', fileName: finalFileName })
      if (currentFolderId) params.set('folderId', currentFolderId)
      return apiFetch<LibrarySaveConflictResponse>(`/api/library/save-conflict?${params}`, { signal })
    },
    enabled: needsExactLookup && Boolean(bridgeId) && Boolean(trimmedOutputFileName)
  })
  const fileListingReady = !showFiles || (destinationFilesQuery.isSuccess && !destinationFilesQuery.isFetching
    && (!needsExactLookup || (conflictQuery.isSuccess && !conflictQuery.isFetching)))

  // A save name collides only when the FINAL name (base + declared extension)
  // matches an existing file exactly: the server's replace predicate. A looser
  // base-name match would warn about files the save won't touch (e.g. saving
  // `benchy` + `.gcode.3mf` next to `benchy.gcode`).
  const conflictingFile = useMemo(() => {
    if (!showFiles || !fileNameField) return null
    if (needsExactLookup) return conflictQuery.data?.file ?? null
    return findLibrarySaveConflict(destinationFiles, trimmedOutputFileName, fileNameField.extension)
  }, [conflictQuery.data, destinationFiles, fileNameField, needsExactLookup, showFiles, trimmedOutputFileName])

  // The server would replace an exact-name match even across file types: typing
  // `benchy.gcode` in a `.3mf` save lands on `benchy.gcode.3mf`. Saving one
  // type over another is never wanted, so such a collision blocks the save
  // instead of offering to replace (the same rule that disables other-type
  // files in the list).
  const conflictIsOtherType = conflictingFile !== null
    && librarySaveBaseNameFor(conflictingFile.name, fileNameField?.extension) === null

  const canSubmit = (fileNameField ? trimmedOutputFileName.length > 0 : true)
    && !conflictIsOtherType
    && !submitting
    && fileListingReady

  /**
   * Shows the replace confirmation for `file`; resolves true when the user agrees. Takes only the
   * name, since a truncated folder's exact lookup returns just `{ id, name }`.
   */
  const confirmReplace = (file: { name: string }) => confirm({
    title: tr('library.destination.replace-title'),
    description: tr('library.destination.replace-description', { name: formatLibraryFileName(file.name) }),
    confirmLabel: tr('library.destination.replace-file'),
    color: 'danger'
  })

  const submit = async () => {
    if (!canSubmit) return
    if (conflictingFile && !(await confirmReplace(conflictingFile))) return
    onSubmit({ outputFileName: fileNameField ? trimmedOutputFileName : undefined, outputFolderId: currentFolderId })
  }

  const filePickPendingRef = useRef(false)

  /** The base name that replaces `file`, or null when it is not the type this save writes. */
  const replaceBaseNameFor = (file: LibraryFile) => librarySaveBaseNameFor(file.name, fileNameField?.extension)

  /**
   * A click on a listed file means "save over this": it asks to replace and
   * saves on yes, rather than copying the name and leaving the user to find
   * Save. Cancelling leaves the name field as it was. Only files of the saved
   * type are pickable (see `isFilePickable` below), so every click lands here
   * with a replaceable file.
   */
  const handleFilePick = async (file: LibraryFile) => {
    if (!fileNameField) return
    const baseName = replaceBaseNameFor(file)
    // The listing that showed this file is loaded, so only an in-flight save blocks it.
    // A pick whose prompt is still open blocks too: the prompt provider QUEUES a second
    // confirm, so a double click would otherwise ask twice and save twice.
    if (baseName === null || submitting || filePickPendingRef.current) return

    filePickPendingRef.current = true
    try {
      if (!(await confirmReplace(file))) return
    } finally {
      filePickPendingRef.current = false
    }

    setOutputFileName(baseName)
    fileNameField.onChange?.(baseName)
    onSubmit({ outputFileName: baseName, outputFolderId: currentFolderId })
  }

  // Enter in the name field does what the confirm button does, a save dialog whose only text
  // input needs a mouse trip to commit reads as broken.
  const nameInputProps = useNameInputProps({ onAccept: () => void submit(), canAccept: canSubmit })

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: { xs: '100%', md: dialogWidth } }}>
        <ModalClose />
        <Typography level="h4">{title}</Typography>
        <ScrollableDialogBody sx={{ mt: 1.5, p: 0 }}>
          <Stack spacing={1.5} sx={{ minHeight: 420, minWidth: 0 }}>
            <Typography level="body-sm" textColor="text.secondary">
              {description}
            </Typography>

            {details ?? null}

            {fileNameField ? (
              <FormControl error={conflictIsOtherType}>
                <FormLabel>{fileNameField.label}</FormLabel>
                <Input
                  {...nameInputProps}
                  value={outputFileName}
                  onChange={(event) => {
                    setOutputFileName(event.target.value)
                    fileNameField.onChange?.(event.target.value)
                  }}
                  endDecorator={fileNameField.extension ? (
                    <Typography level="body-sm" textColor="text.tertiary" sx={{ userSelect: 'none' }}>
                      {fileNameField.extension}
                    </Typography>
                  ) : undefined}
                />
                {conflictingFile && conflictIsOtherType && (
                  // The full name, extension included: the hidden-extension display
                  // form would hide exactly the difference being reported.
                  <FieldHelperText>
                    {tr('library.destination.name-taken-by-other-type', { name: conflictingFile.name })}
                  </FieldHelperText>
                )}
                {conflictingFile && !conflictIsOtherType && (
                  <FormHelperText sx={{ color: 'warning.plainColor' }}>
                    {tr('library.destination.replaces', { name: formatLibraryFileName(conflictingFile.name) })}
                  </FormHelperText>
                )}
              </FormControl>
            ) : null}

            <LibraryBreadcrumb
              crumbs={breadcrumb}
              onNavigate={(folderEntryId) => {
                if (folderEntryId && isBridgeFolderId(folderEntryId)) {
                  setCurrentFolderId(null)
                  return
                }
                setCurrentFolderId(folderEntryId)
              }}
            />

            <Stack direction="row" justifyContent="flex-end" spacing={1}>
              <Tooltip title={tr('library.view.list')}>
                <IconButton
                  size="sm"
                  variant={viewMode === 'list' ? 'solid' : 'soft'}
                  color={viewMode === 'list' ? 'primary' : 'neutral'}
                  aria-label={tr('library.view.list')}
                  aria-pressed={viewMode === 'list'}
                  onClick={() => setViewMode('list')}
                >
                  <ViewListRoundedIcon />
                </IconButton>
              </Tooltip>
              <Tooltip title={tr('library.view.icon')}>
                <IconButton
                  size="sm"
                  variant={viewMode === 'icon' ? 'solid' : 'soft'}
                  color={viewMode === 'icon' ? 'primary' : 'neutral'}
                  aria-label={tr('library.view.icon')}
                  aria-pressed={viewMode === 'icon'}
                  onClick={() => setViewMode('icon')}
                >
                  <GridViewRoundedIcon />
                </IconButton>
              </Tooltip>
            </Stack>

            <Sheet
              variant="outlined"
              sx={{ p: 1.25, borderRadius: 'md', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column' }}
            >
              <LibraryBrowser
                folders={childFolders}
                files={destinationFiles}
                viewMode={viewMode}
                sort={DESTINATION_DIALOG_SORT}
                onFolderOpen={(folder) => setCurrentFolderId(folder.id)}
                onFilePick={fileNameField ? (file) => void handleFilePick(file) : undefined}
                isFilePickable={fileNameField ? (file) => replaceBaseNameFor(file) !== null : undefined}
                getFileDisabledReason={fileNameField
                  ? (file) => (replaceBaseNameFor(file) === null
                      ? tr('library.destination.different-file-type', { extension: fileNameField.extension ?? '' })
                      : null)
                  : undefined}
                emptyState={
                  <Box sx={{ flex: 1, minHeight: '100%', display: 'grid', placeItems: 'center' }}>
                    <EmptyState
                      icon={<FolderOpenRoundedIcon />}
                      title={currentFolderId ? tr('library.destination.no-subfolders') : tr('library.destination.no-folders')}
                      description={
                        emptyStateDescription
                          ? emptyStateDescription({ outputFolderId: currentFolderId, rootDestinationLabel })
                          : currentFolderId
                            ? tr('library.destination.choose-this-folder')
                            : tr('library.destination.choose-root', { destination: rootDestinationLabel })
                      }
                    />
                  </Box>
                }
              />
            </Sheet>
          </Stack>
        </ScrollableDialogBody>
        {error && <Typography color="danger" level="body-sm">{error}</Typography>}
        {showFiles && (destinationFilesQuery.isError || conflictQuery.isError) && (
          <Typography color="danger" level="body-sm">{tr('library.destination.files-load-failed')}</Typography>
        )}
        <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button
            loading={submitting}
            disabled={!canSubmit}
            startDecorator={confirmStartDecorator}
            onClick={() => void submit()}
          >
            {confirmActionLabel({ outputFolderId: currentFolderId, rootDestinationLabel })}
          </Button>
        </Stack>
      </ScrollableModalDialog>
    </Modal>
  )
}

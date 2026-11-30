/**
 * Browse, manage and print files stored directly on a Bambu printer.
 *
 * The picker uses the printer's FTPS server (not the local library).
 * Layout mirrors `LibraryBrowser`'s list mode for visual consistency:
 * folders first, then files, single-click navigates / opens an actions
 * menu, ⋮ on each row exposes Print / Rename / Delete.
 *
 * Folder navigation is driven by a normalised printer-absolute path.
 * The toolbar shows breadcrumbs and a Back button; root is `'/'`.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Box, Button, Checkbox, Dropdown, IconButton, ListItemDecorator, Menu, MenuButton, MenuItem,
  ModalClose, Stack, Typography
} from '@mui/joy'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import {
  deleteOperationResponseSchema,
  extractErrorMessage,
  isDirectPrintableFileName,
  startPrinterStorageDeleteJobSchema,
  formatBytes,
  type PrintNozzleOffsetCalibrationMode,
  type PrintOnOffAutoMode,
  type PrintTimelapseStorage,
  type Printer,
  type PrinterStorageList,
  type PrinterTrayMapping
} from '@printstream/shared'
import { apiFetch } from '../lib/apiClient'
import { buildApiUrl } from '../lib/apiUrl'
import { useElementVisibility } from '../hooks/useElementVisibility'
import { useMobileViewport } from './useMobileViewport'
import { splitLibraryFileNameForRename } from '../lib/libraryDisplay'
import { formatDateTime } from '../lib/time'
import { toast } from '../lib/toast'
import { BackAwareModal as Modal } from './BackAwareModal'
import { DialogSection } from './DialogSection'
import { usePromptDialog } from './PromptDialogProvider'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { SquareMediaFrame } from './SquareMediaFrame'
import { StoragePrintModal } from './StoragePrintModal'
import { ListSkeleton } from '../components/ListSkeleton'
import { ProgressBar } from './ProgressBar'
import { DirectorySelectionButton } from './DirectoryToolbar'
import { useTr } from '../localization/i18n'

/** Three-dot vertical glyph. Inlined here to avoid importing back into the pages layer. */
function MoreVertIcon() {
  return (
    <Box
      component="svg"
      viewBox="0 0 24 24"
      aria-hidden
      sx={{ width: '1.1em', height: '1.1em', fill: 'currentColor' }}
    >
      <path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
    </Box>
  )
}

function joinPath(parent: string, name: string): string {
  if (parent === '/' || parent === '') return `/${name}`
  return `${parent.replace(/\/+$/, '')}/${name}`
}

function parentPath(p: string): string {
  if (p === '/' || p === '') return '/'
  const idx = p.lastIndexOf('/')
  return idx <= 0 ? '/' : p.slice(0, idx)
}

interface Props {
  printer: Printer
  onClose: () => void
  /** Optional starting directory. Defaults to `/`. */
  initialPath?: string
  /**
   * Optional file-name filter. When set, only matching files are shown.
   * Folders are always shown so the user can keep navigating.
   */
  acceptExtensions?: RegExp
  /** Override the dialog title (defaults to `<printerName> files`). */
  title?: string
  /** Optional descriptive subtitle below the title. */
  description?: string
  /**
   * When false, files cannot be printed from this dialog (used by the
   * Timelapses browser, which is just for inspection/cleanup).
   */
  allowPrint?: boolean
  /**
    * When false, the Upload button is hidden. Defaults to true. The file is
    * uploaded directly to the current printer-storage folder.
    */
    allowUpload?: boolean
    /**
    * Optional media preview mode for flat file browsers.
    */
  previewKind?: 'model' | 'timelapse'
  /** When true, expose a Download action for files. */
  allowDownload?: boolean
  /** When false, hide rename/delete/select actions. */
  allowManage?: boolean
  /**
   * When true, render a flat recursive listing of files only, no path
   * bar, no folder navigation, no folder rows. Used by the Models
   * browser to mirror what Bambu Studio / Handy show: a single list of
   * sliced files regardless of where they live on the SD card.
   */
  flat?: boolean
}

export function PrinterStorageModal({
  printer,
  onClose,
  initialPath = '/',
  acceptExtensions,
  title,
  description,
  allowPrint = true,
  allowUpload = true,
  previewKind,
  allowDownload = false,
  allowManage = true,
  flat = false
}: Props) {
  const printerId = printer.id
  const printerName = printer.name
  const { tr } = useTr()
  const { confirm, promptText } = usePromptDialog()
  const [path, setPath] = useState(initialPath)
  const [printTarget, setPrintTarget] = useState<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedEntryPaths, setSelectedEntryPaths] = useState<string[]>([])
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const isMobileViewport = useMobileViewport()
  const queryClient = useQueryClient()

  const listQuery = useQuery({
    queryKey: ['printer-storage', printerId, path, flat],
    queryFn: ({ signal }) =>
      apiFetch<PrinterStorageList>(
        `/api/printers/${printerId}/storage?path=${encodeURIComponent(path)}${flat ? '&recursive=1' : ''}`,
        { signal }
      )
  })

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['printer-storage', printerId] })

  const startDeleteJob = useMutation({
    mutationFn: async (entries: Array<{ path: string; type: 'file' | 'directory' }>) => {
      const payload = startPrinterStorageDeleteJobSchema.parse({ entries })
      const response = await apiFetch(`/api/printers/${printerId}/storage/delete-jobs`, {
        method: 'POST',
        body: payload
      })
      return deleteOperationResponseSchema.parse(response)
    },
    onSuccess: async () => {
      setSelectedEntryPaths([])
      setSelectionMode(false)
      await queryClient.invalidateQueries({ queryKey: ['delete-operations'] })
    },
    onError: (error: Error) => {
      toast.error(error.message || tr('printer.storage.delete-job-failed'))
    }
  })

  const renameMutation = useMutation({
    mutationFn: ({ from, to }: { from: string; to: string }) =>
      apiFetch<void>(`/api/printers/${printerId}/storage/rename`, {
        method: 'POST',
        body: { from, to }
      }),
    onSuccess: invalidate
  })

  const printMutation = useMutation({
    mutationFn: (args: {
      filePath: string
      plate: number
      bedLevel: PrintOnOffAutoMode
      vibrationCompensation: boolean
      flowCalibration: PrintOnOffAutoMode
      timelapse: boolean
      timelapseStorage: PrintTimelapseStorage
      externalFilamentChangeAssist: boolean
      nozzleOffsetCalibration: PrintNozzleOffsetCalibrationMode
      amsMapping?: PrinterTrayMapping[]
      allowIncompatibleFilament: boolean
      allowPrinterModelMismatch: boolean
      allowFilamentTrackSwitchMismatch: boolean
      allowInsufficientFilament: boolean
      allowBlacklistedFilament: boolean
      /** Whole plate objects (`objects[].id`) to exclude, when any were deselected. */
      skipObjects?: number[]
      /** Individual placements to exclude, by instance `identify_id`. */
      skipInstances?: number[]
    }) =>
      apiFetch<{ path: string }>(`/api/printers/${printerId}/storage/print`, {
        method: 'POST',
        body: {
          path: args.filePath,
          plate: args.plate,
          useAms: true,
          bedLevel: args.bedLevel,
          vibrationCompensation: args.vibrationCompensation,
          timelapse: args.timelapse,
          timelapseStorage: args.timelapseStorage,
          externalFilamentChangeAssist: args.externalFilamentChangeAssist,
          flowCalibration: args.flowCalibration,
          filamentDynamicsCalibration: false,
          nozzleOffsetCalibration: args.nozzleOffsetCalibration,
          amsMapping: args.amsMapping,
          allowIncompatibleFilament: args.allowIncompatibleFilament,
          allowPrinterModelMismatch: args.allowPrinterModelMismatch,
          allowFilamentTrackSwitchMismatch: args.allowFilamentTrackSwitchMismatch,
          allowInsufficientFilament: args.allowInsufficientFilament,
          allowBlacklistedFilament: args.allowBlacklistedFilament,
          ...(args.skipObjects && args.skipObjects.length > 0 ? { skipObjects: args.skipObjects } : {}),
          ...(args.skipInstances && args.skipInstances.length > 0 ? { skipInstances: args.skipInstances } : {})
        }
      }),
    onSuccess: () => {
      setPrintTarget(null)
      onClose()
    }
  })

  const uploadMutation = useMutation({
    mutationFn: (file: File) =>
      new Promise<{ path: string }>((resolve, reject) => {
        const form = new FormData()
        form.append('file', file)
        const xhr = new XMLHttpRequest()
        xhr.open('POST', buildApiUrl(`/api/printers/${printerId}/storage/upload?path=${encodeURIComponent(path)}`))
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) setUploadProgress(event.loaded / event.total)
        }
        xhr.onload = () => {
          setUploadProgress(null)
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              resolve(JSON.parse(xhr.responseText))
            } catch {
              resolve({ path })
            }
            return
          }
          let payload: unknown = xhr.responseText
          try { payload = JSON.parse(xhr.responseText) } catch { /* keep text */ }
          reject(new Error(extractErrorMessage(payload, tr('printer.storage.upload-failed-status', { status: xhr.status }))))
        }
        xhr.onerror = () => {
          setUploadProgress(null)
          reject(new Error(tr('printer.storage.upload-failed')))
        }
        setUploadProgress(0)
        xhr.send(form)
      }),
    onSuccess: async () => {
      toast.success(tr('printer.storage.uploaded'))
      await invalidate()
    },
    onError: (error: Error) => {
      toast.error(error.message || tr('printer.storage.upload-failed'))
    }
  })

  // Apply caller-provided extension filter to files only: folders are
  // kept so the user can drill in further (e.g. into `/cache/`). In
  // flat mode all entries are files anyway, but we drop any stray
  // directory entries defensively and apply the filter.
  const visibleEntries = useMemo(() => {
    let list = listQuery.data?.entries ?? []
    if (flat) list = list.filter((entry) => entry.type === 'file')
    if (acceptExtensions) {
      list = list.filter(
        (entry) => (!flat && entry.type === 'directory') || acceptExtensions.test(entry.name)
      )
    }
    return list
  }, [acceptExtensions, flat, listQuery.data?.entries])
  const selectableEntries = useMemo(
    () => visibleEntries.filter((entry) => entry.type === 'file'),
    [visibleEntries]
  )
  const selectedVisibleEntryPaths = selectedEntryPaths.filter((entryPath) =>
    selectableEntries.some((entry) => (entry.path ?? joinPath(path, entry.name)) === entryPath)
  )
  const isRoot = path === '/'

  useEffect(() => {
    setSelectedEntryPaths((current) => {
      const next = current.filter((entryPath) =>
        selectableEntries.some((entry) => (entry.path ?? joinPath(path, entry.name)) === entryPath)
      )
      return next.length === current.length ? current : next
    })
  }, [path, selectableEntries])

  useEffect(() => {
    setSelectionMode(false)
    setSelectedEntryPaths([])
  }, [path])

  const toggleSelectedEntry = (entryPath: string) => {
    setSelectedEntryPaths((current) => current.includes(entryPath)
      ? current.filter((value) => value !== entryPath)
      : [...current, entryPath])
  }

  const toggleAllVisibleEntries = () => {
    setSelectedEntryPaths((current) => (
      current.length === selectableEntries.length
        ? []
        : selectableEntries.map((entry) => entry.path ?? joinPath(path, entry.name))
    ))
  }

  const deleteSelectedEntries = async () => {
    if (selectedVisibleEntryPaths.length === 0) return
    const confirmed = await confirm({
      title: tr('printer.storage.delete-selected-title'),
      description: selectedVisibleEntryPaths.length === 1
        ? tr('printer.storage.delete-file-description', { name: selectedVisibleEntryPaths[0]?.split('/').pop() ?? '' })
        : tr('printer.storage.delete-selected-description', { count: selectedVisibleEntryPaths.length }),
      confirmLabel: tr('printer.storage.delete-files'),
      color: 'danger'
    })
    if (!confirmed) return
    await startDeleteJob.mutateAsync(selectedVisibleEntryPaths.map((entryPath) => ({ path: entryPath, type: 'file' as const })))
  }

  return (
    <>
      <Modal open onClose={onClose}>
        <ScrollableModalDialog sx={{ width: { xs: '100%', sm: 720 } }}>
        <ModalClose />
        <Typography level="h4">{title ?? tr('printer.storage.title', { name: printerName })}</Typography>
        <Typography level="body-sm" textColor="text.tertiary" sx={{ mb: 1 }}>
          {description ?? tr('printer.storage.description')}
        </Typography>

        <ScrollableDialogBody sx={{ p: 0 }}>
          <Stack spacing={2}>
            {!flat && (
              <DialogSection title={tr('printer.storage.location')}>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Button
                    size="sm"
                    variant="plain"
                    disabled={isRoot}
                    onClick={() => setPath(parentPath(path))}
                  >
                    {tr('printer.storage.back')}
                  </Button>
                  <Box
                    component="input"
                    value={path}
                    onChange={(e) => setPath((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') invalidate()
                    }}
                    spellCheck={false}
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      px: 1,
                      py: 0.5,
                      fontFamily: 'monospace',
                      fontSize: '0.85rem',
                      color: 'var(--joy-palette-text-primary)',
                      backgroundColor: 'var(--joy-palette-background-surface)',
                      border: '1px solid var(--joy-palette-neutral-700)',
                      borderRadius: 'sm'
                    }}
                  />
                </Stack>
              </DialogSection>
            )}

            <DialogSection title={tr('printer.storage.files')}>
              <Stack spacing={1}>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap', rowGap: 1 }}>
                  {flat && <Box sx={{ flex: 1 }} />}
                  {allowManage && selectionMode ? (
                    <>
                      <DirectorySelectionButton
                        selection={{
                          active: true,
                          checked: selectedVisibleEntryPaths.length === selectableEntries.length,
                          indeterminate: selectedVisibleEntryPaths.length > 0 && selectedVisibleEntryPaths.length < selectableEntries.length,
                          disabled: selectableEntries.length === 0 || startDeleteJob.isPending,
                          onActivate: () => setSelectionMode(true),
                          onChange: () => toggleAllVisibleEntries(),
                          ariaLabel: selectedVisibleEntryPaths.length === selectableEntries.length
                            ? tr('printer.storage.clear-all')
                            : tr('printer.storage.select-all')
                        }}
                        iconOnly={isMobileViewport}
                      />
                      <Button
                        size="sm"
                        variant="plain"
                        onClick={() => {
                          setSelectionMode(false)
                          setSelectedEntryPaths([])
                        }}
                        disabled={startDeleteJob.isPending}
                      >
                        {tr('common.cancel')}
                      </Button>
                      <Button
                        size="sm"
                        color="danger"
                        variant="soft"
                        startDecorator={<DeleteRoundedIcon />}
                        disabled={selectedVisibleEntryPaths.length === 0}
                        loading={startDeleteJob.isPending}
                        onClick={() => void deleteSelectedEntries()}
                      >
                        {selectedVisibleEntryPaths.length > 0
                          ? tr('printer.storage.delete-selected-count', { count: selectedVisibleEntryPaths.length })
                          : tr('printer.storage.delete-selected')}
                      </Button>
                    </>
                  ) : allowManage && selectableEntries.length > 0 ? (
                    <DirectorySelectionButton
                      selection={{
                        active: false,
                        checked: false,
                        disabled: startDeleteJob.isPending,
                        onActivate: () => setSelectionMode(true),
                        onChange: () => undefined,
                        ariaLabel: tr('printer.storage.select-files')
                      }}
                      iconOnly={isMobileViewport}
                    />
                  ) : null}
                  {allowUpload && (
                    <>
                      <Button
                        size="sm"
                        variant="soft"
                        color="primary"
                        loading={uploadMutation.isPending}
                        disabled={startDeleteJob.isPending}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {tr('printer.storage.upload')}
                      </Button>
                      <Box
                        component="input"
                        type="file"
                        ref={fileInputRef}
                        sx={{ display: 'none' }}
                        onChange={(event) => {
                          const target = event.target as HTMLInputElement
                          const file = target.files?.[0]
                          target.value = ''
                          if (file) uploadMutation.mutate(file)
                        }}
                      />
                    </>
                  )}
                </Stack>
                {uploadProgress != null && (
                  <Stack spacing={0.5}>
                    <ProgressBar
                      value={uploadProgress > 0 ? Math.round(uploadProgress * 100) : null}
                    />
                    <Typography level="body-xs" textColor="text.tertiary">
                      {tr('printer.storage.uploading-percent', { percent: Math.round(uploadProgress * 100) })}
                    </Typography>
                  </Stack>
                )}

                {listQuery.isLoading && (
                  <ListSkeleton rows={2} />
                )}
                {listQuery.isError && (
                  <Typography level="body-sm" color="danger">
                    {(listQuery.error as Error).message}
                  </Typography>
                )}
                {!listQuery.isLoading && !listQuery.isError && visibleEntries.length === 0 && (
                  <Typography level="body-sm" textColor="text.tertiary">
                    {acceptExtensions ? tr('printer.storage.no-matching-files') : tr('printer.storage.folder-empty')}
                  </Typography>
                )}

                <Stack spacing={1}>
                  {visibleEntries.map((entry) => {
                // In recursive (flat) mode the server provides an absolute
                // path on each entry; otherwise we synthesize it from the
                // current directory + entry name.
                const entryPath = entry.path ?? joinPath(path, entry.name)
                const isDir = entry.type === 'directory'
                const isPrintable =
                  !isDir && allowPrint && isDirectPrintableFileName(entry.name)
                const onPrimary = isDir
                  ? () => setPath(entryPath)
                  : selectionMode
                    ? () => toggleSelectedEntry(entryPath)
                  : isPrintable
                    ? () => setPrintTarget(entryPath)
                    : undefined
                    return (
                      <StorageRow
                        key={entryPath}
                        name={entry.name}
                        isDir={isDir}
                        isPrintable={isPrintable}
                        showInlineDownload={previewKind === 'timelapse'}
                        previewUrl={!isDir && (previewKind === 'model' || previewKind === 'timelapse')
                          ? buildApiUrl(`/api/printers/${printerId}/storage/thumbnail?path=${encodeURIComponent(entryPath)}`)
                          : null}
                        downloadUrl={!isDir && allowDownload
                          ? buildApiUrl(`/api/printers/${printerId}/storage/download?path=${encodeURIComponent(entryPath)}`)
                          : null}
                        meta={
                          isDir
                            ? tr('printer.storage.folder')
                            : `${formatBytes(entry.sizeBytes)}${entry.modifiedAt ? ` · ${formatDateTime(entry.modifiedAt)}` : ''}`
                        }
                        onPrimary={onPrimary}
                        onPrint={isPrintable ? () => setPrintTarget(entryPath) : undefined}
                        onRename={allowManage ? async () => {
                          const next = await promptText({
                            title: isDir ? tr('printer.storage.rename-folder') : tr('printer.storage.rename-file'),
                            description: tr('printer.storage.rename-description', { name: entry.name }),
                            label: tr('printer.storage.name'),
                            initialValue: entry.name,
                            // Files: pre-select only the basename so the extension survives an overtype.
                            initialSelection: isDir
                              ? undefined
                              : { start: 0, end: splitLibraryFileNameForRename(entry.name).baseName.length },
                            placeholder: entry.name,
                            confirmLabel: tr('common.rename'),
                            normalizeValue: (value) => value.trim(),
                            validateValue: (value) => {
                              if (!value) return tr('printer.storage.enter-name')
                              if (value === entry.name) return tr('printer.storage.enter-different-name')
                              return null
                            }
                          })
                          if (!next) return
                          renameMutation.mutate({ from: entryPath, to: joinPath(path, next) })
                        } : undefined}
                        onDelete={allowManage ? async () => {
                          const confirmed = await confirm({
                            title: isDir ? tr('printer.storage.delete-folder-title') : tr('printer.storage.delete-file-title'),
                            description: isDir
                              ? tr('printer.storage.delete-folder-description', { name: entry.name })
                              : tr('printer.storage.delete-file-description', { name: entry.name }),
                            confirmLabel: isDir ? tr('printer.storage.delete-folder') : tr('printer.storage.delete-file'),
                            color: 'danger'
                          })
                          if (!confirmed) return
                          void startDeleteJob.mutateAsync([{ path: entryPath, type: entry.type }])
                        } : undefined}
                        selectable={allowManage && selectionMode && !isDir}
                        selected={selectedEntryPaths.includes(entryPath)}
                        onSelectionToggle={allowManage && selectionMode && !isDir ? () => toggleSelectedEntry(entryPath) : undefined}
                        actionsDisabled={startDeleteJob.isPending}
                      />
                    )
                  })}
                </Stack>
              </Stack>
            </DialogSection>
          </Stack>
        </ScrollableDialogBody>

        <Stack direction="row" justifyContent="flex-end" sx={{ pt: 1 }}>
          <Button variant="plain" onClick={onClose}>{tr('common.close')}</Button>
        </Stack>
        </ScrollableModalDialog>
      </Modal>
      {printTarget && (
        <StoragePrintModal
          printer={printer}
          filePath={printTarget}
          submitting={printMutation.isPending}
          error={printMutation.error ? (printMutation.error as Error).message : null}
          onCancel={() => {
            printMutation.reset()
            setPrintTarget(null)
          }}
          onSubmit={(opts) =>
            printMutation.mutate({ filePath: printTarget, ...opts })
          }
        />
      )}
    </>
  )
}

function StorageRow({
  name,
  isDir,
  isPrintable,
  showInlineDownload,
  previewUrl,
  downloadUrl,
  meta,
  onPrimary,
  onPrint,
  onRename,
  onDelete,
  selectable = false,
  selected = false,
  onSelectionToggle,
  actionsDisabled = false
}: {
  name: string
  isDir: boolean
  isPrintable: boolean
  showInlineDownload: boolean
  previewUrl: string | null
  downloadUrl: string | null
  meta: string
  onPrimary?: () => void
  onPrint?: () => void
  onRename?: () => void
  onDelete?: () => void
  selectable?: boolean
  selected?: boolean
  onSelectionToggle?: () => void
  actionsDisabled?: boolean
}) {
  const { tr } = useTr()
  const interactive = Boolean(onPrimary)
  const hasMenuActions = Boolean(downloadUrl || onRename || onDelete)
  const rowRef = useRef<HTMLDivElement | null>(null)
  const rowVisible = useElementVisibility(rowRef, Boolean(previewUrl), 0.05)
  const [previewActivated, setPreviewActivated] = useState(false)

  useEffect(() => {
    if (!rowVisible) return
    setPreviewActivated(true)
  }, [rowVisible])

  return (
    <Box
      ref={rowRef}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        p: 1,
        borderRadius: 'sm',
        border: '1px solid var(--joy-palette-neutral-700)',
        backgroundColor: 'var(--joy-palette-background-surface)',
        '&:hover': interactive ? { borderColor: 'var(--joy-palette-primary-500)' } : undefined
      }}
    >
      {selectable && onSelectionToggle && (
        <Checkbox
          checked={selected}
          onClick={(event) => event.stopPropagation()}
          onChange={() => onSelectionToggle()}
          slotProps={{ input: { 'aria-label': tr('printer.storage.select-entry', { name }) } }}
        />
      )}
      <Box
        onClick={onPrimary}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        onKeyDown={(event) => {
          if (!interactive) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onPrimary?.()
          }
        }}
        sx={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          cursor: interactive ? 'pointer' : 'default'
        }}
      >
        <SquareMediaFrame
          sx={{ width: 48, minWidth: 48 }}
          contentSx={{
            backgroundColor: isDir
              ? 'var(--joy-palette-primary-900)'
              : 'var(--joy-palette-neutral-800)',
            borderColor: isDir ? 'var(--joy-palette-primary-700)' : 'var(--joy-palette-neutral-700)'
          }}
        >
          <StoragePreview
            name={name}
            isDir={isDir}
            isPrintable={isPrintable}
            previewUrl={previewActivated ? previewUrl : null}
          />
        </SquareMediaFrame>
        <Stack sx={{ flex: 1, minWidth: 0 }} spacing={0.25}>
          <Typography level="title-sm" noWrap>{name}</Typography>
          <Typography level="body-xs" textColor="text.tertiary" noWrap>{meta}</Typography>
        </Stack>
      </Box>
      {showInlineDownload && downloadUrl && (
        <Button
          size="sm"
          variant="soft"
          component="a"
          href={downloadUrl}
          download={name}
          startDecorator={<DownloadRoundedIcon />}
        >
          {tr('printer.storage.download')}
        </Button>
      )}
      {isPrintable && onPrint && (
        <Button size="sm" variant="soft" onClick={onPrint} startDecorator={<PrintRoundedIcon />} disabled={actionsDisabled}>{tr('printer.storage.print')}</Button>
      )}
      {hasMenuActions && (
        <Dropdown>
          <MenuButton
            slots={{ root: IconButton }}
            slotProps={{ root: { size: 'sm', variant: 'plain', color: 'neutral', 'aria-label': tr('printer.storage.entry-actions', { name }), disabled: actionsDisabled } }}
          >
            <MoreVertIcon />
          </MenuButton>
          <Menu placement="left-start" sx={{ zIndex: (theme) => theme.zIndex.tooltip }}>
            {downloadUrl && (
              <MenuItem component="a" href={downloadUrl} download={name}>
                <ListItemDecorator><DownloadRoundedIcon /></ListItemDecorator>
                {tr('printer.storage.download')}
              </MenuItem>
            )}
            {onRename && (
              <MenuItem onClick={onRename}>
                <ListItemDecorator><EditRoundedIcon /></ListItemDecorator>
                {tr('common.rename')}
              </MenuItem>
            )}
            {onDelete && (
              <MenuItem color="danger" onClick={onDelete}>
                <ListItemDecorator><DeleteRoundedIcon /></ListItemDecorator>
                {tr('common.delete')}
              </MenuItem>
            )}
          </Menu>
        </Dropdown>
      )}
    </Box>
  )
}

function StoragePreview({
  name,
  isDir,
  isPrintable,
  previewUrl
}: {
  name: string
  isDir: boolean
  isPrintable: boolean
  previewUrl: string | null
}) {
  const [failed, setFailed] = useState(false)
  const { tr } = useTr()

  if (!isDir && previewUrl && !failed) {
    return (
      <Box
        component="img"
        src={previewUrl}
        alt={tr('printer.storage.preview-alt', { name })}
        loading="lazy"
        onError={() => setFailed(true)}
        sx={{ width: '100%', height: '100%', objectFit: 'cover' }}
      />
    )
  }

  return <Typography level="h4">{isDir ? '📁' : isPrintable ? '🧊' : '📄'}</Typography>
}

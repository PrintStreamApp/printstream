/**
 * Library top-level view: browse folders/files, upload, rename/move/recycle,
 * file versions, and the in-view 3D preview overlay. It hosts the shared
 * slice/print dialog stack defined in `components/library/`: `SliceFileModal`,
 * `SliceThenPrintModal`, `SliceResultModal`, `PrintModal`, and the
 * `SliceSettingsPanel`/`SliceSettingsController` (the latter also drives the
 * model studio's borrowed slice config).
 */
import { useTagFilter } from '../hooks/useTagFilter'
import { useTagAssignment } from '../hooks/useTagAssignment'
import LabelIcon from '@mui/icons-material/LabelOutlined'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import {
  Alert, Badge, Box, Button, CircularProgress, Dropdown, IconButton,
  ListItemDecorator, Menu, MenuButton, MenuItem, Sheet, Stack, Tooltip, Typography
} from '@mui/joy'
import { ActionMenuButton } from '../components/ActionMenuButton'
import { usePluginSlots } from '../plugin/usePluginSlots'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import CreateNewFolderRoundedIcon from '@mui/icons-material/CreateNewFolderRounded'
import FolderCopyRoundedIcon from '@mui/icons-material/FolderCopyRounded'
import DriveFolderUploadRoundedIcon from '@mui/icons-material/DriveFolderUploadRounded'
import FileUploadRoundedIcon from '@mui/icons-material/FileUploadRounded'
import DriveFileMoveRoundedIcon from '@mui/icons-material/DriveFileMoveRounded'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import DesignServicesRoundedIcon from '@mui/icons-material/DesignServicesRounded'
import RestoreFromTrashRoundedIcon from '@mui/icons-material/RestoreFromTrashRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import StarRoundedIcon from '@mui/icons-material/StarRounded'
import StarBorderRoundedIcon from '@mui/icons-material/StarBorderRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  LibraryBrowseResponse,
  LibraryFile,
  LibraryFileVersion,
  LibraryFolder,
  LibraryRecycleBinResponse,
  SlicingCapabilities,
  SlicingJobResponse,
  Permission,
  Printer,
} from '@printstream/shared'
import {
  LIBRARY_DOWNLOAD_PERMISSION,
  LIBRARY_MANAGE_PERMISSION,
  LIBRARY_UPLOAD_PERMISSION,
  LIBRARY_VIEW_PERMISSION,
  PRINTERS_VIEW_PERMISSION,
  PRINTS_DISPATCH_PERMISSION,
  STAGED_IMPORT_FORMATS,
  importFormatExtensions,
  isDirectPrintableFileName
} from '@printstream/shared'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/apiClient'
import { prefetchSlicingPresets } from '../lib/slicingPresetsQuery'
import { refreshSlicingJobs, seedSlicingJob } from '../lib/slicingJobsCache'
import { abandonCancelledSliceJob } from '../lib/sliceJobSubmission'
import {
  browserSliceResultIdentity,
  canReuseBrowserSliceResult,
  type BrowserSliceResultIdentity
} from '../lib/browserSliceResultCache'
import { currentSlicingPresetRevision } from '../lib/slicingPresetRevision'
import { buildApiUrl } from '../lib/apiUrl'
import { invalidateLibraryQueries } from '../lib/libraryQueryInvalidation'
import { useAuthBootstrapQuery } from '../lib/authQuery'
import { useLocalStorageState } from '../hooks/useLocalStorageState'
import { EmptyState } from '../components/EmptyState'
import { BulkSelectionActions } from '../components/BulkSelectionActions'
import { LibraryBreadcrumb } from '../components/LibraryBreadcrumb'
import { LibraryRecycleBinModal } from '../components/LibraryRecycleBinModal'
import { CreateFolderModal, MoveFolderModal, RenameFolderModal } from '../components/library/LibraryFolderDialogs'
import { RenameFileModal } from '../components/library/RenameFileModal'
import { MoveFileModal, MoveFilesModal } from '../components/library/MoveFilesDialog'
import { FileHistoryDialog } from '../components/library/FileHistoryDialog'
import { NoConnectedBridgesEmptyState } from '../components/NoConnectedBridgesEmptyState'
import { usePromptDialog } from '../components/PromptDialogProvider'
import { DirectoryPrimaryToolbar } from '../components/DirectoryToolbar'
import { SearchScopeToggle } from '../components/library/SearchScopeToggle'
import {
  LIBRARY_DRAG_MIME,
  LibraryBrowser,
  type LibraryDragItem,
  type LibrarySort,
  type LibraryViewMode
} from '../components/LibraryBrowser'
import { PluginSlot } from '../plugin/PluginSlot'
import { formatLibraryFileName } from '../lib/libraryDisplay'
import { parseLibraryDragItem } from '../lib/libraryDragItem'
import { isPreviewFirstLibraryFile, isUnslicedThreeMfFile } from '../lib/libraryFileTags'
import { libraryGroupOptions, type LibraryGroupBy } from '../lib/libraryDirectory'
import { getMeshThumbnailProvider } from '../lib/modelThumbnailRegistry'
import { buildLibraryBreadcrumb, buildLibraryFavoritesRoute, buildLibraryFolderRoute, fromBridgeFolderId, isBridgeFolderId, isLibraryFavoritesPath, toBridgeFolderId } from '../lib/libraryNavigation'
import { buildWorkspacePath } from '../lib/workspaceRoute'
import { enqueueLibraryUploads, type LibraryUploadDestination } from '../lib/libraryUploadQueue'
import {
  collectUploadTreeFromDataTransfer,
  collectUploadTreeFromFileList,
  type LibraryUploadTreeItem
} from '../lib/libraryUploadTree'
import { useRuntimePolicy } from '../lib/runtimePolicy'
import { toast } from '../lib/toast'
import { useControlledMenuClickAway } from '../hooks/useControlledMenuClickAway'
import { libraryFacetsEmpty, useLibraryFilters } from '../hooks/useLibraryFilters'
import { LibraryMetadataFilters } from '../components/library/LibraryMetadataFilters'
import { PaginatedLibraryBrowser } from '../components/library/PaginatedLibraryBrowser'
import { useLibrarySelection } from '../hooks/useLibrarySelection'
import {
  buildCreateSlicingJobBody,
  LIBRARY_PAGE_SIZE_OPTIONS,
  librarySortOptions,
  parseLibraryGroup,
  parseLibrarySort,
  parseLibraryViewMode,
  publicDemoLibraryUploadNotice,
  toHistoryPrintFile,
  type SliceFileSubmitAction,
  type SliceFileSubmitInput
} from '../lib/libraryViewHelpers'
import { PrintModal } from '../components/library/PrintModal'
import { useTr } from '../localization/i18n'
import { FittedPageHeader, type FittedPageHeaderFit } from '../components/FittedPageHeader'
import { SliceFileModal } from '../components/library/SliceFileModal'
import { SliceResultModal, SliceThenPrintModal } from '../components/library/SliceThenPrintModal'
import { ListSkeleton } from '../components/ListSkeleton'
import { libraryGroupKey, librarySortKey, libraryViewModeKey } from '../lib/storageKeys'
import { fileInputAccept } from '../lib/fileInputAccept'

/**
 * What the library's file picker offers: every staged-import format, plus G-code.
 *
 * G-code is the one addition, and it is not importable geometry -- it is a finished toolpath the
 * library stores for direct printing, so it belongs to this axis and not to the import catalogue.
 * Everything else derives, because a picker listing fewer extensions than the server accepts is a
 * file the user cannot select and has no way to learn is supported. Note the DROP zone below has no
 * filter at all, so before this the two routes into the library already disagreed.
 */
// MTL is a companion resource rather than an importable model, but it must be uploadable beside an
// OBJ so a later library-backed editor import can resolve the OBJ's `mtllib` reference.
const LIBRARY_UPLOAD_ACCEPT = fileInputAccept(['.gcode', '.mtl', ...importFormatExtensions(STAGED_IMPORT_FORMATS)])

type LibraryContextMenuState =
  | { kind: 'file'; file: LibraryFile; x: number; y: number }
  | { kind: 'folder'; folder: LibraryFolder; x: number; y: number }

type LibraryPrintTarget = {
  file: LibraryFile
  versionId: string | null
  defaultPlate?: number
}

type SliceThenPrintTarget = {
  sourceFile: LibraryFile
  jobId: string
  /**
   * Whether abandoning (Cancel) the print should also close the slice dialog
   * mounted beneath it. True for the slim "prepare for print" flow, where that
   * dialog is just an earlier step; false for the editor flow, where Cancel (and
   * finishing a print) returns to the still-open 3D editor rather than closing it.
   * Unset for the slice-results target, which reuses this shape.
   */
  closeConfigOnDismiss?: boolean
}

type SliceResultTarget = SliceThenPrintTarget & {
  requestIdentity: BrowserSliceResultIdentity
}

/**
 * Library file list with upload, delete, “Send to printer” and a
 * folder tree. Per-row actions are extensible via the
 * `library.fileActions` plugin slot. Folders are pure metadata
 * grouping: the on-disk layout under `LIBRARY_DIR` stays flat.
 */
export function LibraryView() {
  const { tr } = useTr()
  const createSlots = usePluginSlots('library.create')
  const { confirm } = usePromptDialog()
  const navigate = useNavigate()
  const location = useLocation()
  const { demoMode } = useRuntimePolicy()
  const { workspaceSlug, folderId: currentFolderIdParam } = useParams<{ workspaceSlug: string; folderId?: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const queryClient = useQueryClient()
  const { openTags, tagDialog } = useTagAssignment('file')
  const authBootstrapQuery = useAuthBootstrapQuery()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const externalDragDepthRef = useRef(0)
  const [externalDropActive, setExternalDropActive] = useState(false)
  const contextMenuAnchorRef = useRef<HTMLDivElement | null>(null)
  const [printTarget, setPrintTarget] = useState<LibraryPrintTarget | null>(null)
  const [previewFileId, setPreviewFileId] = useState<string | null>(null)
  // The list already owns the selected file's classification. Passing it to the preview prevents
  // the dialog shell from waiting on a second request before it knows which chrome to reserve.
  const [previewFile, setPreviewFile] = useState<LibraryFile | null>(null)
  // When set, the 3D preview overlay shows this archived version (read-only,
  // via the versioned resource routes) instead of the file's current content.
  const [previewVersion, setPreviewVersion] = useState<LibraryFileVersion | null>(null)
  const [sliceTarget, setSliceTarget] = useState<LibraryFile | null>(null)
  // True when the open editor is a brand-new project (backed by a hidden scaffold), so the
  // editor saves via "Save as new" (prompting for name + destination) rather than overwriting
  // the throwaway scaffold. Set from the scaffold flow's `onDiscard` presence.
  const [sliceTargetIsNewProject, setSliceTargetIsNewProject] = useState(false)
  const [initialImportFileId, setInitialImportFileId] = useState<string | undefined>()
  // How the slice/editor dialog was opened: 'library' (the Edit action, slice/save
  // focused) or 'print' (the Print action, slice-then-print focused, matching the
  // PrintersView print dialog's 3MF flow).
  const [sliceFlow, setSliceFlow] = useState<'library' | 'print'>('library')
  // When set, the slice dialog targets this archived version of sliceTarget.
  const [sliceVersionId, setSliceVersionId] = useState<string | null>(null)
  const [sliceThenPrintTarget, setSliceThenPrintTarget] = useState<SliceThenPrintTarget | null>(null)
  const [sliceResultTarget, setSliceResultTarget] = useState<SliceResultTarget | null>(null)
  // A completed editor slice remains server-owned but can be reopened synchronously while this
  // editor session lives. A ref is sufficient: retaining or disposing it does not render UI.
  const cachedSliceResultRef = useRef<SliceResultTarget | null>(null)
  const [historyTarget, setHistoryTarget] = useState<LibraryFile | null>(null)
  const [renameTarget, setRenameTarget] = useState<LibraryFile | null>(null)
  const [moveTarget, setMoveTarget] = useState<LibraryFile | null>(null)
  const [renameFolderTarget, setRenameFolderTarget] = useState<LibraryFolder | null>(null)
  const [moveFolderTarget, setMoveFolderTarget] = useState<LibraryFolder | null>(null)
  const [contextMenu, setContextMenu] = useState<LibraryContextMenuState | null>(null)
  const [contextMenuAnchorEl, setContextMenuAnchorEl] = useState<HTMLDivElement | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [recycleBinOpen, setRecycleBinOpen] = useState(false)
  const [dragMoveError, setDragMoveError] = useState<string | null>(null)
  const [draggedLibraryItem, setDraggedLibraryItem] = useState<LibraryDragItem | null>(null)
  const [viewMode, setViewMode] = useLocalStorageState<LibraryViewMode>(
    libraryViewModeKey,
    'list',
    parseLibraryViewMode,
    String
  )
  const currentFolderId = currentFolderIdParam ?? null
  const requestedBridgeId = searchParams.get('bridge')?.trim() || null

  const grantedPermissions = useMemo(
    () => new Set(authBootstrapQuery.data?.permissions ?? []),
    [authBootstrapQuery.data?.permissions]
  )
  const authEnabled = authBootstrapQuery.data?.authEnabled ?? false
  const canOpenBridgesSettings = authBootstrapQuery.data?.capabilities.canManageSettings ?? false
  const showNoConnectedBridgesPlaceholder = authBootstrapQuery.isSuccess
    && authBootstrapQuery.data?.workspace != null
    && !authBootstrapQuery.data.workspaceHasConnectedBridges
  const hasPermission = (permission: Permission) => !authEnabled || grantedPermissions.has(permission)
  const canViewLibrary = hasPermission(LIBRARY_VIEW_PERMISSION)
  const canUploadLibrary = hasPermission(LIBRARY_UPLOAD_PERMISSION)
  const canManageLibrary = hasPermission(LIBRARY_MANAGE_PERMISSION)
  const canDownloadLibrary = hasPermission(LIBRARY_DOWNLOAD_PERMISSION)
  const canDispatchPrints = hasPermission(PRINTS_DISPATCH_PERMISSION)
  const canViewPrinters = hasPermission(PRINTERS_VIEW_PERMISSION)

  // Search box state lives here (not in useLibraryFilters) so the "All folders" scope can also drive
  // the browse query below. When that scope is on and there's a term, browse searches the whole
  // bridge server-side; otherwise it lists the current folder and useLibraryFilters filters locally.
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  const [searchAllFolders, setSearchAllFolders] = useState(false)
  const allFolderSearch = searchAllFolders ? deferredSearch.trim() : ''
  // Sort + "favorites only" live here (not in useLibraryFilters) because they drive
  // the browse query: the API applies them before its recency cap, so the top files
  // / a user's favorites surface even past the cap. The hook still re-sorts the
  // returned page client-side (and owns the metadata filters).
  const [sort, setSort] = useLocalStorageState<LibrarySort>(librarySortKey, { key: 'name', dir: 'asc' }, parseLibrarySort)
  const [group, setGroup] = useLocalStorageState<LibraryGroupBy>(libraryGroupKey, 'none', parseLibraryGroup, String)
  // "Favorite files" is its own route (bookmarkable + in history). Derive the mode
  // from the path rather than local state; the toggle navigates to/from it.
  const favoritesOnly = isLibraryFavoritesPath(location.pathname)

  const tagFilter = useTagFilter('file', 'library')
  const browseQuery = useQuery({
    queryKey: ['library-browse', currentFolderId ?? 'root', requestedBridgeId ?? 'none', allFolderSearch, sort.key, sort.dir, favoritesOnly, tagFilter.value],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (tagFilter.value.length) params.set('tagIds', tagFilter.value.join(','))
      if (currentFolderId) params.set('folderId', currentFolderId)
      if (requestedBridgeId) params.set('bridgeId', requestedBridgeId)
      if (allFolderSearch) params.set('search', allFolderSearch)
      params.set('sort', sort.key)
      params.set('dir', sort.dir)
      if (favoritesOnly) params.set('favoritesOnly', 'true')
      const query = params.toString()
      return apiFetch<LibraryBrowseResponse>(`/api/library/browse${query ? `?${query}` : ''}`, { signal })
    },
    enabled: authBootstrapQuery.isSuccess ? (canViewLibrary && !showNoConnectedBridgesPlaceholder) : false
  })

  const resolvedBridgeId = browseQuery.data?.activeBridgeId ?? requestedBridgeId

  const foldersQuery = useQuery({
    queryKey: ['library-folders', resolvedBridgeId ?? 'none'],
    queryFn: () => {
      const params = new URLSearchParams()
      if (resolvedBridgeId) params.set('bridgeId', resolvedBridgeId)
      const search = params.toString()
      return apiFetch<{ folders: LibraryFolder[] }>(`/api/library/folders${search ? `?${search}` : ''}`)
    },
    enabled: authBootstrapQuery.isSuccess ? (canViewLibrary && !showNoConnectedBridgesPlaceholder) : false
  })

  const printersQuery = useQuery({
    queryKey: ['printers'],
    queryFn: () => apiFetch<{ printers: Printer[] }>('/api/printers'),
    enabled: authBootstrapQuery.isSuccess ? (canDispatchPrints && canViewPrinters && !showNoConnectedBridgesPlaceholder) : false
  })

  const slicingCapabilitiesQuery = useQuery({
    queryKey: ['slicing-capabilities'],
    queryFn: ({ signal }) => apiFetch<SlicingCapabilities>('/api/slicing/capabilities', { signal }),
    enabled: authBootstrapQuery.isSuccess ? (canUploadLibrary && canViewLibrary) : false,
    // When the slicer is configured but not yet healthy (e.g. restarting), keep polling so
    // the editor/slice UI recovers on its own: the user just waits instead of hitting a
    // dead-end "reopen the editor" error.
    refetchInterval: (query) => {
      const data = query.state.data
      return data?.configured && !data.healthy ? 4000 : false
    }
  })
  // Warm the slicer profile catalogue in the background as soon as the slicer is known
  // healthy, so opening the slice dialog / editor doesn't sit on "Loading slicer data…".
  const slicingCapabilitiesData = slicingCapabilitiesQuery.data
  useEffect(() => {
    prefetchSlicingPresets(queryClient, slicingCapabilitiesData)
  }, [queryClient, slicingCapabilitiesData])

  const allFolders = useMemo(() => foldersQuery.data?.folders ?? [], [foldersQuery.data])
  const browseData = browseQuery.data
  const bridgeRootMode = browseData?.mode === 'bridge-root'
  // How many files are sitting in the recycle bin, for the badge on its toolbar button, a soft
  // delete is otherwise invisible, so files accumulate there unnoticed. Deliberately the SAME query
  // key `LibraryRecycleBinModal` uses: opening the bin then needs no second fetch, and the two can
  // never disagree about what it holds. `invalidateLibraryListQueries` already refreshes this key,
  // so recycling, restoring, or emptying updates the badge with no extra wiring. Gated on the same
  // condition as the button so nobody fetches a bin they cannot open.
  const recycleBinQuery = useQuery({
    queryKey: ['library-recycle-bin'],
    queryFn: ({ signal }) => apiFetch<LibraryRecycleBinResponse>('/api/library/recycle-bin', { signal }),
    enabled: canManageLibrary && !bridgeRootMode
  })
  const recycledFileCount = recycleBinQuery.data?.files.length ?? 0
  const bridgeEntries = useMemo(
    () => browseData?.bridgeEntries ?? [],
    [browseData?.bridgeEntries]
  )
  const activeBridgeId = resolvedBridgeId
  const activeBridge = activeBridgeId
    ? bridgeEntries.find((bridge) => bridge.id === activeBridgeId) ?? null
    : null
  const activeBridgeName = activeBridgeId
    ? activeBridge?.name ?? null
    : null
  const bridgeResourceUnavailable = Boolean(!bridgeRootMode && activeBridgeId && activeBridge && !activeBridge.connected)
  const bridgeResourceUnavailableReason = activeBridgeName
    ? tr('library.bridge-disconnected-named', { name: activeBridgeName })
    : tr('library.bridge-disconnected')
  const showGlobalRootBreadcrumb = bridgeEntries.length !== 1
  const bridgeFolders = useMemo(
    () => bridgeEntries.map((bridge) => ({ id: toBridgeFolderId(bridge.id), name: bridge.name, parentId: null } satisfies LibraryFolder)),
    [bridgeEntries]
  )
  const childFolders = useMemo(
    () => bridgeRootMode ? bridgeFolders : (browseData?.folders ?? []),
    [bridgeFolders, bridgeRootMode, browseData?.folders]
  )
  const libraryBrowserLoading = browseQuery.isLoading || foldersQuery.isLoading
  const visibleFiles = useMemo(
    () => browseData?.files ?? [],
    [browseData?.files]
  )
  // The server caps a single folder/search at a fixed file count and flags the
  // overflow so a huge folder can't balloon one response. Surface it instead of
  // silently dropping rows: the user narrows via a subfolder or search.
  const browseTruncated = browseData?.truncated ?? false
  const browseFileLimitLabel = browseData?.fileLimit?.toLocaleString() ?? ''
  const libraryFilters = useLibraryFilters({ tagFilter, visibleFiles, childFolders, currentFolderId, requestedBridgeId, deferredSearch, sort, favoritesOnly })
  // Only the fields referenced outside the shared filters/pagination components
  // are destructured; the rest are passed straight through via `libraryFilters`.
  const {
    pageSize,
    setPageSize,
    activeMetadataFilterCount,
    filteredFiles,
    clearMetadataFilters
  } = libraryFilters
  const {
    selectionMode,
    setSelectionMode,
    selectedFileIds,
    setSelectedFileIds,
    moveSelectionTarget,
    setMoveSelectionTarget,
    selectedVisibleFiles,
    toggleSelectedFile,
    setAllVisibleFilesSelected
  } = useLibrarySelection({ filteredFiles, visibleFiles, currentFolderId, canManageLibrary })
  const breadcrumb = useMemo(
    () => buildLibraryBreadcrumb(allFolders, currentFolderId, activeBridgeId, activeBridgeName, {
      showRoot: showGlobalRootBreadcrumb
    }),
    [activeBridgeId, activeBridgeName, allFolders, currentFolderId, showGlobalRootBreadcrumb]
  )

  useEffect(() => {
    setContextMenu(null)
  }, [currentFolderId, selectionMode])

  useEffect(() => {
    if (!currentFolderId || !foldersQuery.isSuccess) return
    if (allFolders.some((folder) => folder.id === currentFolderId)) return
    if (!workspaceSlug) return
    navigate(buildLibraryFolderRoute(workspaceSlug, null, activeBridgeId), { replace: true })
  }, [activeBridgeId, allFolders, currentFolderId, foldersQuery.isSuccess, navigate, workspaceSlug])

  const invalidateAll = () => void invalidateLibraryQueries(queryClient)

  const navigateToFolder = (folderId: string | null) => {
    if (!workspaceSlug) return
    // Drop the search term on every folder move. A term left standing makes the
    // destination unreachable: in "All folders" scope the API ignores `folderId`
    // while `search` is set and re-returns the same flat whole-bridge list (so the
    // click looks dead), and in "This folder" scope the term keeps filtering the
    // new folder's children client-side (so it looks empty). The scope toggle is
    // deliberately left as the user set it.
    setSearch('')
    if (folderId && isBridgeFolderId(folderId)) {
      navigate(buildLibraryFolderRoute(workspaceSlug, null, fromBridgeFolderId(folderId)))
      return
    }
    if (folderId === null && showGlobalRootBreadcrumb) {
      navigate(buildLibraryFolderRoute(workspaceSlug, null, null))
      return
    }
    navigate(buildLibraryFolderRoute(workspaceSlug, folderId, activeBridgeId))
  }

  const isDefaultOpenableFile = (file: LibraryFile) => {
    if (bridgeResourceUnavailable) return false
    if (canDispatchPrints && isDirectPrintableFileName(file.name)) return true
    // Preview-first files (STL/STEP, geometry-only 3MFs, single-object model exports)
    // open the read-only 3D preview, but only when the previewer (model-studio) is
    // installed, so the card isn't a dead click. Checked before the editor branch:
    // a model EXPORT is an unsliced project too, but its default action is the preview
    // (slice/edit stay in the explicit menu actions).
    if (isPreviewFirstLibraryFile(file)) return getMeshThumbnailProvider() !== null
    return canUploadLibrary && isUnslicedThreeMfFile(file)
  }

  const openFileDefaultAction = (file: LibraryFile) => {
    if (bridgeResourceUnavailable) return
    if (canDispatchPrints && isDirectPrintableFileName(file.name)) {
      setPrintTarget({ file, versionId: null })
      return
    }
    // Preview-first before the editor: model exports are projects internally but open
    // as models by default (the model-studio plugin renders the preview via the
    // `library.overlays` slot).
    if (isPreviewFirstLibraryFile(file)) {
      setPreviewVersion(null)
      setPreviewFile(file)
      setPreviewFileId(file.id)
      return
    }
    if (canUploadLibrary && isUnslicedThreeMfFile(file)) {
      setSliceVersionId(null)
      setSliceFlow('library')
      setSliceTarget(file)
    }
  }

  // A callback to run when the slice dialog closes: used to discard a new-project
  // scaffold the user abandoned (a saved copy is a separate visible file).
  const sliceTargetCleanupRef = useRef<(() => void) | null>(null)

  /** Discard the browser-retained hidden output. Server cleanup remains the failure backstop. */
  const discardCachedSliceResult = useCallback(() => {
    const cached = cachedSliceResultRef.current
    cachedSliceResultRef.current = null
    if (cached) {
      void apiFetch(`/api/slicing/jobs/${cached.jobId}/discard`, { method: 'POST' }).catch(() => undefined)
    }
  }, [])

  const closeSliceDialog = () => {
    discardCachedSliceResult()
    setSliceTarget(null)
    setSliceFlow('library')
    setSliceVersionId(null)
    setSliceTargetIsNewProject(false)
    setInitialImportFileId(undefined)
    const cleanup = sliceTargetCleanupRef.current
    sliceTargetCleanupRef.current = null
    cleanup?.()
  }

  // Open the full slice/editor flow on a file. Used both to slice an existing file and
  // to back a brand-new project with a hidden scaffold (so a new project gets the SAME
  // full editor). `onDiscard` (scaffold cleanup) runs when the dialog closes.
  const openSliceForSavedFile = useCallback(async (
    file: { id: string; name: string },
    opts?: { onDiscard?: () => void; flow?: 'library' | 'print'; initialImportFileId?: string }
  ) => {
    try {
      const { file: full } = await apiFetch<{ file: LibraryFile }>(`/api/library/${file.id}`)
      sliceTargetCleanupRef.current = opts?.onDiscard ?? null
      // A new-project scaffold is the only caller that passes an onDiscard cleanup.
      setSliceTargetIsNewProject(Boolean(opts?.onDiscard))
      setInitialImportFileId(opts?.initialImportFileId)
      setSliceVersionId(null)
      setSliceFlow(opts?.flow ?? 'library')
      setSliceTarget(full)
    } catch (error) {
      opts?.onDiscard?.()
      toast.error(error instanceof Error ? error.message : tr('library.editor-open-failed'))
    }
  }, [tr])

  /**
   * Create the normal hidden project scaffold, then import one library model
   * into it. This is the route-level counterpart to the model action's
   * "Add to new 3MF" command and preserves the same discard behavior.
   */
  const openImportedModelInStudio = useCallback(async (libraryFileId: string) => {
    if (createSlots.length === 0) {
      toast.error(tr('library.model-studio-disabled'))
      return
    }
    try {
      const { file } = await apiFetch<{ file: { id: string; name: string } }>('/api/editor/new-project', {
        method: 'POST',
        body: { bridgeId: activeBridgeId, folderId: currentFolderId }
      })
      await openSliceForSavedFile(file, {
        initialImportFileId: libraryFileId,
        onDiscard: () => {
          void apiFetch(`/api/editor/scaffold/${file.id}/discard`, { method: 'POST' }).catch((error: unknown) => {
            console.warn(`[model-studio] could not discard the abandoned project scaffold ${file.id}`, error)
          })
        }
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr('library.imported-model-open-failed'))
    }
  }, [activeBridgeId, createSlots.length, currentFolderId, openSliceForSavedFile, tr])

  /**
   * Deep link into the slice/print flow: `?slice=<fileId>&sliceFlow=print`.
   *
   * Exists so a surface that produces a file elsewhere, today the remote-import view,
   * whose "Import and print" lands an unsliced 3MF, can hand off to the ONE flow that
   * knows how to prepare it, instead of rebuilding this page's dialog stack. The params
   * are consumed once and stripped, so a refresh or a back-navigation does not reopen
   * a dialog the user already dismissed.
   */
  const requestedSliceFileId = searchParams.get('slice')?.trim() || null
  const requestedSliceFlow = searchParams.get('sliceFlow') === 'print' ? 'print' : 'library'
  useEffect(() => {
    if (!requestedSliceFileId) return
    const next = new URLSearchParams(searchParams)
    next.delete('slice')
    next.delete('sliceFlow')
    setSearchParams(next, { replace: true })
    void openSliceForSavedFile({ id: requestedSliceFileId, name: '' }, { flow: requestedSliceFlow })
  }, [requestedSliceFileId, requestedSliceFlow, searchParams, setSearchParams, openSliceForSavedFile])

  // A native provider's slicer action means "edit this model", including STL
  // and geometry-only 3MF files which cannot themselves host the full editor.
  // Consume the instruction once, then use the library's normal scaffold flow.
  const requestedStudioImportFileId = searchParams.get('studioImport')?.trim() || null
  useEffect(() => {
    if (!requestedStudioImportFileId) return
    const next = new URLSearchParams(searchParams)
    next.delete('studioImport')
    setSearchParams(next, { replace: true })
    void openImportedModelInStudio(requestedStudioImportFileId)
  }, [requestedStudioImportFileId, searchParams, setSearchParams, openImportedModelInStudio])

  // Uploads run through the module-level queue (lib/libraryUploadQueue), which
  // reports progress in a global toast and keeps draining after this view
  // unmounts. The destination is pinned at enqueue time, so navigating
  // mid-upload cannot redirect the remaining files. The library queries
  // refresh via the server's `resource.changed` WS broadcast.
  const uploadItems = useCallback((items: LibraryUploadTreeItem[], destination: LibraryUploadDestination) => {
    enqueueLibraryUploads(items, destination, {
      validateItem: demoMode
        ? (item) => (item.file.size > 15 * 1024 * 1024 ? tr('library.demo.upload-limit') : null)
        : undefined
    })
  }, [demoMode, tr])

  const startSlicingJob = useMutation({
    meta: { suppressGlobalErrorToast: true },
    mutationFn: async (input: {
      file: LibraryFile
      versionId?: string | null
      action: SliceFileSubmitAction
      keepDialogOpen?: boolean
      signal?: AbortSignal
    } & SliceFileSubmitInput) => {
      const body = buildCreateSlicingJobBody(input, {
        sourceFileId: input.file.id,
        sourceVersionId: input.versionId ?? undefined,
        // 'print' discards the output (hidden, no folder); 'slice' keeps it hidden but
        // in the chosen folder so "Save to library" only has to un-hide it.
        outputFolderId: input.action === 'print' ? null : (input.outputFolderId ?? null),
        hiddenOutput: input.action === 'print' || input.action === 'slice'
      })
      return await apiFetch<SlicingJobResponse>('/api/slicing/jobs', { method: 'POST', body })
    },
    onSuccess: (response, variables) => {
      if (abandonCancelledSliceJob(queryClient, response.job, variables.signal)) return
      // Keep the slice dialog mounted underneath the print flow so its "Back" returns
      // to slice settings: the editor flow already keeps the editor open (keepDialogOpen),
      // and the slim "prepare for print" flow now stays mounted too. Other actions close
      // the dialog as before.
      const keepSliceDialogOpen = variables.keepDialogOpen || variables.action === 'print'
      if (!keepSliceDialogOpen) closeSliceDialog()
      // Hand the job to the dialogs below from the POST response and refresh the list
      // afterwards, without awaiting it: see slicingJobsCache for why awaiting here left the
      // Slice button spinning over a slice that had already finished.
      seedSlicingJob(queryClient, response.job)
      refreshSlicingJobs(queryClient)
      if (variables.action === 'print') {
        setSliceThenPrintTarget({
          sourceFile: variables.file,
          jobId: response.job.id,
          // Slim prepare flow → Cancel closes it; editor flow → Cancel returns to the editor.
          closeConfigOnDismiss: !variables.keepDialogOpen
        })
      }
      if (variables.action === 'slice') {
        setSliceResultTarget({
          sourceFile: variables.file,
          jobId: response.job.id,
          requestIdentity: browserSliceResultIdentity(variables, currentSlicingPresetRevision())
        })
      }
    }
  })

  // Deleting from the library is a soft delete: files move to the recycle bin
  // (restorable until emptied or expired) with an Undo affordance. Permanent
  // deletion happens from the recycle bin dialog.
  const recycleFiles = useMutation({
    mutationFn: async (files: LibraryFile[]) => {
      await apiFetch('/api/library/recycle-bin/files', {
        method: 'POST',
        body: { fileIds: files.map((file) => file.id) }
      })
      return files
    },
    onSuccess: (files) => {
      setSelectedFileIds([])
      invalidateAll()
      toast.success({
        message: files.length === 1
          ? tr('library.recycle.moved-one', { name: formatLibraryFileName(files[0]?.name ?? '') })
          : tr('library.recycle.moved-many', { count: files.length }),
        action: {
          label: tr('library.undo'),
          onClick: async () => {
            await apiFetch('/api/library/recycle-bin/restore', {
              method: 'POST',
              body: { fileIds: files.map((file) => file.id) }
            }).catch((error: unknown) => {
              toast.error(error instanceof Error ? error.message : tr('library.recycle.restore-failed'))
            })
            invalidateAll()
          }
        }
      })
    },
    onError: (error: Error) => {
      toast.error(error.message || tr('library.recycle.move-failed'))
    }
  })

  // Personal favorite star. Optimistically flips the star across loaded browse
  // pages for instant feedback, then reconciles with the server (which also drops
  // unfavorited files from the "favorites only" view) once the request settles.
  const toggleFavorite = useMutation({
    mutationFn: ({ file, favorite }: { file: LibraryFile; favorite: boolean }) =>
      apiFetch<{ file: LibraryFile }>(`/api/library/${file.id}/favorite`, { method: 'PUT', body: { favorite } }),
    onMutate: ({ file, favorite }) => {
      queryClient.setQueriesData<LibraryBrowseResponse>({ queryKey: ['library-browse'] }, (prev) =>
        prev ? { ...prev, files: prev.files.map((entry) => (entry.id === file.id ? { ...entry, favorite } : entry)) } : prev
      )
    },
    onError: (error: Error) => {
      toast.error(error.message || tr('library.favorite-update-failed'))
    },
    onSettled: invalidateAll
  })
  const handleToggleFavorite = useCallback(
    (file: LibraryFile) => toggleFavorite.mutate({ file, favorite: !file.favorite }),
    [toggleFavorite]
  )

  const moveFile = useMutation({
    mutationFn: ({ id, folderId }: { id: string; folderId: string | null }) =>
      apiFetch(`/api/library/${id}`, { method: 'PATCH', body: { folderId, bridgeId: activeBridgeId } }),
    onSuccess: invalidateAll
  })

  const moveFolder = useMutation({
    mutationFn: ({ id, parentId }: { id: string; parentId: string | null }) =>
      apiFetch(`/api/library/folders/${id}`, { method: 'PATCH', body: { parentId, bridgeId: activeBridgeId } }),
    onSuccess: invalidateAll
  })

  const removeFolder = useMutation({
    // Recursive: the folder's whole subtree (subfolders + files) is deleted.
    // The caller confirms with the user before mutating.
    mutationFn: (id: string) => apiFetch(`/api/library/folders/${id}?recursive=true`, { method: 'DELETE' }),
    onSuccess: invalidateAll
  })

  const handleDropIntoFolder = async (item: LibraryDragItem, targetFolder: LibraryFolder) => {
    setDragMoveError(null)
    try {
      if (item.type === 'file') {
        if (item.file.folderId === targetFolder.id) return
        await moveFile.mutateAsync({ id: item.file.id, folderId: targetFolder.id })
        return
      }
      if (item.type === 'files') {
        const filesToMove = item.files.filter((file) => file.folderId !== targetFolder.id)
        if (filesToMove.length === 0) return
        await Promise.all(
          filesToMove.map((file) => moveFile.mutateAsync({ id: file.id, folderId: targetFolder.id }))
        )
        return
      }
      if (item.folder.id === targetFolder.id || item.folder.parentId === targetFolder.id) return
      await moveFolder.mutateAsync({ id: item.folder.id, parentId: targetFolder.id })
    } catch (error) {
      setDragMoveError((error as Error).message)
    }
  }

  const readDraggedItem = (event: DragEvent<HTMLElement>): LibraryDragItem | null => {
    if (draggedLibraryItem) return draggedLibraryItem
    return parseLibraryDragItem(event.dataTransfer.getData(LIBRARY_DRAG_MIME), {
      files: visibleFiles,
      folders: allFolders
    })
  }

  const handleDropToRoot = async (event: DragEvent<HTMLElement>) => {
    const item = readDraggedItem(event)
    if (!item) return
    event.preventDefault()
    setDragMoveError(null)
    try {
      if (item.type === 'file') {
        if (item.file.folderId === null) return
        await moveFile.mutateAsync({ id: item.file.id, folderId: null })
        return
      }
      if (item.type === 'files') {
        const filesToMove = item.files.filter((file) => file.folderId !== null)
        if (filesToMove.length === 0) return
        await Promise.all(
          filesToMove.map((file) => moveFile.mutateAsync({ id: file.id, folderId: null }))
        )
        return
      }
      if (item.folder.parentId === null) return
      await moveFolder.mutateAsync({ id: item.folder.id, parentId: null })
    } catch (error) {
      setDragMoveError((error as Error).message)
    }
  }

  const handleDropToBreadcrumb = async (event: DragEvent<HTMLElement>, targetFolderId: string | null) => {
    if (targetFolderId === null) {
      await handleDropToRoot(event)
      return
    }

    const item = readDraggedItem(event)
    const targetFolder = allFolders.find((folder) => folder.id === targetFolderId)
    if (!item || !targetFolder) return
    event.preventDefault()
    await handleDropIntoFolder(item, targetFolder)
  }

  const moveFilesToRecycleBin = async (files: LibraryFile[]) => {
    if (files.length === 0) return
    await recycleFiles.mutateAsync(files)
  }

  const closeContextMenu = () => {
    setContextMenu(null)
    setContextMenuAnchorEl(null)
    contextMenuAnchorRef.current = null
  }
  useControlledMenuClickAway(Boolean(contextMenu), 'library-context-menu', closeContextMenu, [contextMenuAnchorRef])

  const setContextMenuAnchorNode = (node: HTMLDivElement | null) => {
    contextMenuAnchorRef.current = node
    setContextMenuAnchorEl(node)
  }

  // Files and folders are peer upload sources, so Upload names a menu category
  // rather than silently choosing files when the wide half is clicked.
  // Upload is the header's secondary action: when the header does not fit beside the heading (a
  // long translation, a narrow phone), it is the one that drops to its icon. See FittedPageHeader.
  const renderUploadMenuButton = (fit: FittedPageHeaderFit) => (
    <ActionMenuButton
      ariaLabel={tr('library.upload.menu')}
      size="sm"
      label={<Box component="span" sx={fit.hiddenWhenCompactSx}>{tr('library.upload.menu')}</Box>}
      tooltip={fit.compact ? tr('library.upload.menu') : undefined}
      startDecorator={<FileUploadRoundedIcon />}
      sx={fit.iconOnlyButtonWhenCompactSx}
      // Every upload path needs the same bridge storage.
      disabled={bridgeResourceUnavailable}
    >
      <MenuItem onClick={() => inputRef.current?.click()}>
        <ListItemDecorator><FileUploadRoundedIcon /></ListItemDecorator>
        {tr('library.upload.files')}
      </MenuItem>
      <MenuItem onClick={() => folderInputRef.current?.click()}>
        <ListItemDecorator><DriveFolderUploadRoundedIcon /></ListItemDecorator>
        {tr('library.upload.folder')}
      </MenuItem>
      {/* Extra ways to get bytes into the library (today: import from a URL). Renders
          nothing when no plugin contributes, so the menu keeps its two core items. */}
      <PluginSlot
        name="library.upload.menu"
        context={{ folderId: currentFolderId, bridgeId: activeBridgeId }}
      />
    </ActionMenuButton>
  )

  const libraryEmptyState = deferredSearch.trim()
    ? (
        <EmptyState
          icon={<SearchRoundedIcon />}
          title={tr('library.empty.no-matches-title')}
          description={tr('library.empty.no-matches-description')}
        />
      )
    : favoritesOnly
      ? (
          <EmptyState
            icon={<StarBorderRoundedIcon />}
            title={tr('library.picker.no-favorites-title')}
            description={tr('library.picker.no-favorites-description')}
          />
        )
    : bridgeRootMode
      ? (
          <EmptyState
            icon={<FolderOpenRoundedIcon />}
            title={tr('library.empty.no-bridges-title')}
            description={tr('library.empty.no-bridges-description')}
          />
        )
      : (
          <EmptyState
            icon={<FolderOpenRoundedIcon />}
            title={currentFolderId ? tr('library.empty.folder-title') : tr('library.empty.library-title')}
            description={
              currentFolderId
                ? tr('library.empty.folder-description')
                : tr('library.empty.library-description')
            }
          />
        )

  const renderBrowser = (browserFolders: LibraryFolder[], browserFiles: LibraryFile[], emptyStateNode?: ReactNode) => (
    <LibraryBrowser
      folders={browserFolders}
      files={browserFiles}
      viewMode={viewMode}
      sort={sort}
      emptyState={emptyStateNode}
      onFolderOpen={(folder) => navigateToFolder(folder.id)}
      onFilePick={openFileDefaultAction}
      isFilePickable={isDefaultOpenableFile}
      getFileDisabledReason={bridgeResourceUnavailable
        ? () => bridgeResourceUnavailableReason
        : undefined}
      disableFileThumbnails={bridgeResourceUnavailable}
      selectableFiles={canManageLibrary && !bridgeRootMode && selectionMode}
      selectedFileIds={selectedFileIds}
      onFileSelectionToggle={canManageLibrary && !bridgeRootMode ? toggleSelectedFile : undefined}
      onItemDrop={canManageLibrary && !bridgeRootMode ? handleDropIntoFolder : undefined}
      onDragItemChange={canManageLibrary && !bridgeRootMode ? setDraggedLibraryItem : undefined}
      hideMetadataChipsOnMobile
      hideFilamentSwatches
      onFolderContextMenu={canManageLibrary && !bridgeRootMode ? (event, folder) => {
        event.preventDefault()
        setContextMenu({ kind: 'folder', folder, x: event.clientX, y: event.clientY })
      } : undefined}
      onFileContextMenu={(canDownloadLibrary || (canManageLibrary && !bridgeRootMode)) ? (event, file) => {
        event.preventDefault()
        setContextMenu({ kind: 'file', file, x: event.clientX, y: event.clientY })
      } : undefined}
      renderFolderActions={canManageLibrary && !bridgeRootMode ? (folder) => (
        <Dropdown>
          <MenuButton
            slots={{ root: IconButton }}
            slotProps={{ root: { size: 'sm', variant: 'plain', color: 'neutral', 'aria-label': tr('library.folder-actions') } }}
          >
            <MoreVertIcon />
          </MenuButton>
          <Menu placement="bottom-end">
            {renderFolderActionItems(folder)}
          </Menu>
        </Dropdown>
      ) : undefined}
      renderFileActions={(canViewLibrary || canDownloadLibrary || (canManageLibrary && !bridgeRootMode) || canUploadLibrary) ? (file) => (
        <Stack direction="row" spacing={0.5} alignItems="center" sx={{ flexShrink: 0 }}>
          <Dropdown>
            <MenuButton
              slots={{ root: IconButton }}
              slotProps={{ root: { size: 'sm', variant: 'plain', color: 'neutral', 'aria-label': tr('library.file-actions') } }}
            >
              <MoreVertIcon />
            </MenuButton>
            <Menu placement="bottom-end">
              {renderFileActionItems(file)}
            </Menu>
          </Dropdown>
        </Stack>
      ) : undefined}
    />
  )

  function renderFolderActionItems(folder: LibraryFolder, onAction?: () => void) {
    return (
      <>
        <MenuItem onClick={() => {
          onAction?.()
          setRenameFolderTarget(folder)
        }}><ListItemDecorator><EditRoundedIcon /></ListItemDecorator> {tr('common.rename')}</MenuItem>
        <MenuItem onClick={() => {
          onAction?.()
          setMoveFolderTarget(folder)
        }}><ListItemDecorator><DriveFileMoveRoundedIcon /></ListItemDecorator> {tr('library.folders.move')}</MenuItem>
        <MenuItem
          color="danger"
          onClick={async () => {
            onAction?.()
            const confirmed = await confirm({
              title: tr('library.folders.delete-title'),
              description: tr('library.folders.delete-description', { name: folder.name }),
              confirmLabel: tr('library.folders.delete-folder'),
              color: 'danger'
            })
            if (!confirmed) return
            removeFolder.mutate(folder.id)
          }}
        ><ListItemDecorator><DeleteRoundedIcon /></ListItemDecorator> {tr('common.delete')}</MenuItem>
      </>
    )
  }

  function renderFileActionItems(file: LibraryFile, onAction?: () => void) {
    return (
      <>
        {canDispatchPrints && isDirectPrintableFileName(file.name) && (
          <MenuItem
            onClick={() => {
              if (bridgeResourceUnavailable) return
              onAction?.()
              setPrintTarget({ file, versionId: null })
            }}
            disabled={bridgeResourceUnavailable}
          >
            <ListItemDecorator><PrintRoundedIcon /></ListItemDecorator> {tr('library.actions.print')}
          </MenuItem>
        )}
        {canUploadLibrary && isUnslicedThreeMfFile(file) && (
          <MenuItem onClick={() => {
            if (bridgeResourceUnavailable) return
            onAction?.()
            setSliceVersionId(null)
            setSliceFlow('library')
            setSliceTarget(file)
          }} disabled={bridgeResourceUnavailable}><ListItemDecorator><DesignServicesRoundedIcon /></ListItemDecorator> {tr('common.edit')}</MenuItem>
        )}
        {canDispatchPrints && canViewPrinters && canUploadLibrary && isUnslicedThreeMfFile(file) && (
          <MenuItem onClick={() => {
            if (bridgeResourceUnavailable) return
            onAction?.()
            setSliceVersionId(null)
            // Same slice-then-print flow as picking a 3MF in the printers' Print dialog.
            setSliceFlow('print')
            setSliceTarget(file)
          }} disabled={bridgeResourceUnavailable}><ListItemDecorator><PrintRoundedIcon /></ListItemDecorator> {tr('library.actions.print')}</MenuItem>
        )}
        {!bridgeResourceUnavailable && (
          <PluginSlot
            name="library.fileActions"
            context={{
              fileId: file.id,
              kind: file.kind,
              name: file.name,
              canDownload: canDownloadLibrary,
              canUpload: canUploadLibrary,
              folderId: currentFolderId,
              bridgeId: activeBridgeId,
              onRequestSlice: openSliceForSavedFile,
              onAction,
              onPreview: () => {
                setPreviewVersion(null)
                setPreviewFile(file)
                setPreviewFileId(file.id)
              }
            }}
          />
        )}
        {canDownloadLibrary && (
          bridgeResourceUnavailable ? (
            <MenuItem disabled>
              <ListItemDecorator><DownloadRoundedIcon /></ListItemDecorator> {tr('library.actions.download-unavailable')}
            </MenuItem>
          ) : (
            <MenuItem
              component="a"
              href={buildApiUrl(`/api/library/${file.id}/download`)}
              download={file.name}
              onClick={() => onAction?.()}
            >
              <ListItemDecorator><DownloadRoundedIcon /></ListItemDecorator> {tr('library.actions.download')}
            </MenuItem>
          )
        )}
        {canViewLibrary && <MenuItem onClick={() => {
          onAction?.()
          setHistoryTarget(file)
        }}><ListItemDecorator><HistoryRoundedIcon /></ListItemDecorator> {tr('library.actions.history')}</MenuItem>}
        {canViewLibrary && (
          <MenuItem onClick={() => {
            onAction?.()
            handleToggleFavorite(file)
          }}>
            <ListItemDecorator>
              {file.favorite ? <StarRoundedIcon /> : <StarBorderRoundedIcon />}
            </ListItemDecorator>
            {file.favorite ? tr('library.actions.unfavorite') : tr('library.actions.favorite')}
          </MenuItem>
        )}
        {canManageLibrary && <MenuItem onClick={() => { onAction?.(); openTags([file.id]) }}><ListItemDecorator><LabelIcon /></ListItemDecorator>{tr('library.actions.assign-tags')}</MenuItem>}
        {canManageLibrary && <MenuItem onClick={() => {
          onAction?.()
          setRenameTarget(file)
        }}><ListItemDecorator><EditRoundedIcon /></ListItemDecorator> {tr('common.rename')}</MenuItem>}
        {canManageLibrary && <MenuItem onClick={() => {
          onAction?.()
          setMoveTarget(file)
        }}><ListItemDecorator><DriveFileMoveRoundedIcon /></ListItemDecorator> {tr('library.folders.move')}</MenuItem>}
        {canManageLibrary && (
          <MenuItem
            color="danger"
            onClick={async () => {
              onAction?.()
              const confirmed = await confirm({
                title: tr('library.recycle.confirm-title'),
                description: tr('library.recycle.confirm-one', { name: formatLibraryFileName(file.name) }),
                confirmLabel: tr('library.recycle.move-to-bin'),
                color: 'danger'
              })
              if (!confirmed) return
              void moveFilesToRecycleBin([file])
            }}
          ><ListItemDecorator><DeleteRoundedIcon /></ListItemDecorator> {tr('library.recycle.move-to-bin')}</MenuItem>
        )}
      </>
    )
  }

  const moveSelectedFilesToRecycleBin = async () => {
    if (selectedVisibleFiles.length === 0) return
    const confirmed = await confirm({
      title: tr('library.recycle.confirm-title'),
      description: selectedVisibleFiles.length === 1
        ? tr('library.recycle.confirm-one', { name: formatLibraryFileName(selectedVisibleFiles[0]?.name ?? '') })
        : tr('library.recycle.confirm-many', { count: selectedVisibleFiles.length }),
      confirmLabel: tr('library.recycle.move-to-bin'),
      color: 'danger'
    })
    if (!confirmed) return
    await moveFilesToRecycleBin(selectedVisibleFiles)
    setSelectionMode(false)
  }

  const showSelectionControls = canManageLibrary && !bridgeRootMode && selectionMode
  const allVisibleFilesSelected = filteredFiles.length > 0 && selectedVisibleFiles.length === filteredFiles.length
  const someVisibleFilesSelected = selectedVisibleFiles.length > 0 && !allVisibleFilesSelected
  const selectionActions = showSelectionControls ? (
    <BulkSelectionActions
      onCancel={() => {
        setSelectionMode(false)
        setSelectedFileIds([])
      }}
      cancelDisabled={recycleFiles.isPending}
    >
      <Button size="sm" variant="soft" startDecorator={<LabelIcon />} disabled={!selectedVisibleFiles.length} onClick={() => openTags(selectedVisibleFiles.map((file) => file.id))}>{tr('tags.label')}</Button>
      <Button
        size="sm"
        startDecorator={<DriveFileMoveRoundedIcon />}
        disabled={selectedVisibleFiles.length === 0 || recycleFiles.isPending}
        onClick={() => setMoveSelectionTarget(selectedVisibleFiles)}
      >
        {selectedVisibleFiles.length > 0 ? tr('library.bulk.move-count', { count: selectedVisibleFiles.length }) : tr('library.folders.move')}
      </Button>
      <Button
        size="sm"
        color="danger"
        startDecorator={<DeleteRoundedIcon />}
        disabled={selectedVisibleFiles.length === 0}
        loading={recycleFiles.isPending}
        onClick={() => void moveSelectedFilesToRecycleBin()}
      >
        {selectedVisibleFiles.length > 0 ? tr('library.bulk.recycle-count', { count: selectedVisibleFiles.length }) : tr('library.bulk.recycle')}
      </Button>
    </BulkSelectionActions>
  ) : null
  const showPrimaryLibraryActions =
    (canManageLibrary && !bridgeRootMode) ||
    (canUploadLibrary && !bridgeRootMode)

  // External drag-and-drop upload: accepts a mix of files and folders from the
  // OS and replicates dropped folder trees in the library. Internal row drags
  // (LIBRARY_DRAG_MIME) are LibraryBrowser's move gesture, not an upload.
  const canDropUpload = canUploadLibrary && !bridgeRootMode && !showNoConnectedBridgesPlaceholder && !bridgeResourceUnavailable
  const isExternalFileDrag = (event: DragEvent<HTMLElement>) =>
    event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes(LIBRARY_DRAG_MIME)

  return (
    <Stack
      spacing={2}
      sx={{ position: 'relative' }}
      onDragEnter={(event) => {
        if (!canDropUpload || !isExternalFileDrag(event)) return
        event.preventDefault()
        externalDragDepthRef.current += 1
        setExternalDropActive(true)
      }}
      onDragOver={(event) => {
        if (!canDropUpload || !isExternalFileDrag(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event) => {
        if (!canDropUpload || !isExternalFileDrag(event)) return
        externalDragDepthRef.current = Math.max(0, externalDragDepthRef.current - 1)
        if (externalDragDepthRef.current === 0) setExternalDropActive(false)
      }}
      onDrop={(event) => {
        externalDragDepthRef.current = 0
        setExternalDropActive(false)
        if (!canDropUpload || !isExternalFileDrag(event)) return
        event.preventDefault()
        const transfer = event.dataTransfer
        const destination: LibraryUploadDestination = { folderId: currentFolderId, bridgeId: activeBridgeId }
        void collectUploadTreeFromDataTransfer(transfer).then((items) => uploadItems(items, destination))
      }}
    >
      {authBootstrapQuery.isLoading && <ListSkeleton rows={3} />}
      {authBootstrapQuery.isSuccess && !canViewLibrary && (
        <EmptyState
          icon={<FolderOpenRoundedIcon />}
          title={tr('library.access-required-title')}
          description={tr('library.access-required-description')}
        />
      )}
      {authBootstrapQuery.isSuccess && canViewLibrary && (
        <>
      {demoMode && (
        <Alert color="neutral" variant="outlined" startDecorator={<InfoOutlinedIcon />}>
          <Typography level="body-sm">
            {publicDemoLibraryUploadNotice()}
          </Typography>
        </Alert>
      )}
      {bridgeResourceUnavailable && (
        <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
          <Typography level="body-sm">
            {bridgeResourceUnavailableReason}
          </Typography>
        </Alert>
      )}
      {browseTruncated && (
        <Alert color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon />}>
          <Typography level="body-sm">
            {allFolderSearch
              ? tr('library.truncated-search', { limit: browseFileLimitLabel })
              : tr('library.truncated-folder', { limit: browseFileLimitLabel })}
          </Typography>
        </Alert>
      )}
      <Stack spacing={1}>
        <FittedPageHeader
          icon={<FolderCopyRoundedIcon />}
          title={tr('library.title')}
          signature={[
            tr('library.title'),
            tr('library.new'),
            tr('library.folders.new-folder'),
            tr('library.upload.menu')
          ].join('|')}
          actions={!showNoConnectedBridgesPlaceholder && showPrimaryLibraryActions
            ? (fit) => (
                <>
                  {!bridgeRootMode && (canManageLibrary || (canUploadLibrary && createSlots.length > 0)) && (
                    <ActionMenuButton label={tr('library.new')} ariaLabel={tr('library.create-new')} size="sm" startDecorator={<AddRoundedIcon />} sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                      {canUploadLibrary && (
                        <PluginSlot name="library.create" context={{ folderId: currentFolderId, bridgeId: activeBridgeId, onSaved: invalidateAll, onRequestSlice: openSliceForSavedFile, presentation: 'menu-item' }} />
                      )}
                      {canManageLibrary && (
                        <MenuItem onClick={() => setCreatingFolder(true)}>
                          <ListItemDecorator><CreateNewFolderRoundedIcon /></ListItemDecorator>
                          {tr('library.new-folder-menu')}
                        </MenuItem>
                      )}
                    </ActionMenuButton>
                  )}
                  {canManageLibrary && !bridgeRootMode && <Button size="sm" variant="soft" sx={{ display: { xs: 'none', sm: 'inline-flex' } }} startDecorator={<CreateNewFolderRoundedIcon />} onClick={() => setCreatingFolder(true)}>{tr('library.folders.new-folder')}</Button>}
                  {canUploadLibrary && !bridgeRootMode && (
                    <Box sx={{ display: { xs: 'none', sm: 'inline-flex' } }}>
                      <PluginSlot
                        name="library.create"
                        context={{ folderId: currentFolderId, bridgeId: activeBridgeId, onSaved: invalidateAll, onRequestSlice: openSliceForSavedFile }}
                      />
                    </Box>
                  )}
                  {canUploadLibrary && !bridgeRootMode && renderUploadMenuButton(fit)}
                </>
              )
            : undefined}
        />

        {canUploadLibrary && !bridgeRootMode && !showNoConnectedBridgesPlaceholder && (
          <>
            <input
              ref={inputRef}
              type="file"
              accept={LIBRARY_UPLOAD_ACCEPT}
              multiple
              hidden
              disabled={bridgeResourceUnavailable}
              onChange={(event) => {
                if (bridgeResourceUnavailable) {
                  event.target.value = ''
                  return
                }
                const files = event.target.files
                if (files) uploadItems(collectUploadTreeFromFileList(files), { folderId: currentFolderId, bridgeId: activeBridgeId })
                event.target.value = ''
              }}
            />
            {/* Directory picker for "Upload folder…": the picked tree is replicated as
                library folders (metadata only: file bytes stay flat on the bridge). */}
            <input
              ref={folderInputRef}
              type="file"
              hidden
              disabled={bridgeResourceUnavailable}
              {...({ webkitdirectory: '' } as Record<string, string>)}
              onChange={(event) => {
                if (bridgeResourceUnavailable) {
                  event.target.value = ''
                  return
                }
                const files = event.target.files
                if (files) uploadItems(collectUploadTreeFromFileList(files), { folderId: currentFolderId, bridgeId: activeBridgeId })
                event.target.value = ''
              }}
            />
          </>
        )}
      </Stack>

      {showNoConnectedBridgesPlaceholder ? (
        <NoConnectedBridgesEmptyState
          title={tr('library.no-bridge.title')}
          description={tr('library.no-bridge.description')}
          managedTitle={tr('library.no-bridge.managed-title')}
          managedDescription={tr('library.no-bridge.managed-description')}
          canOpenBridgesSettings={canOpenBridgesSettings}
          onOpenBridgesSettings={() => workspaceSlug && navigate(buildWorkspacePath(workspaceSlug, '/settings/bridges'))}
        />
      ) : (
        <>

      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          {favoritesOnly ? (
            // Favorites is its own flat, cross-folder view: stand in a static location
            // label for the folder breadcrumb while it's active.
            <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
              <StarRoundedIcon htmlColor="gold" fontSize="small" />
              <Typography level="title-md" noWrap>{tr('library.favorites.title')}</Typography>
            </Stack>
          ) : (
            <LibraryBreadcrumb
              crumbs={breadcrumb}
              onNavigate={navigateToFolder}
              onCrumbDrop={bridgeRootMode ? undefined : handleDropToBreadcrumb}
              draggedItem={draggedLibraryItem}
            />
          )}
        </Box>
        {!bridgeRootMode && (
          <Tooltip title={favoritesOnly ? tr('library.favorites.showing-only') : tr('library.favorites.show-only')} variant="soft">
            <IconButton
              size="sm"
              variant={favoritesOnly ? 'solid' : 'plain'}
              color={favoritesOnly ? 'warning' : 'neutral'}
              aria-label={tr('library.favorites.show-only')}
              aria-pressed={favoritesOnly}
              onClick={() => navigate(favoritesOnly
                ? buildLibraryFolderRoute(workspaceSlug ?? '', null, activeBridgeId)
                : buildLibraryFavoritesRoute(workspaceSlug ?? '', activeBridgeId))}
              sx={{ flexShrink: 0 }}
            >
              {favoritesOnly ? <StarRoundedIcon /> : <StarBorderRoundedIcon />}
            </IconButton>
          </Tooltip>
        )}
        {canManageLibrary && !bridgeRootMode && (
          <Tooltip
            title={recycledFileCount > 0
              ? tr('library.recycle-bin.tooltip-count', { count: recycledFileCount })
              : tr('library.recycle-bin.title')}
            variant="soft"
          >
            {/* The count is on the BADGE and in the label, not only the tooltip: a tooltip needs a
                hover, which a touch device has no way to give. Joy hides a zero badge itself
                (`showZero` defaults off), so an empty bin keeps the bare icon. */}
            <Badge badgeContent={recycledFileCount} max={99} size="sm" sx={{ flexShrink: 0 }}>
              <IconButton
                size="sm"
                variant="plain"
                color="neutral"
                aria-label={recycledFileCount > 0
                  ? tr('library.recycle-bin.label-count', { count: recycledFileCount })
                  : tr('library.recycle-bin.title')}
                onClick={() => setRecycleBinOpen(true)}
              >
                <RestoreFromTrashRoundedIcon />
              </IconButton>
            </Badge>
          </Tooltip>
        )}
      </Stack>

      <DirectoryPrimaryToolbar
        pinStorageKey="library"
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder={tr('library.toolbar.search-placeholder')}
        searchAriaLabel={tr('library.toolbar.search-label')}
        searchEndDecorator={(fit) => <SearchScopeToggle allFolders={searchAllFolders} onChange={setSearchAllFolders} fit={fit} />}
        selection={canManageLibrary && !bridgeRootMode ? {
          active: selectionMode,
          checked: allVisibleFilesSelected,
          indeterminate: someVisibleFilesSelected,
          disabled: filteredFiles.length === 0 || recycleFiles.isPending,
          onActivate: () => setSelectionMode(true),
          onChange: setAllVisibleFilesSelected,
          ariaLabel: !selectionMode
            ? tr('library.selection.select')
            : allVisibleFilesSelected ? tr('library.selection.clear-all-visible') : tr('library.selection.select-all-visible')
        } : undefined}
        filters={{
          activeCount: activeMetadataFilterCount,
          onClear: clearMetadataFilters,
          clearDisabled: activeMetadataFilterCount === 0,
          disabled: libraryFacetsEmpty(libraryFilters),
          children: <LibraryMetadataFilters filters={libraryFilters} />
        }}
        grouping={{ value: group, options: libraryGroupOptions(), onChange: setGroup }}
        pageSizeValue={pageSize}
        pageSizeOptions={LIBRARY_PAGE_SIZE_OPTIONS.map((value) => ({ value, label: tr('common.per-page', { count: value }) }))}
        onPageSizeChange={(value) => setPageSize(value as (typeof LIBRARY_PAGE_SIZE_OPTIONS)[number])}
        pageSizeAriaLabel={tr('common.items-per-page')}
        pageSizeRenderValue={(value) => tr('common.per-page', { count: value })}
        sortValue={sort.key}
        sortOptions={librarySortOptions()}
        onSortValueChange={(key) => setSort({ ...sort, key })}
        sortDirection={sort.dir}
        onSortDirectionChange={(dir) => setSort({ ...sort, dir })}
        sortAriaLabel={tr('library.toolbar.sort-label')}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
      />

      {dragMoveError && <Typography color="danger" level="body-sm">{dragMoveError}</Typography>}

      <PaginatedLibraryBrowser
        loading={libraryBrowserLoading}
        loadingNode={
          <Stack direction="row" spacing={1} alignItems="center" justifyContent="center" sx={{ py: 6 }}>
            <CircularProgress size="sm" />
            <Typography level="body-sm" textColor="text.tertiary">{tr('library.loading')}</Typography>
          </Stack>
        }
        group={group}
        sort={sort}
        filteredFolders={libraryFilters.filteredFolders}
        filteredFiles={filteredFiles}
        filteredItemCount={libraryFilters.filteredItemCount}
        pagedFolders={libraryFilters.pagedFolders}
        pagedFiles={libraryFilters.pagedFiles}
        pagination={{
          showingLabel: libraryFilters.showingLabel,
          currentPage: libraryFilters.currentPage,
          pageCount: libraryFilters.pageCount,
          onPageChange: libraryFilters.setPage
        }}
        beforeItems={selectionActions}
        emptyState={libraryEmptyState}
        renderBrowser={renderBrowser}
      />
        </>
      )}

        {contextMenu && (
          <>
            <Box
              ref={setContextMenuAnchorNode}
              sx={{
                position: 'fixed',
                left: contextMenu.x,
                top: contextMenu.y,
                width: 0,
                height: 0,
                pointerEvents: 'none'
              }}
            />
            <Menu id="library-context-menu" open onClose={closeContextMenu} anchorEl={contextMenuAnchorEl} placement="bottom-start">
              {contextMenu.kind === 'folder'
                ? renderFolderActionItems(contextMenu.folder, closeContextMenu)
                : renderFileActionItems(contextMenu.file, closeContextMenu)}
            </Menu>
          </>
        )}

      {historyTarget && (
        <FileHistoryDialog
          file={historyTarget}
          canManageLibrary={canManageLibrary}
          canDispatchPrints={canDispatchPrints}
          canSliceFiles={canUploadLibrary}
          canViewPrinters={canViewPrinters}
          onClose={() => setHistoryTarget(null)}
          onPrintVersion={(version) => {
            // History stays open beneath (the print dialog mounts later, stacking on
            // top), so closing it returns the user to the version list.
            setPrintTarget({ file: toHistoryPrintFile(version), versionId: version.versionId })
          }}
          onSliceVersion={(version) => {
            // History stays open beneath the editor for the same reason.
            setSliceVersionId(version.versionId)
            setSliceFlow('library')
            setSliceTarget(toHistoryPrintFile(version))
          }}
          onPrintProjectVersion={(version) => {
            setHistoryTarget(null)
            setSliceVersionId(version.versionId)
            // Same slice-then-print flow as the kebab's Print on project 3MFs.
            setSliceFlow('print')
            setSliceTarget(toHistoryPrintFile(version))
          }}
          onPreviewVersion={(version) => {
            // History stays open beneath the preview overlay for the same reason.
            setPreviewVersion(version)
            setPreviewFileId(version.libraryFileId)
          }}
          onRestored={() => {
            invalidateAll()
          }}
        />
      )}

      {canDispatchPrints && printTarget && (
        <PrintModal
          file={printTarget.file}
          versionId={printTarget.versionId}
          printers={printersQuery.data?.printers ?? []}
          defaultPlate={printTarget.defaultPlate}
          onClose={() => setPrintTarget(null)}
        />
      )}

      <PluginSlot
        name="library.overlays"
        context={{
          previewFileId,
          previewVersionId: previewVersion?.versionId ?? null,
          previewFile: previewVersion ? toHistoryPrintFile(previewVersion) : previewFile ?? undefined,
          onPreviewPrint: canDispatchPrints ? (plateIndex: number, file: LibraryFile) => {
            // Keep the preview mounted beneath print setup so Back returns to the plate.
            setPrintTarget({ file, versionId: previewVersion?.versionId ?? null, defaultPlate: plateIndex })
          } : undefined,
          onPreviewClose: () => {
            setPreviewFileId(null)
            setPreviewVersion(null)
            setPreviewFile(null)
          }
        }}
      />

      {canDispatchPrints && canViewPrinters && sliceThenPrintTarget && (
        <SliceThenPrintModal
          sourceFile={sliceThenPrintTarget.sourceFile}
          jobId={sliceThenPrintTarget.jobId}
          printers={printersQuery.data?.printers ?? []}
          // Slim prepare flow: Back returns to the still-mounted slice settings, Cancel
          // abandons the whole flow. Editor flow: there is no distinct "abandon" (both
          // would just return to the editor), so only Cancel is shown and it returns to
          // the editor, as before.
          onBack={sliceThenPrintTarget.closeConfigOnDismiss ? () => setSliceThenPrintTarget(null) : undefined}
          onClose={() => {
            setSliceThenPrintTarget(null)
            if (sliceThenPrintTarget.closeConfigOnDismiss) closeSliceDialog()
          }}
        />
      )}

      {sliceResultTarget && (
        <SliceResultModal
          sourceFile={sliceResultTarget.sourceFile}
          jobId={sliceResultTarget.jobId}
          printers={printersQuery.data?.printers ?? []}
          canPrint={canDispatchPrints && canViewPrinters}
          folders={foldersQuery.data?.folders ?? []}
          bridgeId={resolvedBridgeId ?? null}
          bridgeName={activeBridgeName}
          showRoot={showGlobalRootBreadcrumb}
          retainReadyResultOnClose
          onClose={({ retained }) => {
            cachedSliceResultRef.current = retained ? sliceResultTarget : null
            setSliceResultTarget(null)
          }}
        />
      )}

      {tagDialog}
      {canManageLibrary && creatingFolder && (
        <CreateFolderModal
          parentId={currentFolderId}
          bridgeId={activeBridgeId}
          onClose={() => setCreatingFolder(false)}
          onCreated={() => {
            setCreatingFolder(false)
            invalidateAll()
          }}
        />
      )}

      {canManageLibrary && renameTarget && (
        <RenameFileModal
          file={renameTarget}
          onClose={() => setRenameTarget(null)}
          onSaved={() => {
            setRenameTarget(null)
            invalidateAll()
          }}
        />
      )}

      {canManageLibrary && moveTarget && (
        <MoveFileModal
          file={moveTarget}
          folders={allFolders}
          bridgeId={activeBridgeId}
          bridgeName={activeBridgeName}
          showRoot={showGlobalRootBreadcrumb}
          onClose={() => setMoveTarget(null)}
          onSaved={() => {
            setMoveTarget(null)
            invalidateAll()
          }}
        />
      )}

      {canManageLibrary && moveSelectionTarget && (
        <MoveFilesModal
          files={moveSelectionTarget}
          folders={allFolders}
          bridgeId={activeBridgeId}
          bridgeName={activeBridgeName}
          showRoot={showGlobalRootBreadcrumb}
          onClose={() => setMoveSelectionTarget(null)}
          onSaved={() => {
            setMoveSelectionTarget(null)
            setSelectionMode(false)
            setSelectedFileIds([])
            invalidateAll()
          }}
        />
      )}

      {canManageLibrary && renameFolderTarget && (
        <RenameFolderModal
          folder={renameFolderTarget}
          onClose={() => setRenameFolderTarget(null)}
          onSaved={() => {
            setRenameFolderTarget(null)
            invalidateAll()
          }}
        />
      )}

      {canManageLibrary && moveFolderTarget && (
        <MoveFolderModal
          folder={moveFolderTarget}
          folders={allFolders}
          bridgeId={activeBridgeId}
          bridgeName={activeBridgeName}
          onClose={() => setMoveFolderTarget(null)}
          onSaved={() => {
            setMoveFolderTarget(null)
            invalidateAll()
          }}
        />
      )}

      {canManageLibrary && recycleBinOpen && (
        <LibraryRecycleBinModal onClose={() => setRecycleBinOpen(false)} />
      )}

      {canUploadLibrary && sliceTarget && (
        <SliceFileModal
          // Re-mount on a different file/version: the dialog holds per-file state (material
          // colors/nozzles, the one-shot material-defaults latch, the user's target picks) that
          // must never survive a target swap, a reused instance shows the PREVIOUS project's
          // materials. Mirrors EditorView.
          key={`${sliceTarget.id}:${sliceVersionId ?? 'current'}`}
          file={sliceTarget}
          flow={sliceFlow}
          isNewProject={sliceTargetIsNewProject}
          initialImportFileId={initialImportFileId}
          versionId={sliceVersionId}
          folders={allFolders}
          currentFolderId={currentFolderId}
          bridgeId={activeBridgeId}
          bridgeName={activeBridgeName}
          showRoot={showGlobalRootBreadcrumb}
          printers={printersQuery.data?.printers ?? []}
          capabilities={slicingCapabilitiesQuery.data ?? null}
          capabilitiesLoading={slicingCapabilitiesQuery.isLoading && !slicingCapabilitiesQuery.data}
          capabilitiesError={slicingCapabilitiesQuery.error instanceof Error ? slicingCapabilitiesQuery.error.message : null}
          submitting={startSlicingJob.isPending}
          submitAction={startSlicingJob.variables?.action ?? null}
          submitError={startSlicingJob.error instanceof Error ? startSlicingJob.error.message : null}
          onClose={closeSliceDialog}
          // "Save as" in the editor makes a NEW file: re-target the dialog to it (the key includes
          // the file id, so this cleanly re-mounts the editor on the just-saved project).
          onSavedAs={(saved) => { void openSliceForSavedFile(saved) }}
          onSliceInputChanged={discardCachedSliceResult}
          onSubmit={async (input, action, options) => {
            // An editor-born project adopts its first saved file without re-mounting. Its slice
            // must follow that adopted record, not the hidden scaffold this modal opened with.
            const variables = {
              file: options?.sourceFile ?? sliceTarget,
              versionId: options?.sourceFile ? null : sliceVersionId,
              action,
              keepDialogOpen: options?.keepDialogOpen,
              signal: options?.signal,
              ...input
            }
            const cached = cachedSliceResultRef.current
            if (
              action === 'slice'
              && cached
              && canReuseBrowserSliceResult(
                cached.requestIdentity,
                browserSliceResultIdentity(variables, currentSlicingPresetRevision())
              )
            ) {
              setSliceResultTarget(cached)
              return
            }

            // A different submission supersedes the retained output. Discard before starting the
            // replacement; failure is harmless because the server's unreferenced-output sweep owns
            // eventual cleanup.
            discardCachedSliceResult()
            // The editor waits for the job: this host opens the result dialog before the editor's
            // slice progress closes, so the bare editor never shows between the two.
            if (options?.keepDialogOpen) {
              await startSlicingJob.mutateAsync(variables)
              return
            }
            startSlicingJob.mutate(variables)
          }}
        />
      )}
        </>
      )}
      {externalDropActive && (
        <Sheet
          variant="soft"
          color="primary"
          sx={{
            position: 'absolute',
            inset: 0,
            zIndex: (theme) => theme.zIndex.popup,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 'md',
            border: '2px dashed',
            borderColor: 'primary.500',
            opacity: 0.95,
            // Let drag events fall through to the Stack handlers above.
            pointerEvents: 'none'
          }}
        >
          <Typography level="title-lg" startDecorator={<DriveFolderUploadRoundedIcon />}>
            {tr('library.upload.drop-here')}
          </Typography>
        </Sheet>
      )}
    </Stack>
  )
}

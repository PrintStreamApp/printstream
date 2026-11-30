/**
 * Owns the library destination copy and suggested filename for editor exports.
 * The export hook builds STL and generic 3MF files; project 3MF submits to the
 * editor's save pipeline so its Bambu metadata survives.
 */
import type { LibraryFolder } from '@printstream/shared'
import { LibraryDestinationDialog } from '../../components/LibraryDestinationDialog'
import { addedPartHostId, effectiveAddedParts, type EditorPlate, type EditorState } from './lib/editorModel'
import { exportBaseName, partsExportName } from './lib/objectExport'
import type { EditorExportRequest } from './useEditorObjectExport'
import { tr, useTr } from '../../localization/i18n'

interface EditorExportDestinationDialogProps {
  request: EditorExportRequest
  activePlate: EditorPlate | null
  state: EditorState | null
  initialFolderId: string | null
  folders: LibraryFolder[]
  bridgeId: string | null
  onClose: () => void
  onSubmitProject: (key: string, fileName: string | undefined, folderId: string | null) => void
  onSubmitOther: (fileName: string | null, folderId: string | null) => void
}

/** The selected part's own name is used when one part is exported. */
function suggestedExportName(
  request: EditorExportRequest,
  activePlate: EditorPlate | null,
  state: EditorState | null
): string | null {
  if (request.kind === 'separate') return null
  if (request.kind === 'parts') {
    const instance = activePlate?.instances.find((entry) => addedPartHostId(entry) === request.ownerId)
    return instance
      ? partsExportName(instance, request.members, effectiveAddedParts(state, instance))
      : ''
  }
  const key = request.kind === 'object' || request.kind === 'project'
    ? request.key
    : request.keys[0]
  return activePlate?.instances.find((entry) => entry.key === key)?.name ?? ''
}

/** Keep each format's loss-of-project-data warning beside its own destination title. */
function exportDestinationCopy(request: EditorExportRequest): { title: string; description: string } {
  switch (request.kind) {
    case 'project':
      return {
        title: tr('editor.dialogs.export.project-3mf.title'),
        description: tr('editor.dialogs.export.project-3mf.description')
      }
    case 'generic3mf':
      return {
        title: tr('editor.dialogs.export.generic-3mf.title'),
        description: tr('editor.dialogs.export.generic-3mf.description')
      }
    case 'separate':
      return {
        title: tr('editor.dialogs.export.separate-stl.title'),
        description: tr('editor.dialogs.export.separate-stl.description')
      }
    case 'merged':
      return {
        title: tr('editor.dialogs.export.merged-stl.title'),
        description: tr('editor.dialogs.export.merged-stl.description')
      }
    case 'parts':
      return {
        title: tr('editor.dialogs.export.parts-stl.title'),
        description: tr('editor.dialogs.export.parts-stl.description')
      }
    case 'object':
      return {
        title: tr('editor.dialogs.export.object-stl.title'),
        description: tr('editor.dialogs.export.object-stl.description')
      }
  }
}

/** Render the same destination picker for all export kinds. */
export function EditorExportDestinationDialog(props: EditorExportDestinationDialogProps) {
  const {
    request, activePlate, state, initialFolderId, folders, bridgeId,
    onClose, onSubmitProject, onSubmitOther
  } = props
  const { tr } = useTr()
  const suggestedName = suggestedExportName(request, activePlate, state)
  const extension = request.kind === 'project' || request.kind === 'generic3mf' ? '.3mf' : '.stl'
  const copy = exportDestinationCopy(request)

  return (
    <LibraryDestinationDialog
      title={copy.title}
      description={copy.description}
      showFiles
      fileNameField={suggestedName === null ? undefined : {
        label: tr('library.slice.file-name'),
        initialValue: exportBaseName(suggestedName, extension),
        extension
      }}
      initialFolderId={initialFolderId}
      folders={folders}
      bridgeId={bridgeId}
      bridgeName={null}
      showRoot
      dialogWidth={720}
      submitting={false}
      error={null}
      confirmActionLabel={({ outputFolderId, rootDestinationLabel }) => outputFolderId ? tr('editor.dialogs.export.export-here') : tr('editor.dialogs.export.export-to', { destination: rootDestinationLabel })}
      onClose={onClose}
      onSubmit={({ outputFileName, outputFolderId }) => {
        if (request.kind === 'project') {
          onSubmitProject(request.key, outputFileName, outputFolderId)
          return
        }
        onSubmitOther(outputFileName ?? null, outputFolderId)
      }}
    />
  )
}

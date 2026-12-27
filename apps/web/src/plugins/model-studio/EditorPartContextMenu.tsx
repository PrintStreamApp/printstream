/**
 * Right-click context menu for the selected PART(S) of one object (BambuStudio's
 * multi-volume menu): change type, change material, export the selection as one STL
 * (download or save to the library; items appear per granted library permission),
 * and per-part process settings, each applied to every selected part.
 *
 * Presentational: the parent owns the part selection, the menu's open state (shared
 * click-away/Escape wiring with the object context menu), and the bulk mutations.
 * Submenus swap the menu's content in place (see {@link ContextMenuBackItem}).
 */
import { useState, type MutableRefObject } from 'react'
import { ListDivider, ListItemDecorator, Menu, MenuItem } from '@mui/joy'
import AspectRatioRoundedIcon from '@mui/icons-material/AspectRatioRounded'
import AutoFixHighRoundedIcon from '@mui/icons-material/AutoFixHighRounded'
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import DriveFileRenameOutlineRoundedIcon from '@mui/icons-material/DriveFileRenameOutlineRounded'
import FlipRoundedIcon from '@mui/icons-material/FlipRounded'
import ImageRoundedIcon from '@mui/icons-material/ImageRounded'
import TextFieldsRoundedIcon from '@mui/icons-material/TextFieldsRounded'
import ThreeSixtyRoundedIcon from '@mui/icons-material/ThreeSixtyRounded'
import type { SceneEditPartSubtype } from '@printstream/shared'
import CallMergeRoundedIcon from '@mui/icons-material/CallMergeRounded'
import CallSplitRoundedIcon from '@mui/icons-material/CallSplitRounded'
import CategoryRoundedIcon from '@mui/icons-material/CategoryRounded'
import FileDownloadRoundedIcon from '@mui/icons-material/FileDownloadRounded'
import IosShareRoundedIcon from '@mui/icons-material/IosShareRounded'
import LibraryAddRoundedIcon from '@mui/icons-material/LibraryAddRounded'
import PaletteRoundedIcon from '@mui/icons-material/PaletteRounded'
import SwapHorizRoundedIcon from '@mui/icons-material/SwapHorizRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import { CONTEXT_MENU_POPPER_MODIFIERS, CONTEXT_MENU_SX, type ContextMenuAnchor } from './contextMenuChrome'
import { SettingsClipboardMenuItems, ContextMenuBackItem, FilamentMenuItems, PartTypeMenuItems } from './contextMenuItems'
import type { FilamentOption } from './EditorView'
import { useTr } from '../../localization/i18n'

export interface EditorPartContextMenuProps {
  /** Open position (viewport coordinates). */
  contextMenu: ContextMenuAnchor
  /** How many parts the actions apply to (labels pluralize). */
  count: number
  /** The menu's listbox element, for the parent's click-away/Escape wiring. */
  listboxRef: MutableRefObject<HTMLDivElement | null>
  onClose: () => void
  onChangeType: (subtype: SceneEditPartSubtype) => void
  /** Hidden when the project has no materials, or when no selected part can hold one. */
  filamentOptions: ReadonlyArray<FilamentOption>
  /**
   * Whether any selected part accepts a material at all. False for a selection made up purely of
   * support blockers/enforcers and negative volumes, which have none (BambuStudio shows no
   * extruder for them either): the item is hidden rather than offered as a no-op.
   */
  materialAssignable: boolean
  onChangeMaterial: (filamentId: number) => void
  /**
   * Export-the-selected-parts-as-one-STL targets. Each is present only when the user
   * holds the matching library permission (download / upload); when both are absent
   * the Export item is hidden.
   */
  onExportDownload?: () => void
  onExportToLibrary?: () => void
  /** Opens the per-part process settings dialog for the selection; absent without slice settings. */
  onEditSettings?: () => void
  /** Absent when the part has no settings of its own, or several are selected. */
  onCopySettings?: () => void
  /** Absent until a part's settings were copied. */
  onPasteSettings?: () => void
  /** Open the one text part in the Text tool, BambuStudio's "Edit Text". Absent for any other part. */
  onEditText?: () => void
  /** Open the one SVG part in the SVG tool, BambuStudio's "Edit SVG". Absent for any other part. */
  onEditSvg?: () => void
  /** Rename the part. Absent when several are selected, and for the body, which has the object's name. */
  onRename?: () => void
  /** Mirror the selected parts. Absent with the body among them: its placement is the object's. */
  onMirror?: (axis: 'x' | 'y' | 'z') => void
  /** Put one part back in line with its object, or at its own size. */
  onReset?: (what: 'rotation' | 'scale') => void
  /** Swap the part's mesh for a file's, keeping its place, type, material and settings. One part only. */
  onReplaceFromFile?: () => void
  /** The same from the library. Absent without one, or when several are selected. */
  onReplaceFromLibrary?: () => void
  /** Mark the part's object for mesh repair. */
  onRepairMesh?: () => void
  /** The object is marked already, which the item reports instead. */
  isRepairMarked?: boolean
  /** Copy the selected parts inside their object. */
  onClone: () => void
  /** Move the selected parts into a new object. Absent when either side would be left with nothing to print. */
  onSplitToObject?: () => void
  /** Take the selected parts apart into more parts of the object. Absent when none of them prints. */
  onSplitToParts?: () => void
  /** Join the selected parts into one part. Absent unless several printed parts are selected. */
  onMergeParts?: () => void
  /**
   * Delete the selected parts from their object (BambuStudio's per-volume Delete). Absent when the
   * selection is every printed part the object has: an object with no printed geometry is not a
   * thing to leave behind, and removing the object outright is a different action.
   */
  onDelete?: () => void
}

export function EditorPartContextMenu({
  contextMenu, count, listboxRef, onClose, onChangeType, filamentOptions,
  materialAssignable, onChangeMaterial, onExportDownload, onExportToLibrary, onEditSettings, onCopySettings, onPasteSettings, onEditText, onEditSvg, onRename, onMirror, onReset, onReplaceFromFile, onReplaceFromLibrary, onRepairMesh, isRepairMarked = false, onClone, onSplitToObject, onSplitToParts, onMergeParts, onDelete
}: EditorPartContextMenuProps) {
  const { tr } = useTr()
  const [view, setView] = useState<'root' | 'type' | 'material' | 'export'>('root')
  const multi = count > 1
  return (
    <Menu
      open
      ref={listboxRef}
      onClose={onClose}
      anchorEl={{ getBoundingClientRect: () => new DOMRect(contextMenu.x, contextMenu.y, 0, 0) }}
      placement={contextMenu.align === 'end' ? 'bottom-end' : 'bottom-start'}
      modifiers={CONTEXT_MENU_POPPER_MODIFIERS}
      sx={CONTEXT_MENU_SX}
    >
      {view === 'type' ? (
        <>
          <ContextMenuBackItem label={multi ? tr('editor.part-menu.change-type-title-multi', { count }) : tr('editor.part-menu.change-type-title')} onBack={() => setView('root')} />
          <ListDivider />
          <PartTypeMenuItems onPick={(subtype) => { onChangeType(subtype); onClose() }} />
        </>
      ) : view === 'material' ? (
        <>
          <ContextMenuBackItem label={multi ? tr('editor.part-menu.change-material-title-multi', { count }) : tr('editor.menu.change-material-title')} onBack={() => setView('root')} />
          <ListDivider />
          <FilamentMenuItems options={filamentOptions} onPick={(filamentId) => { onChangeMaterial(filamentId); onClose() }} />
        </>
      ) : view === 'export' ? (
        <>
          <ContextMenuBackItem label={multi ? tr('editor.part-menu.export-stl-title-multi', { count }) : tr('editor.part-menu.export-stl-title')} onBack={() => setView('root')} />
          <ListDivider />
          {onExportDownload && (
            <MenuItem onClick={() => { onClose(); onExportDownload() }}>
              <ListItemDecorator><FileDownloadRoundedIcon /></ListItemDecorator>
              {tr('editor.part-menu.download')}
            </MenuItem>
          )}
          {onExportToLibrary && (
            <MenuItem onClick={() => { onClose(); onExportToLibrary() }}>
              <ListItemDecorator><LibraryAddRoundedIcon /></ListItemDecorator>
              {tr('editor.part-menu.save-to-library')}
            </MenuItem>
          )}
        </>
      ) : (
        <>
          {/* First, as in BambuStudio's text and SVG part menus. */}
          {onEditText && (
            <MenuItem onClick={() => { onClose(); onEditText() }}>
              <ListItemDecorator><TextFieldsRoundedIcon /></ListItemDecorator>
              {tr('editor.part-menu.edit-text')}
            </MenuItem>
          )}
          {onEditSvg && (
            <MenuItem onClick={() => { onClose(); onEditSvg() }}>
              <ListItemDecorator><ImageRoundedIcon /></ListItemDecorator>
              {tr('editor.part-menu.edit-svg')}
            </MenuItem>
          )}
          <MenuItem onClick={(event) => { event.stopPropagation(); setView('type') }}>
            <ListItemDecorator><CategoryRoundedIcon /></ListItemDecorator>
            {multi ? tr('editor.part-menu.change-type-multi', { count }) : tr('editor.part-menu.change-type')}
          </MenuItem>
          {filamentOptions.length > 0 && materialAssignable && (
            <MenuItem onClick={(event) => { event.stopPropagation(); setView('material') }}>
              <ListItemDecorator><PaletteRoundedIcon /></ListItemDecorator>
              {multi ? tr('editor.part-menu.change-material-multi', { count }) : tr('editor.menu.change-material')}
            </MenuItem>
          )}
          {onRename && (
            <MenuItem onClick={() => { onClose(); onRename() }}>
              <ListItemDecorator><DriveFileRenameOutlineRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.rename')}
            </MenuItem>
          )}
          <MenuItem onClick={() => { onClose(); onClone() }}>
            <ListItemDecorator><ContentCopyRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.clone')}
          </MenuItem>
          {onSplitToObject && (
            <MenuItem onClick={() => { onClose(); onSplitToObject() }}>
              <ListItemDecorator><CallSplitRoundedIcon /></ListItemDecorator>
              {tr('editor.part-split.action')}
            </MenuItem>
          )}
          {onSplitToParts && (
            <MenuItem onClick={() => { onClose(); onSplitToParts() }}>
              <ListItemDecorator><CallSplitRoundedIcon /></ListItemDecorator>
              {tr('editor.part-split.to-parts')}
            </MenuItem>
          )}
          {onMergeParts && (
            <MenuItem onClick={() => { onClose(); onMergeParts() }}>
              <ListItemDecorator><CallMergeRoundedIcon /></ListItemDecorator>
              {tr('editor.part-merge.action')}
            </MenuItem>
          )}
          {onReplaceFromLibrary && (
            <MenuItem onClick={() => { onClose(); onReplaceFromLibrary() }}>
              <ListItemDecorator><SwapHorizRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.replace-from-library')}
            </MenuItem>
          )}
          {onReplaceFromFile && (
            <MenuItem onClick={() => { onClose(); onReplaceFromFile() }}>
              <ListItemDecorator><SwapHorizRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.replace-from-file')}
            </MenuItem>
          )}
          {onRepairMesh && (
            <MenuItem disabled={isRepairMarked} onClick={() => { onClose(); onRepairMesh() }}>
              <ListItemDecorator><AutoFixHighRoundedIcon /></ListItemDecorator>
              {isRepairMarked ? tr('editor.menu.repair-runs-on-save') : tr('editor.menu.repair-mesh')}
            </MenuItem>
          )}
          {(onExportDownload || onExportToLibrary) && (
            <MenuItem onClick={(event) => { event.stopPropagation(); setView('export') }}>
              <ListItemDecorator><IosShareRoundedIcon /></ListItemDecorator>
              {multi ? tr('editor.part-menu.export-stl-multi', { count }) : tr('editor.part-menu.export-stl')}
            </MenuItem>
          )}
          {onEditSettings && (
            <>
              <ListDivider />
              <MenuItem onClick={() => { onClose(); onEditSettings() }}>
                <ListItemDecorator><TuneRoundedIcon /></ListItemDecorator>
                {multi ? tr('editor.part-menu.part-settings-multi', { count }) : tr('editor.part-menu.part-settings')}
              </MenuItem>
              <SettingsClipboardMenuItems onCopy={onCopySettings} onPaste={onPasteSettings} onClose={onClose} />
            </>
          )}
          {onReset && (
            <>
              <ListDivider />
              <MenuItem onClick={() => { onClose(); onReset('rotation') }}>
                <ListItemDecorator><ThreeSixtyRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.reset-rotation')}
              </MenuItem>
              <MenuItem onClick={() => { onClose(); onReset('scale') }}>
                <ListItemDecorator><AspectRatioRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.reset-scale')}
              </MenuItem>
            </>
          )}
          {onMirror && (['x', 'y', 'z'] as const).map((axis) => (
            <MenuItem key={`mirror-${axis}`} onClick={() => { onClose(); onMirror(axis) }}>
              <ListItemDecorator><FlipRoundedIcon /></ListItemDecorator>
              {multi ? tr('editor.part-menu.mirror-multi', { count, axis: axis.toUpperCase() }) : tr('editor.menu.mirror', { axis: axis.toUpperCase() })}
            </MenuItem>
          ))}
          {onDelete && (
            <>
              <ListDivider />
              <MenuItem color="danger" onClick={() => { onClose(); onDelete() }}>
                <ListItemDecorator><DeleteRoundedIcon /></ListItemDecorator>
                {multi ? tr('editor.part-menu.delete-multi', { count }) : tr('common.delete')}
              </MenuItem>
            </>
          )}
        </>
      )}
    </Menu>
  )
}

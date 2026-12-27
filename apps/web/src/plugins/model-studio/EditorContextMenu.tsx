/**
 * Right-click context menu for editor objects. Single object: duplicate / clone-with-a-count /
 * split /
 * assemble, rename, replace from library or file, export (STL download / STL to library /
 * single-object 3MF project download or to library; items appear per granted library
 * permission), repair mesh, add part volumes
 * (negative/modifier/blocker), change material, object settings, centre / drop / reset /
 * mirror transforms, convert from inch or meter, move to another plate, and delete. Multi-selection (the clicked
 * object is a member): a reduced bulk menu (BambuStudio-style), duplicate, assemble,
 * export as STL (merged into one, or one file per object), change material, set
 * printable / skip, object settings, move to plate, delete, each applied to the
 * whole selection.
 *
 * Presentational: every action is a callback and the parent owns the menu's open state
 * and the mutations. The menu closes itself after each action. The "Change material"
 * submenu swaps the menu content in place (see {@link ContextMenuBackItem}).
 */
import { Fragment, useState, type MutableRefObject } from 'react'
import { ListDivider, ListItemDecorator, Menu, MenuItem } from '@mui/joy'
import type { SceneEditPartSubtype } from '@printstream/shared'
import { CONVERTIBLE_MODEL_UNITS, type ConvertibleModelUnit } from '@printstream/shared/three-mf'
import AspectRatioRoundedIcon from '@mui/icons-material/AspectRatioRounded'
import CallSplitRoundedIcon from '@mui/icons-material/CallSplitRounded'
import CategoryRoundedIcon from '@mui/icons-material/CategoryRounded'
import CenterFocusStrongRoundedIcon from '@mui/icons-material/CenterFocusStrongRounded'
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import TextFieldsRoundedIcon from '@mui/icons-material/TextFieldsRounded'
import DriveFileRenameOutlineRoundedIcon from '@mui/icons-material/DriveFileRenameOutlineRounded'
import DriveFileMoveRoundedIcon from '@mui/icons-material/DriveFileMoveRounded'
import FileDownloadRoundedIcon from '@mui/icons-material/FileDownloadRounded'
import FlipRoundedIcon from '@mui/icons-material/FlipRounded'
import GridOnRoundedIcon from '@mui/icons-material/GridOnRounded'
import LayersRoundedIcon from '@mui/icons-material/LayersRounded'
import LineWeightRoundedIcon from '@mui/icons-material/LineWeightRounded'
import ImageRoundedIcon from '@mui/icons-material/ImageRounded'
import IosShareRoundedIcon from '@mui/icons-material/IosShareRounded'
import LibraryAddRoundedIcon from '@mui/icons-material/LibraryAddRounded'
import MergeTypeRoundedIcon from '@mui/icons-material/MergeTypeRounded'
import OpenInFullRoundedIcon from '@mui/icons-material/OpenInFullRounded'
import PaletteRoundedIcon from '@mui/icons-material/PaletteRounded'
import PrintRoundedIcon from '@mui/icons-material/PrintRounded'
import PrintDisabledRoundedIcon from '@mui/icons-material/PrintDisabledRounded'
import AlignHorizontalLeftRoundedIcon from '@mui/icons-material/AlignHorizontalLeftRounded'
import AutoFixHighRoundedIcon from '@mui/icons-material/AutoFixHighRounded'
import StraightenRoundedIcon from '@mui/icons-material/StraightenRounded'
import SwapHorizRoundedIcon from '@mui/icons-material/SwapHorizRounded'
import ThreeSixtyRoundedIcon from '@mui/icons-material/ThreeSixtyRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import VerticalAlignBottomRoundedIcon from '@mui/icons-material/VerticalAlignBottomRounded'
import { ADDED_PART_ADD_LABELS, ADDED_PART_SUBTYPES } from './lib/addedParts'
import { ALIGN_DISTRIBUTE_OPERATIONS, minimumMembersFor, type AlignDistributeOperation } from './lib/alignDistribute'
import type { PrimitiveKind } from './lib/primitives'
import { CONTEXT_MENU_POPPER_MODIFIERS, CONTEXT_MENU_SX, type ContextMenuAnchor } from './contextMenuChrome'
import { AddPartSourceMenuItems, SettingsClipboardMenuItems, ContextMenuBackItem, FilamentMenuItems } from './contextMenuItems'
import type { FilamentOption } from './EditorView'
import { tr, useTr } from '../../localization/i18n'

type Axis = 'x' | 'y' | 'z'

/** "Convert from inch", one sentence per unit, for a single object. */
const CONVERT_FROM_LABELS: Record<ConvertibleModelUnit, () => string> = {
  inch: () => tr('editor.menu.convert-from-inch'),
  meter: () => tr('editor.menu.convert-from-meter')
}

/** The same rows for a multi-selection, naming how many objects they apply to. */
const CONVERT_FROM_MULTI_LABELS: Record<ConvertibleModelUnit, (count: number) => string> = {
  inch: (count) => tr('editor.menu.convert-from-inch-multi', { count }),
  meter: (count) => tr('editor.menu.convert-from-meter-multi', { count })
}

/** The root menu's "Add negative part…" rows, one sentence per subtype. */
const ADDED_PART_MENU_LABELS: Record<SceneEditPartSubtype, () => string> = {
  normal_part: () => tr('editor.menu.add-part'),
  negative_part: () => tr('editor.menu.add-negative-part'),
  modifier_part: () => tr('editor.menu.add-modifier'),
  support_blocker: () => tr('editor.menu.add-support-blocker'),
  support_enforcer: () => tr('editor.menu.add-support-enforcer')
}

/**
 * Which list the menu is showing. Submenus swap the content in place rather than cascading a
 * nested popup, so the view carries whatever the submenu needs: the add-part list needs to know
 * which volume type the user picked before choosing its geometry.
 */
type MenuView =
  | { kind: 'root' }
  | { kind: 'material' }
  | { kind: 'export' }
  | { kind: 'addPart'; subtype: SceneEditPartSubtype }
  | { kind: 'align' }
  | { kind: 'split' }

export interface EditorContextMenuProps {
  /** Open position + the right-clicked object's instance key. */
  contextMenu: ContextMenuAnchor & { key: string }
  /** The menu's listbox element, for the parent's click-away/Escape wiring. */
  listboxRef: MutableRefObject<HTMLDivElement | null>
  onClose: () => void
  /**
   * How many objects the actions apply to (the whole multi-selection when the clicked
   * object is a member, else 1). Above 1 the menu shows the reduced bulk item set.
   */
  selectionCount: number
  /** Linked copy (BambuStudio's "+"): another instance of the same object. */
  onDuplicate: (key: string) => void
  /** Independent copy (BambuStudio's Ctrl+C/V): a new object that diverges from the source. */
  onDuplicateIndependent: (key: string) => void
  /**
   * BambuStudio's "Clone" (Ctrl+K): prompt for a count and make that many independent copies.
   * Independent, not linked, because Studio's clone is copy-then-paste-N-times.
   */
  onCloneWithCount: (key: string) => void
  /** BambuStudio's "Fill bed with copies": linked copies packed into the plate's free space. */
  onFillBedWithCopies: (key: string) => void
  /**
   * Align or distribute the selection (BambuStudio's Align/Distribute submenu). Multi-selection
   * only: aligning one object to itself is a no-op, which is why the row does not appear for one.
   */
  onAlignDistribute: (operation: AlignDistributeOperation) => void
  /** Unlink this copy from the others. Absent when the model has no other copies. */
  onMakeIndependent?: (key: string) => void
  /** Open an object that is a text in the Text tool, BambuStudio's "Edit Text". Absent for any other. */
  onEditText?: (key: string) => void
  /** Open an object that is an artwork in the SVG tool, BambuStudio's "Edit SVG". Absent for any other. */
  onEditSvg?: (key: string) => void
  /** Rename the object (single selection only): the object list rows have no rename shortcut. */
  onRename: (key: string) => void
  onSplitToObjects: (key: string) => void
  /**
   * BambuStudio's "Split -> To parts": the same connected-shell split, but the shells stay inside
   * ONE object as its parts instead of becoming objects of their own.
   */
  onSplitToParts: (key: string) => void
  /** Whether the "Assemble N objects" item shows (a multi-selection includes this object). */
  canAssemble: boolean
  assembleCount: number
  onAssemble: () => void
  /** Omitted on a host with no library (`EditorImportStore.supportsLibrarySource`), which hides the row. */
  onReplaceFromLibrary?: (key: string) => void
  /** Both are omitted for a piece of a cut, which cannot be replaced. */
  onReplaceFromFile?: (key: string) => void
  /**
   * Export targets (BambuStudio's "Export as one STL" / "Export as STLs…" /
   * "Export Generic 3MF", plus the beyond-parity single-object 3MF PROJECT export,
   * download or save to library, which keeps parts/materials/paint). Single selection
   * uses the per-key handlers; a multi-selection uses the merged pair (whole selection →
   * one STL) plus the separate pair (one STL per object). Each is present only when the
   * user holds the matching library permission (download / upload); when none is present
   * the Export item is hidden.
   *
   * The generic-3MF pair has no merged/separate split: the format holds several named solids
   * in one file, so both selections use the same handler and the whole distinction goes away.
   * Do not confuse it with the `Project` pair above -- that writes a full Bambu project, this
   * writes core-spec geometry for a different slicer.
   */
  onExportDownload?: (key: string) => void
  onExportToLibrary?: (key: string) => void
  onExportProjectDownload?: (key: string) => void
  onExportProjectToLibrary?: (key: string) => void
  onExportMergedDownload?: () => void
  onExportMergedToLibrary?: () => void
  onExportSeparateDownload?: () => void
  onExportSeparateToLibrary?: () => void
  onExportGenericThreeMfDownload?: () => void
  onExportGenericThreeMfToLibrary?: () => void
  /** Whether "Repair mesh" applies: any model with an identity, including an unsaved import. */
  canRepair: boolean
  /** Mark this object's mesh for repair on save (welds cracked vertices, drops junk facets). */
  onRepairMesh: (key: string) => void
  /** Already marked for repair this session: the item reports that instead of re-marking. */
  isRepairMarked: boolean
  /** Add a part of `subtype` built from a generated primitive. */
  onAddPartVolume: (key: string, subtype: SceneEditPartSubtype, shape: PrimitiveKind) => void
  /** Add a part of `subtype` from a model file on the user's device (opens the file picker). */
  onAddPartFromFile: (key: string, subtype: SceneEditPartSubtype) => void
  /**
   * Add a part of `subtype` from a library model (opens the library picker). Omitted on a host
   * with no library (`EditorImportStore.supportsLibrarySource`), which hides the row.
   */
  onAddPartFromLibrary?: (key: string, subtype: SceneEditPartSubtype) => void
  /** Project materials for the "Change material" submenu; hidden when empty. */
  filamentOptions: ReadonlyArray<FilamentOption>
  /** Assign one material to every part of every selected object. */
  onChangeMaterial: (filamentId: number) => void
  /** Set the selection's Printable flag. Handles one object as readily as many. */
  onSetPrintable: (printable: boolean) => void
  /**
   * Whether the CLICKED instance is currently printable, so the single-object menu can offer the
   * one action that applies rather than both. Null when the caller cannot resolve it, which hides
   * the item instead of guessing a state and mislabelling the action.
   *
   * Only the single-object branch uses it: a multi-selection can be mixed, so that branch keeps its
   * two explicit items rather than deriving one label from several instances.
   */
  printable?: boolean | null
  /** Open per-object process settings for the selection; absent without slice settings. */
  onEditObjectSettings?: () => void
  /** Absent when the object has no settings of its own, or several are selected. */
  onCopySettings?: () => void
  /** Absent until an object's settings were copied. */
  onPasteSettings?: () => void
  /** BambuStudio's height range modifiers: per-object Z bands with their own settings. */
  onEditHeightRanges?: (key: string) => void
  /** BambuStudio's variable layer height: the per-object thickness profile. */
  onEditLayerHeight?: (key: string) => void
  /**
   * Centre and mirror act on the whole selection as one body. Drop to bed and the resets are offered
   * for a single object; BambuStudio's resets do nothing for several either.
   */
  onCenterOnPlate: () => void
  onDropToBed: () => void
  onResetRotation: () => void
  onResetScale: () => void
  onMirror: (axis: Axis) => void
  /**
   * BambuStudio's "Convert from inch" / "Convert from meter": rescale a model whose author worked
   * in another unit. Applies to the whole selection, as Studio's does, which is why it takes no key.
   */
  onConvertUnits: (unit: ConvertibleModelUnit) => void
  /**
   * BambuStudio's "Scale to print volume": one uniform factor so the selection fits the machine,
   * height included. Omitted when the project states no printable height, which hides the row
   * rather than offering a fit that could only be checked in X and Y.
   */
  onScaleToPrintVolume?: () => void
  /** Plates other than the active one (for the move-to-plate items). */
  otherPlates: Array<{ index: number }>
  onMoveToPlate: (key: string, plateIndex: number) => void
  onDelete: (key: string) => void
}

export function EditorContextMenu({
  contextMenu, listboxRef, onClose, selectionCount, onDuplicate, onDuplicateIndependent, onCloneWithCount, onFillBedWithCopies, onAlignDistribute, onMakeIndependent, onEditText, onEditSvg, onRename, onSplitToObjects, canAssemble,
  assembleCount, onAssemble, onSplitToParts, onReplaceFromLibrary, onReplaceFromFile, onExportDownload, onExportToLibrary,
  onExportProjectDownload, onExportProjectToLibrary, onExportMergedDownload, onExportMergedToLibrary, onExportSeparateDownload,
  onExportSeparateToLibrary, onExportGenericThreeMfDownload, onExportGenericThreeMfToLibrary, canRepair, onRepairMesh,
  isRepairMarked, onAddPartVolume, onAddPartFromFile, onAddPartFromLibrary,
  filamentOptions, onChangeMaterial, onSetPrintable, printable, onEditObjectSettings, onCopySettings, onPasteSettings, onEditHeightRanges, onEditLayerHeight, onCenterOnPlate,
  onDropToBed, onResetRotation, onResetScale, onMirror, onConvertUnits, onScaleToPrintVolume, otherPlates, onMoveToPlate, onDelete
}: EditorContextMenuProps) {
  const { tr } = useTr()
  const { key } = contextMenu
  const [view, setView] = useState<MenuView>({ kind: 'root' })
  const multi = selectionCount > 1
  const count = selectionCount
  const changeMaterialItem = filamentOptions.length > 0 && (
    <MenuItem onClick={(event) => { event.stopPropagation(); setView({ kind: 'material' }) }}>
      <ListItemDecorator><PaletteRoundedIcon /></ListItemDecorator>
      {multi ? tr('editor.menu.change-material-multi', { count }) : tr('editor.menu.change-material')}
    </MenuItem>
  )
  /**
   * Printability for ONE object, offered as the single action that applies rather than as both.
   *
   * The only affordance used to be the Switch on the sidebar row, which is invisible to anyone
   * working in the viewport, so a right-click could not skip a model. BambuStudio carries a
   * Printable item in its object menu too (`append_menu_item_printable`), beside the per-object
   * settings items, which is where this sits.
   *
   * The multi branch keeps its two explicit items instead: a mixed selection has no single state to
   * label, and "Set printable" / "Skip printing" says plainly what it will do to all of them.
   */
  const printableItem = !multi && printable != null && (
    <MenuItem onClick={() => { onSetPrintable(!printable); onClose() }}>
      <ListItemDecorator>{printable ? <PrintDisabledRoundedIcon /> : <PrintRoundedIcon />}</ListItemDecorator>
      {printable ? tr('editor.menu.skip-printing') : tr('editor.menu.set-printable')}
    </MenuItem>
  )
  /**
   * BambuStudio carries these in the object, part AND multi-selection menus, so they sit outside
   * the single/multi branch here too. The suffix names the whole selection for the same reason
   * every other bulk row does: a 25.4x rescale of five objects should not read as one.
   */
  const scaleToPrintVolumeItem = onScaleToPrintVolume && (
    <MenuItem onClick={() => { onScaleToPrintVolume(); onClose() }}>
      <ListItemDecorator><OpenInFullRoundedIcon /></ListItemDecorator>
      {multi ? tr('editor.menu.scale-to-print-volume-multi', { count }) : tr('editor.menu.scale-to-print-volume')}
    </MenuItem>
  )
  /** Mirrors the selection as one body, so it belongs in both menus, as in BambuStudio. */
  const mirrorItems = (['x', 'y', 'z'] as const).map((axis) => (
    <MenuItem key={`mirror-${axis}`} onClick={() => { onMirror(axis); onClose() }}>
      <ListItemDecorator><FlipRoundedIcon /></ListItemDecorator>
      {multi ? tr('editor.menu.mirror-multi', { count, axis: axis.toUpperCase() }) : tr('editor.menu.mirror', { axis: axis.toUpperCase() })}
    </MenuItem>
  ))
  const convertUnitItems = CONVERTIBLE_MODEL_UNITS.map((unit) => (
    <MenuItem key={`convert-${unit}`} onClick={() => { onConvertUnits(unit); onClose() }}>
      <ListItemDecorator><StraightenRoundedIcon /></ListItemDecorator>
      {multi ? CONVERT_FROM_MULTI_LABELS[unit](count) : CONVERT_FROM_LABELS[unit]()}
    </MenuItem>
  ))
  const cloneItem = (
    <MenuItem onClick={() => { onClose(); onCloneWithCount(key) }}>
      <ListItemDecorator><ContentCopyRoundedIcon /></ListItemDecorator>
      {multi ? tr('editor.menu.clone-multi', { count }) : tr('editor.menu.clone')}
    </MenuItem>
  )
  const objectSettingsItem = onEditObjectSettings && (
    <MenuItem onClick={() => { onClose(); onEditObjectSettings() }}>
      <ListItemDecorator><TuneRoundedIcon /></ListItemDecorator>
      {multi ? tr('editor.menu.object-settings-multi', { count }) : tr('editor.menu.object-settings')}
    </MenuItem>
  )
  const settingsClipboardItems = <SettingsClipboardMenuItems onCopy={onCopySettings} onPaste={onPasteSettings} onClose={onClose} />
  // Single-object only: bands are per object, so an N-object selection has no shared answer.
  const heightRangesItem = onEditHeightRanges && !multi && (
    <MenuItem onClick={() => { onClose(); onEditHeightRanges(key) }}>
      <ListItemDecorator><LayersRoundedIcon /></ListItemDecorator>
      {tr('editor.menu.height-ranges')}
    </MenuItem>
  )
  const layerHeightItem = onEditLayerHeight && !multi && (
    <MenuItem onClick={() => { onClose(); onEditLayerHeight(key) }}>
      <ListItemDecorator><LineWeightRoundedIcon /></ListItemDecorator>
      {tr('editor.menu.variable-layer-height')}
    </MenuItem>
  )
  const moveToPlateItems = otherPlates.length > 0 && (
    <>
      <ListDivider />
      {otherPlates.map((plate) => (
        <MenuItem key={`move-${plate.index}`} onClick={() => { onMoveToPlate(key, plate.index); onClose() }}>
          <ListItemDecorator><DriveFileMoveRoundedIcon /></ListItemDecorator>
          {tr('editor.menu.move-to-plate', { plate: plate.index })}
        </MenuItem>
      ))}
    </>
  )
  const deleteItem = (
    <MenuItem color="danger" onClick={() => { onDelete(key); onClose() }}>
      <ListItemDecorator><DeleteRoundedIcon /></ListItemDecorator>
      {multi ? tr('editor.menu.delete-multi', { count }) : tr('common.delete')}
    </MenuItem>
  )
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
      {view.kind === 'material' ? (
        <>
          <ContextMenuBackItem label={multi ? tr('editor.menu.change-material-title-multi', { count }) : tr('editor.menu.change-material-title')} onBack={() => setView({ kind: 'root' })} />
          <ListDivider />
          <FilamentMenuItems options={filamentOptions} onPick={(filamentId) => { onChangeMaterial(filamentId); onClose() }} />
        </>
      ) : view.kind === 'addPart' ? (
        <>
          <ContextMenuBackItem label={ADDED_PART_ADD_LABELS[view.subtype]()} onBack={() => setView({ kind: 'root' })} />
          <ListDivider />
          <AddPartSourceMenuItems
            onPickPrimitive={(shape) => { onAddPartVolume(key, view.subtype, shape); onClose() }}
            onPickFile={() => { onClose(); onAddPartFromFile(key, view.subtype) }}
            onPickLibrary={onAddPartFromLibrary ? () => { onClose(); onAddPartFromLibrary(key, view.subtype) } : undefined}
          />
        </>
      ) : view.kind === 'split' ? (
        <>
          <ContextMenuBackItem label={tr('editor.menu.split-title')} onBack={() => setView({ kind: 'root' })} />
          <ListDivider />
          <MenuItem onClick={() => { onSplitToObjects(key); onClose() }}>
            <ListItemDecorator><CallSplitRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.split-to-objects')}
          </MenuItem>
          <MenuItem onClick={() => { onSplitToParts(key); onClose() }}>
            <ListItemDecorator><CallSplitRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.split-to-parts')}
          </MenuItem>
        </>
      ) : view.kind === 'align' ? (
        <>
          <ContextMenuBackItem label={multi ? tr('editor.menu.align-distribute-title-multi', { count }) : tr('editor.menu.align-distribute-title')} onBack={() => setView({ kind: 'root' })} />
          <ListDivider />
          {ALIGN_DISTRIBUTE_OPERATIONS.map((operation, index) => (
            <Fragment key={operation.id}>
              {/* Studio's own grouping: the three distribute rows, then one block per axis. A
                  Fragment, not a wrapper element: Joy's Menu walks its children for keyboard
                  navigation and a div between it and the MenuItems breaks arrow-key focus. */}
              {index > 0 && index % 3 === 0 && <ListDivider />}
              <MenuItem
                disabled={selectionCount < minimumMembersFor(operation)}
                onClick={() => { onAlignDistribute(operation); onClose() }}
              >
                {operation.label()}
              </MenuItem>
            </Fragment>
          ))}
        </>
      ) : view.kind === 'export' ? (
        multi ? (
          <>
            <ContextMenuBackItem label={tr('editor.menu.export-title-multi', { count })} onBack={() => setView({ kind: 'root' })} />
            <ListDivider />
            {onExportMergedDownload && (
              <MenuItem onClick={() => { onClose(); onExportMergedDownload() }}>
                <ListItemDecorator><FileDownloadRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.download-one-stl')}
              </MenuItem>
            )}
            {onExportSeparateDownload && (
              <MenuItem onClick={() => { onClose(); onExportSeparateDownload() }}>
                <ListItemDecorator><FileDownloadRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.download-separate-stls')}
              </MenuItem>
            )}
            {onExportMergedToLibrary && (
              <MenuItem onClick={() => { onClose(); onExportMergedToLibrary() }}>
                <ListItemDecorator><LibraryAddRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.save-one-stl')}
              </MenuItem>
            )}
            {onExportSeparateToLibrary && (
              <MenuItem onClick={() => { onClose(); onExportSeparateToLibrary() }}>
                <ListItemDecorator><LibraryAddRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.save-separate-stls')}
              </MenuItem>
            )}
            {(onExportGenericThreeMfDownload || onExportGenericThreeMfToLibrary) && <ListDivider />}
            {onExportGenericThreeMfDownload && (
              <MenuItem onClick={() => { onClose(); onExportGenericThreeMfDownload() }}>
                <ListItemDecorator><FileDownloadRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.download-generic-3mf')}
              </MenuItem>
            )}
            {onExportGenericThreeMfToLibrary && (
              <MenuItem onClick={() => { onClose(); onExportGenericThreeMfToLibrary() }}>
                <ListItemDecorator><LibraryAddRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.save-generic-3mf')}
              </MenuItem>
            )}
          </>
        ) : (
          <>
            <ContextMenuBackItem label={tr('editor.menu.export-title')} onBack={() => setView({ kind: 'root' })} />
            <ListDivider />
            {onExportDownload && (
              <MenuItem onClick={() => { onClose(); onExportDownload(key) }}>
                <ListItemDecorator><FileDownloadRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.download-stl')}
              </MenuItem>
            )}
            {onExportToLibrary && (
              <MenuItem onClick={() => { onClose(); onExportToLibrary(key) }}>
                <ListItemDecorator><LibraryAddRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.save-stl')}
              </MenuItem>
            )}
            {onExportProjectDownload && (
              <MenuItem onClick={() => { onClose(); onExportProjectDownload(key) }}>
                <ListItemDecorator><FileDownloadRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.download-3mf-project')}
              </MenuItem>
            )}
            {onExportProjectToLibrary && (
              <MenuItem onClick={() => { onClose(); onExportProjectToLibrary(key) }}>
                <ListItemDecorator><LibraryAddRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.save-3mf-project')}
              </MenuItem>
            )}
            {(onExportGenericThreeMfDownload || onExportGenericThreeMfToLibrary) && <ListDivider />}
            {onExportGenericThreeMfDownload && (
              <MenuItem onClick={() => { onClose(); onExportGenericThreeMfDownload() }}>
                <ListItemDecorator><FileDownloadRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.download-generic-3mf')}
              </MenuItem>
            )}
            {onExportGenericThreeMfToLibrary && (
              <MenuItem onClick={() => { onClose(); onExportGenericThreeMfToLibrary() }}>
                <ListItemDecorator><LibraryAddRoundedIcon /></ListItemDecorator>
                {tr('editor.menu.save-generic-3mf')}
              </MenuItem>
            )}
          </>
        )
      ) : multi ? (
        // Bulk menu for a multi-selection (BambuStudio's multiple-object menu): only
        // actions with real N-object semantics; per-object items live in the single menu.
        <>
          <MenuItem onClick={() => { onDuplicate(key); onClose() }}>
            <ListItemDecorator><ContentCopyRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.duplicate-linked-multi', { count })}
          </MenuItem>
          <MenuItem onClick={() => { onDuplicateIndependent(key); onClose() }}>
            <ListItemDecorator><ContentCopyRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.duplicate-independent-multi', { count })}
          </MenuItem>
          {cloneItem}
          {canAssemble && (
            <MenuItem onClick={() => { onAssemble(); onClose() }}>
              <ListItemDecorator><MergeTypeRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.assemble-objects', { count: assembleCount })}
            </MenuItem>
          )}
          {(onExportMergedDownload || onExportMergedToLibrary || onExportSeparateDownload || onExportSeparateToLibrary
            || onExportGenericThreeMfDownload || onExportGenericThreeMfToLibrary) && (
            <MenuItem onClick={(event) => { event.stopPropagation(); setView({ kind: 'export' }) }}>
              <ListItemDecorator><IosShareRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.export-multi', { count })}
            </MenuItem>
          )}
          <ListDivider />
          {changeMaterialItem}
          {objectSettingsItem}
          {settingsClipboardItems}
          <MenuItem onClick={() => { onSetPrintable(true); onClose() }}>
            <ListItemDecorator><PrintRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.set-printable-multi', { count })}
          </MenuItem>
          <MenuItem onClick={() => { onSetPrintable(false); onClose() }}>
            <ListItemDecorator><PrintDisabledRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.skip-printing-multi', { count })}
          </MenuItem>
          <ListDivider />
          {/* Centring has real N-object semantics: the selection moves as a unit and keeps its
              relative layout (BambuStudio's `Selection::center`), so it belongs here rather than
              being one of the per-object placement items below. */}
          <MenuItem onClick={() => { onCenterOnPlate(); onClose() }}>
            <ListItemDecorator><CenterFocusStrongRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.center-on-plate-multi', { count })}
          </MenuItem>
          <MenuItem onClick={(event) => { event.stopPropagation(); setView({ kind: 'align' }) }}>
            <ListItemDecorator><AlignHorizontalLeftRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.align-distribute')}
          </MenuItem>
          {scaleToPrintVolumeItem}
          {convertUnitItems}
          <ListDivider />
          {mirrorItems}
          {moveToPlateItems}
          <ListDivider />
          {deleteItem}
        </>
      ) : (
        <>
          <MenuItem onClick={() => { onDuplicate(key); onClose() }}>
            <ListItemDecorator><ContentCopyRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.duplicate-linked')}
          </MenuItem>
          <MenuItem onClick={() => { onDuplicateIndependent(key); onClose() }}>
            <ListItemDecorator><ContentCopyRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.duplicate-independent')}
          </MenuItem>
          {cloneItem}
          <MenuItem onClick={() => { onClose(); onFillBedWithCopies(key) }}>
            <ListItemDecorator><GridOnRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.fill-bed')}
          </MenuItem>
          {onMakeIndependent && (
            <MenuItem onClick={() => { onMakeIndependent(key); onClose() }}>
              <ListItemDecorator><CallSplitRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.make-independent')}
            </MenuItem>
          )}
          {onEditText && (
            <MenuItem onClick={() => { onClose(); onEditText(key) }}>
              <ListItemDecorator><TextFieldsRoundedIcon /></ListItemDecorator>
              {tr('editor.part-menu.edit-text')}
            </MenuItem>
          )}
          {onEditSvg && (
            <MenuItem onClick={() => { onClose(); onEditSvg(key) }}>
              <ListItemDecorator><ImageRoundedIcon /></ListItemDecorator>
              {tr('editor.part-menu.edit-svg')}
            </MenuItem>
          )}
          <MenuItem onClick={() => { onClose(); onRename(key) }}>
            <ListItemDecorator><DriveFileRenameOutlineRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.rename')}
          </MenuItem>
          <MenuItem onClick={(event) => { event.stopPropagation(); setView({ kind: 'split' }) }}>
            <ListItemDecorator><CallSplitRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.split')}
          </MenuItem>
          {canAssemble && (
            <MenuItem onClick={() => { onAssemble(); onClose() }}>
              <ListItemDecorator><MergeTypeRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.assemble-objects', { count: assembleCount })}
            </MenuItem>
          )}
          <ListDivider />
          {onReplaceFromLibrary && (
            <MenuItem onClick={() => { onClose(); onReplaceFromLibrary(key) }}>
              <ListItemDecorator><SwapHorizRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.replace-from-library')}
            </MenuItem>
          )}
          {onReplaceFromFile && (
            <MenuItem onClick={() => { onClose(); onReplaceFromFile(key) }}>
              <ListItemDecorator><SwapHorizRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.replace-from-file')}
            </MenuItem>
          )}
          {/* Every route the submenu can offer, or the entry hides while rows behind it are live.
              It listed three of five (missing the project download and both generic-3MF handlers),
              which is inert only while EditorView gates them all on the same two permissions --
              the moment one is gated separately the single-object menu loses Export entirely and
              the multi-object one keeps it, with nothing failing a build. */}
          {(onExportDownload || onExportToLibrary || onExportProjectDownload || onExportProjectToLibrary
            || onExportGenericThreeMfDownload || onExportGenericThreeMfToLibrary) && (
            <MenuItem onClick={(event) => { event.stopPropagation(); setView({ kind: 'export' }) }}>
              <ListItemDecorator><IosShareRoundedIcon /></ListItemDecorator>
              {tr('editor.menu.export')}
            </MenuItem>
          )}
          {canRepair && !multi && (
            <MenuItem disabled={isRepairMarked} onClick={() => { onClose(); onRepairMesh(key) }}>
              <ListItemDecorator><AutoFixHighRoundedIcon /></ListItemDecorator>
              {isRepairMarked ? tr('editor.menu.repair-runs-on-save') : tr('editor.menu.repair-mesh')}
            </MenuItem>
          )}
          <ListDivider />
          {ADDED_PART_SUBTYPES.map((subtype) => (
            <MenuItem key={subtype} onClick={(event) => { event.stopPropagation(); setView({ kind: 'addPart', subtype }) }}>
              <ListItemDecorator><CategoryRoundedIcon /></ListItemDecorator>
              {ADDED_PART_MENU_LABELS[subtype]()}
            </MenuItem>
          ))}
          {(changeMaterialItem || objectSettingsItem || heightRangesItem || layerHeightItem || printableItem) && (
            <>
              <ListDivider />
              {changeMaterialItem}
              {objectSettingsItem}
              {settingsClipboardItems}
              {heightRangesItem}
              {layerHeightItem}
              {printableItem}
            </>
          )}
          <ListDivider />
          <MenuItem onClick={() => { onCenterOnPlate(); onClose() }}>
            <ListItemDecorator><CenterFocusStrongRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.center-on-plate')}
          </MenuItem>
          <MenuItem onClick={() => { onDropToBed(); onClose() }}>
            <ListItemDecorator><VerticalAlignBottomRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.drop-to-bed')}
          </MenuItem>
          <MenuItem onClick={() => { onResetRotation(); onClose() }}>
            <ListItemDecorator><ThreeSixtyRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.reset-rotation')}
          </MenuItem>
          <MenuItem onClick={() => { onResetScale(); onClose() }}>
            <ListItemDecorator><AspectRatioRoundedIcon /></ListItemDecorator>
            {tr('editor.menu.reset-scale')}
          </MenuItem>
          {scaleToPrintVolumeItem}
          {convertUnitItems}
          <ListDivider />
          {mirrorItems}
          {moveToPlateItems}
          <ListDivider />
          {deleteItem}
        </>
      )}
    </Menu>
  )
}

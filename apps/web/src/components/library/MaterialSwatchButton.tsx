/**
 * The material row's swatch trigger in `SliceSettingsPanel`: the material's number, preset and
 * colour name painted on the material's own colour.
 *
 * What a click does depends on whether the printer's loaded materials are available:
 *  - none (a manual profile target, or a printer with nothing loaded for this slot): opens
 *    `MaterialEditDialog` directly, as the row always did.
 *  - available: opens a menu whose first item opens that dialog for a manual pick, followed by
 *    the loaded materials themselves, grouped and rendered like every other loaded-filament
 *    surface (`LoadedMaterialOptionLabel`). Assigning what is already in the printer, the
 *    common case once a printer is selected, is then two clicks, which is why this menu
 *    replaced the dialog's old "Choose from printer" shortcut and its stacked picker Modal.
 *
 * The menu assigns through the caller's controller, so the 3D editor's dirty flag and undo see
 * the edit without the `materialEditListenerRef` detour the removed Modal needed.
 */
import { Box, Dropdown, Menu, MenuButton, Typography } from '@mui/joy'
import type { SxProps } from '@mui/joy/styles/types'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { PresetNameWithBrandMark } from '../BambuBrandMark'
import { LoadedMaterialMenuItems, type LoadedMaterialMenuSource } from './LoadedMaterialMenuItems'
import { filamentTextColor } from '../../lib/filamentColor'
import { useTr } from '../../localization/i18n'

export function MaterialSwatchButton({
  filamentIndex,
  presetName,
  fullPresetName,
  colorName,
  color,
  presetUnmatched,
  selectionProblem,
  selectedMaterialOptionId,
  loadedMaterials,
  onOpenMaterialDialog
}: {
  filamentIndex: number
  /** Preset (or project filament) name shown on the row. */
  presetName: string
  /**
   * The resolved preset's FULL name including the `@<printer>` variant portion, for the tooltip:
   * the row label strips it for space, and nothing else in the app surfaced it (BambuStudio shows
   * it in its preset combo). Null falls back to the display name.
   */
  fullPresetName?: string | null
  colorName: string
  /** Normalized hex the row is painted with. */
  color: string
  /** No slicing preset matched this filament: the row warns and the tooltip says to pick one. */
  presetUnmatched: boolean
  /** A missing or lapsed selection must be visible on the row, not only on disabled Slice. */
  selectionProblem: 'unavailable' | 'unselected' | null
  /** Currently-assigned material option, so the menu can mark it. */
  selectedMaterialOptionId: string | null
  /** Null (or empty) when no printer material is on offer: the click then opens the dialog. */
  loadedMaterials: LoadedMaterialMenuSource | null
  onOpenMaterialDialog: () => void
}) {
  const { tr } = useTr()
  const menuMaterials = loadedMaterials && loadedMaterials.groups.length > 0 ? loadedMaterials : null
  const index = filamentIndex + 1
  const presetLabel = fullPresetName ?? presetName
  let title: string
  if (selectionProblem === 'unavailable') {
    title = tr('library.material-swatch.title-unavailable', { index })
  } else if (selectionProblem === 'unselected') {
    title = tr('library.material-swatch.title-unselected', { index })
  } else if (presetUnmatched) {
    title = tr('library.material-swatch.title-unmatched')
  } else if (menuMaterials) {
    title = tr('library.material-swatch.title-change', { preset: presetLabel, color: colorName })
  } else {
    title = tr('library.material-swatch.title-edit', { preset: presetLabel, color: colorName })
  }
  let label: string
  if (selectionProblem === 'unavailable') {
    label = tr('library.material-swatch.label-unavailable', { index })
  } else if (selectionProblem === 'unselected') {
    label = tr('library.material-swatch.label-unselected', { index })
  } else if (menuMaterials) {
    label = tr('library.material-swatch.label-change', { index, preset: presetName, color: colorName })
  } else {
    label = tr('library.material-swatch.label-edit', { index, preset: presetName, color: colorName })
  }
  const rowSx: SxProps = {
    appearance: 'none',
    // The narrowest it gets before the row wraps: a phone's editor row also holds the drag handle, a
    // nozzle picker and three buttons, and must stay on one line.
    flex: '1 1 88px',
    minWidth: 0,
    // Explicit height, and no Joy Button min-height under it, so the row keeps the height of the
    // inputs beside it in both renderings (plain button and MenuButton).
    height: 'var(--Input-minHeight, 2.25rem)',
    minHeight: 0,
    px: 1,
    py: 0,
    borderRadius: 'sm',
    border: (theme) => `1px solid ${theme.vars.palette.divider}`,
    background: color,
    color: filamentTextColor(null, color),
    // The warning glyph must read against the FILAMENT colour, not Joy's plain-variant icon colour.
    '--Icon-color': 'currentColor',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 0.75,
    overflow: 'hidden',
    // Border-only hover feedback, deliberately no scale: the row anchors the menu, so growing it
    // on hover shifted the open menu as the pointer travelled from the swatch into it.
    transition: 'border-color 80ms ease',
    // Repeats `background` because Joy's Button (the MenuButton root) paints its own hover fill.
    '&:hover': { background: color, borderColor: 'primary.outlinedBorder' },
    '&:focus-visible': {
      outline: (theme) => `2px solid ${theme.vars.palette.focusVisible}`,
      outlineOffset: 2
    }
  }
  const content = (
    <>
      <Typography level="body-xs" sx={{ fontWeight: 700, lineHeight: 1, color: 'inherit', flexShrink: 0 }}>
        {filamentIndex + 1}
      </Typography>
      {/* The vendor prefix renders as Bambu's mark, as it does in the preset picker and in
          BambuStudio itself. It matters more here than there: this row is the narrowest surface
          the preset name appears on, and it shares that width with the colour name. `aria-label`
          above still spells "Bambu" out, so nothing is lost to a screen reader. */}
      <Typography level="body-xs" fontWeight="md" noWrap sx={{ color: 'inherit' }}>
        <PresetNameWithBrandMark name={presetName} /> · {colorName}
      </Typography>
      {/* Positioned by a Joy wrapper: `sx` on a Material icon runs through the Material style
          engine, which this Joy-only app gives no theme, and throws at render. */}
      {(presetUnmatched || selectionProblem) && (
        <Box sx={{ ml: 'auto', flexShrink: 0, display: 'inline-flex' }}>
          <WarningAmberRoundedIcon fontSize="small" />
        </Box>
      )}
    </>
  )
  if (!menuMaterials) {
    return (
      <Box component="button" type="button" onClick={onOpenMaterialDialog} title={title} aria-label={label} sx={rowSx}>
        {content}
      </Box>
    )
  }
  return (
    <Dropdown>
      <MenuButton variant="plain" color="neutral" title={title} aria-label={label} sx={rowSx}>
        {content}
      </MenuButton>
      <Menu
        placement="bottom-start"
        // The row renders inside a Modal (the slice dialog) or above the 3D editor; Joy's tooltip
        // layer is the only built-in one that beats `modal`.
        sx={{ zIndex: (theme) => theme.zIndex.tooltip, minWidth: 280, maxWidth: 'calc(100vw - 32px)', maxHeight: '60vh', overflowY: 'auto' }}
      >
        <LoadedMaterialMenuItems
          loaded={loadedMaterials!}
          manualLabel={tr('library.material-swatch.choose-manually')}
          onChooseManually={onOpenMaterialDialog}
          selectedMaterialOptionId={selectedMaterialOptionId}
        />
      </Menu>
    </Dropdown>
  )
}

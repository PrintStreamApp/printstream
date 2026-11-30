/**
 * Two-option segmented toggle for the library/print-picker search scope: "This folder" vs
 * "All folders", with the active option lit (solid). Wherever there is room, both options are
 * shown so the control reads as a switch, not a single state label.
 *
 * Where the search field is too narrow for both options AND its placeholder (a long translation, a
 * phone), the toolbar's fit selectors swap in a compact form: one dropdown naming the active scope,
 * the same way the toolbar folds sort, grouping and filters into one control. Its chevron is what
 * keeps it reading as a choice rather than a state label.
 */
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown'
import { Chip, Dropdown, Menu, MenuButton, MenuItem, Stack } from '@mui/joy'
import type { SearchEndDecoratorFit } from '../DirectoryToolbar'
import { useTr } from '../../localization/i18n'

export interface SearchScopeToggleProps {
  allFolders: boolean
  onChange: (allFolders: boolean) => void
  /**
   * The search toolbar's fit selectors (from a function `searchEndDecorator`). Without them only
   * the full two-option form renders.
   */
  fit?: SearchEndDecoratorFit
}

export function SearchScopeToggle({ allFolders, onChange, fit }: SearchScopeToggleProps) {
  const { tr } = useTr()
  const allFoldersLabel = tr('library.search-scope.all-folders')
  const thisFolderLabel = tr('library.search-scope.this-folder')
  return (
    <>
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ flexShrink: 0, ...(fit ? { [fit.whenCompact]: { display: 'none' } } : null) }}
        role="group"
        aria-label={tr('library.search-scope.label')}
      >
        <Chip
          size="sm"
          variant={allFolders ? 'solid' : 'soft'}
          color="neutral"
          onClick={() => onChange(true)}
          slotProps={{ action: { 'aria-pressed': allFolders } }}
        >
          {allFoldersLabel}
        </Chip>
        <Chip
          size="sm"
          variant={allFolders ? 'soft' : 'solid'}
          color="neutral"
          onClick={() => onChange(false)}
          slotProps={{ action: { 'aria-pressed': !allFolders } }}
        >
          {thisFolderLabel}
        </Chip>
      </Stack>
      {fit && (
        // The group names the control ("Search scope") and the button's own text names the
        // current scope, so a screen reader hears both, as with the full form's group of chips.
        <Stack
          direction="row"
          role="group"
          aria-label={tr('library.search-scope.label')}
          sx={{ display: 'none', [fit.whenCompact]: { display: 'flex' }, flexShrink: 0 }}
        >
          <Dropdown>
            <MenuButton
              size="sm"
              variant="soft"
              color="neutral"
              endDecorator={<ArrowDropDownIcon />}
              sx={{
                // Sized like the chips it replaces so the search field keeps its height.
                '--Button-minHeight': '1.5rem',
                '--Button-gap': '0.125rem',
                borderRadius: 'xl',
                px: 1,
                py: 0,
                fontSize: 'sm',
                fontWeight: 'md'
              }}
            >
              {allFolders ? allFoldersLabel : thisFolderLabel}
            </MenuButton>
            {/* zIndex tooltip, like the toolbar's own panels: the print picker renders this inside a
                modal dialog, which sits above Joy's default popup layer. */}
            <Menu placement="bottom-end" size="sm" sx={{ zIndex: (theme) => theme.zIndex.tooltip }}>
              <MenuItem role="menuitemradio" aria-checked={allFolders} selected={allFolders} onClick={() => onChange(true)}>
                {allFoldersLabel}
              </MenuItem>
              <MenuItem role="menuitemradio" aria-checked={!allFolders} selected={!allFolders} onClick={() => onChange(false)}>
                {thisFolderLabel}
              </MenuItem>
            </Menu>
          </Dropdown>
        </Stack>
      )}
    </>
  )
}

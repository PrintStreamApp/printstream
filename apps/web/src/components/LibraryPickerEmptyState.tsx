/**
 * Empty-state placeholder for the library file pickers (print-from-library, library
 * file picker, orders), mirroring the library view's placeholders. Favorites-aware:
 * shows a "no favorites" message when the favorites filter is on, a "no matches" message
 * while searching, and a generic "no files" message otherwise.
 */
import InventoryRoundedIcon from '@mui/icons-material/Inventory2Rounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import StarBorderRoundedIcon from '@mui/icons-material/StarBorderRounded'
import { EmptyState } from './EmptyState'
import { useTr } from '../localization/i18n'

export function LibraryPickerEmptyState({
  favoritesOnly = false,
  searching = false
}: {
  favoritesOnly?: boolean
  searching?: boolean
}) {
  const { tr } = useTr()
  if (favoritesOnly) {
    return (
      <EmptyState
        icon={<StarBorderRoundedIcon />}
        title={tr('library.picker.no-favorites-title')}
        description={tr('library.picker.no-favorites-description')}
      />
    )
  }
  if (searching) {
    return (
      <EmptyState
        icon={<SearchRoundedIcon />}
        title={tr('library.picker.no-matches-title')}
        description={tr('library.picker.no-matches-description')}
      />
    )
  }
  return (
    <EmptyState
      icon={<InventoryRoundedIcon />}
      title={tr('library.picker.no-files-title')}
      description={tr('library.picker.no-files-description')}
    />
  )
}

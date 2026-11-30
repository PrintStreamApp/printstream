/** Searchable grouped tag picker shared by filter facets and assignment forms. */
import { AutocompleteOption, ListItemDecorator, Chip, FormControl, FormLabel } from '@mui/joy'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import CircleIcon from '@mui/icons-material/Circle'
import { compareTags, type WorkspaceTag } from '@printstream/shared'
import { useMemo } from 'react'
import { useTr } from '../../localization/i18n'
import { DeferredKeyboardAutocomplete } from '../DeferredKeyboardAutocomplete'

export function TagPicker({ tags, value, onChange, label, disabled = false }: {
  tags: WorkspaceTag[]
  value: string[]
  onChange: (ids: string[]) => void
  label?: string
  disabled?: boolean
}) {
  const { tr } = useTr()
  const options = useMemo(() => [...tags].sort(compareTags), [tags])
  return (
    <FormControl>
      <FormLabel>{label ?? tr('tags.label')}</FormLabel>
      <DeferredKeyboardAutocomplete
        multiple disableCloseOnSelect slotProps={{ listbox: { disablePortal: true } }} size="sm" disabled={disabled}
        options={options} value={options.filter((tag) => value.includes(tag.id))}
        onChange={(_event, selected) => onChange(selected.map((tag) => tag.id))}
        getOptionLabel={(tag) => tag.name}
        groupBy={(tag) => tag.group || tr('tags.ungrouped')}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        placeholder={tr('tags.search-tags')}
        renderOption={(props, tag, { selected }) => (
          <AutocompleteOption {...props} key={tag.id}>
            <ListItemDecorator>{selected ? <CheckRoundedIcon fontSize="small" /> : null}</ListItemDecorator>
            <CircleIcon style={{ color: tag.color, fontSize: 12 }} />{tag.name}
          </AutocompleteOption>
        )}
        renderTags={(selected, getTagProps) => selected.map((tag, index) => (
          <Chip {...getTagProps({ index })} key={tag.id} size="sm" sx={{ maxWidth: '100%' }} startDecorator={<CircleIcon style={{ color: tag.color, fontSize: 10 }} />}>{tag.name}</Chip>
        ))}
      />
    </FormControl>
  )
}

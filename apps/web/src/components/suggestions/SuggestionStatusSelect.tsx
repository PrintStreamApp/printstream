/**
 * Platform-admin control for re-triaging a suggestion: a compact select
 * styled like the status chip, listing every suggestion status.
 */
import { Option, Select } from '@mui/joy'
import {
  suggestionStatusSchema,
  type SuggestionStatus
} from '@printstream/shared'
import { SUGGESTION_STATUS_COLORS, suggestionStatusLabel } from './suggestionStatusColors'
import { useTr } from '../../localization/i18n'

export function SuggestionStatusSelect({
  status,
  disabled = false,
  onChange
}: {
  status: SuggestionStatus
  disabled?: boolean
  onChange: (status: SuggestionStatus) => void
}) {
  const { tr } = useTr()
  return (
    <Select
      size="sm"
      variant="soft"
      color={SUGGESTION_STATUS_COLORS[status]}
      value={status}
      disabled={disabled}
      aria-label={tr('suggestions.status-label')}
      // The listbox otherwise inherits the (narrow) trigger width and the
      // theme ellipsizes options; size it to its content instead.
      slotProps={{
        listbox: {
          modifiers: [{ name: 'equalWidth', enabled: false }],
          sx: { width: 'max-content' }
        }
      }}
      onChange={(_event, next) => {
        if (next && next !== status) onChange(next)
      }}
    >
      {suggestionStatusSchema.options.map((option) => (
        <Option key={option} value={option}>
          {suggestionStatusLabel(option)}
        </Option>
      ))}
    </Select>
  )
}

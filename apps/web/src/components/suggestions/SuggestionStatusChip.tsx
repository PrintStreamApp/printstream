/**
 * Status chip for suggestion board posts.
 */
import { Chip } from '@mui/joy'
import { type SuggestionStatus } from '@printstream/shared'
import { SUGGESTION_STATUS_COLORS, suggestionStatusLabel } from './suggestionStatusColors'
import { useTr } from '../../localization/i18n'

export function SuggestionStatusChip({ status }: { status: SuggestionStatus }) {
  // Re-renders the chip when the language changes.
  useTr()
  return (
    <Chip size="sm" variant="soft" color={SUGGESTION_STATUS_COLORS[status]}>
      {suggestionStatusLabel(status)}
    </Chip>
  )
}

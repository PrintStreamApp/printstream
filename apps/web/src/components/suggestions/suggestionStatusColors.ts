/**
 * Suggestion status → Joy color mapping, shared by the status chip and the
 * admin status selector, and the status labels in the current language. The
 * English labels match the shared contract (`suggestionStatusLabels`), which
 * notification copy still uses.
 */
import type { ColorPaletteProp } from '@mui/joy'
import type { SuggestionStatus } from '@printstream/shared'
import { tr } from '../../localization/i18n'

const SUGGESTION_STATUS_LABELS: Record<SuggestionStatus, () => string> = {
  open: () => tr('suggestions.status.open'),
  investigating: () => tr('suggestions.status.investigating'),
  planned: () => tr('suggestions.status.planned'),
  'in-progress': () => tr('suggestions.status.in-progress'),
  completed: () => tr('suggestions.status.completed'),
  declined: () => tr('suggestions.status.declined'),
  'not-possible': () => tr('suggestions.status.not-possible')
}

/** A suggestion status's label in the current language. */
export function suggestionStatusLabel(status: SuggestionStatus): string {
  return SUGGESTION_STATUS_LABELS[status]()
}

export const SUGGESTION_STATUS_COLORS: Record<SuggestionStatus, ColorPaletteProp> = {
  open: 'neutral',
  investigating: 'warning',
  planned: 'primary',
  'in-progress': 'primary',
  completed: 'success',
  declined: 'neutral',
  'not-possible': 'danger'
}

/**
 * The look of a `Card` that is itself one button: for a card with exactly one
 * action, where a separate button inside it would only shrink the target.
 *
 * Pair it with `component="button"`, a right-side chevron, and an `aria-label`
 * saying what opening it does.
 */
export const cardButtonSx = {
  textAlign: 'left',
  cursor: 'pointer',
  transition: 'background-color 0.2s ease, border-color 0.2s ease, transform 0.2s ease',
  '&:hover': {
    backgroundColor: 'background.level1',
    borderColor: 'primary.softColor'
  },
  '&:focus-visible': {
    outline: '2px solid',
    outlineColor: 'focusVisible',
    outlineOffset: '2px'
  }
} as const

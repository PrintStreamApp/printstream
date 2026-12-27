/**
 * A clamped numeric field, shared by the editor's tool panels and the colour mixing dialog.
 *
 * Clamps on COMMIT rather than on every keystroke: clamping as you type makes an empty field jump to
 * the minimum and a "10" typed toward "100" impossible to enter. The field's arrows commit at once, and so
 * does Enter.
 *
 * The displayed text is LOCAL state rather than a `key` remount, because a remount only happens when
 * the committed value changes -- so any entry that clamps back to the current value (typing 1 into a
 * field already at its 3mm minimum, or typing letters) left the invalid text on screen disagreeing
 * with the geometry, with no way to resync short of entering a different number.
 *
 * Extracted from the text tool because the SVG panel re-solved the same problem the naive way and
 * got it wrong: a controlled `type="number"` whose handler REJECTS anything not already valid never
 * moves its state, so React restores the DOM value and the keystroke vanishes. Any value that has to
 * be typed THROUGH an invalid one is then unreachable -- 0.6 must pass through "0", and the field
 * cannot even be cleared to start again. Use this wherever a number has to stay within limits.
 */
import { useState, type ReactNode } from 'react'
import { FormControl, FormLabel, Input } from '@mui/joy'
import { isNumberFieldStep } from '../lib/numberFieldStep'

export function ClampedNumberField({ label, isLabelHidden = false, value, limits, step = 0.1, isInteger = false, size = 'sm', endDecorator, onChange }: {
  label: string
  /** Name the field for a screen reader only, where a heading already names a whole column. */
  isLabelHidden?: boolean
  value: number
  limits: { min: number; max: number }
  /** The spinner's increment. Sizes in whole millimetres want 1; thicknesses want the default. */
  step?: number
  /** Round what is typed to a whole number. */
  isInteger?: boolean
  size?: 'sm' | 'md'
  /** The unit shown at the end of the field. */
  endDecorator?: ReactNode
  onChange: (value: number) => void
}) {
  const [draft, setDraft] = useState(`${value}`)
  // Follows the committed value while the user is not typing: the panel can change it from
  // elsewhere, notably reopening the tool on saved text.
  const [lastValue, setLastValue] = useState(value)
  if (lastValue !== value) {
    setLastValue(value)
    setDraft(`${value}`)
  }

  const commit = (text: string): void => {
    const parsed = Number.parseFloat(text)
    const next = Number.isFinite(parsed)
      ? Math.min(Math.max(isInteger ? Math.round(parsed) : parsed, limits.min), limits.max)
      : value
    setDraft(`${next}`)
    if (next !== value) onChange(next)
  }

  return (
    <FormControl size={size}>
      {!isLabelHidden && <FormLabel>{label}</FormLabel>}
      <Input
        size={size}
        type="number"
        value={draft}
        endDecorator={endDecorator}
        slotProps={{ input: { min: limits.min, max: limits.max, step, 'aria-label': label } }}
        onChange={(event) => (isNumberFieldStep(event) ? commit : setDraft)(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') commit(draft) }}
        onBlur={() => commit(draft)}
      />
    </FormControl>
  )
}

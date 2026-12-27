/**
 * What a settings field should do when focus leaves it: an empty box, or a number outside its limits.
 *
 * OWNS one decision, kept out of the component so it can be reasoned about and tested directly: an
 * empty NUMERIC value must not stand as a pending change, because it never reaches the file.
 * `settings-value-guard.ts` refuses it at the write boundary (BambuStudio's scalar deserialiser
 * fails on `""`, `set_deserialize` throws, and the throw abandons every key the loader had not yet
 * applied), so a blank box showed a modified-value badge for an edit that was going to be dropped.
 * Reverting is the honest answer, and it matches what the value already is on disk.
 *
 * A TEXT option is deliberately excluded: `ConfigOptionString` accepts an empty value and clearing
 * a custom gcode field is a real edit, so reverting there would refuse something legitimate.
 *
 * A number outside the option's limits moves to the nearest one, as BambuStudio's fields do.
 *
 * This fires on BLUR only. Clearing the box mid-edit has to keep working, or the field cannot be
 * retyped.
 */

/**
 * The value to restore, or null to leave the field as the user left it.
 *
 * `editStartValue` is the value as it stood when the field took focus, NOT the most recent non-empty
 * value. That distinction is the whole correctness of this: every keystroke round-trips through the
 * parent, so a "last non-empty" ref advances to each intermediate, and clearing a box after typing
 * and reconsidering would commit the abandoned intermediate rather than restoring what was there.
 * Null when the field was already empty on focus, in which case there is nothing to restore.
 */
export function settingFieldBlurRestore(
  value: string,
  editStartValue: string | null | undefined,
  isNumeric: boolean
): string | null {
  if (!isNumeric) return null
  if (value.trim() !== '') return null
  if (editStartValue == null || editStartValue.trim() === '') return null
  return editStartValue
}

/**
 * The nearest allowed value, or null when the entry is fine as it stands.
 *
 * Only an EDITED value is judged: passing through a field must not rewrite what a project already
 * holds. A list, or anything else that is not one plain number or percentage, is left alone.
 */
export function settingFieldBlurClamp(
  value: string,
  editStartValue: string | null | undefined,
  limits: { min?: number; max?: number }
): string | null {
  const entry = /^\s*(-?\d*\.?\d+)\s*(%?)\s*$/.exec(value)
  if (!entry || value === editStartValue) return null
  const number = Number.parseFloat(entry[1]!)
  const clamped = Math.min(Math.max(number, limits.min ?? -Infinity), limits.max ?? Infinity)
  return clamped === number ? null : `${clamped}${entry[2]}`
}

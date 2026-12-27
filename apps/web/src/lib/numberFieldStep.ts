/**
 * Tells an arrow step in a number field apart from typing.
 *
 * A field that waits for Enter while a number is typed must still follow its arrows at once, whether
 * they are the arrow keys, the small buttons or a held press: each step is already a whole number.
 */
import type { ChangeEvent } from 'react'

/**
 * Whether this change came from a step. Typing, deleting and pasting all say so in `inputType`.
 * For a step Chromium and WebKit send an event without one, and Firefox calls it a replacement.
 */
export function isNumberFieldStep(event: ChangeEvent<HTMLInputElement>): boolean {
  const native = event.nativeEvent as Event & { inputType?: string }
  if (native.type !== 'input') return false
  return !native.inputType || native.inputType === 'insertReplacementText'
}

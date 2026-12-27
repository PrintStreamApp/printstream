/**
 * What the browser tells about the device itself: its kind and its memory.
 */

/**
 * Whether this is a phone or tablet, whatever is used to point at the moment.
 *
 * For the G-code preview's size limit only, which is about a tablet's memory: with a mouse or a
 * trackpad attached a tablet reports a fine pointer, and the memory is still a tablet's. Anything
 * about how the user points or types belongs to `useTouchPointer`.
 *
 * The system is asked for as well as the touch points, so a computer with a touch screen keeps the
 * higher limit. An iPad says it is a Mac; no Mac has a touch screen, so the touch points tell.
 */
export function isPhoneOrTablet(): boolean {
  if (typeof navigator === 'undefined' || !(navigator.maxTouchPoints > 0)) return false
  return /Android|iPhone|iPad|iPod|Macintosh/i.test(navigator.userAgent ?? '')
}

/**
 * The device's memory in gigabytes as the browser reports it, rounded to a power of two, or null.
 *
 * Only Chromium browsers report it, and only over HTTPS or on localhost, so a self-hosted site
 * opened over plain HTTP gets null too. It is the whole device's memory, not what is free.
 */
export function reportedMemoryGigabytes(): number | null {
  if (typeof navigator === 'undefined') return null
  const { deviceMemory } = navigator as Navigator & { deviceMemory?: unknown }
  return typeof deviceMemory === 'number' && deviceMemory > 0 ? deviceMemory : null
}

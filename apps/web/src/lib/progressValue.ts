/**
 * The shared rule for reading a progress indicator's `value`, used by both
 * `components/ProgressBar` and `components/ProgressSpinner`.
 *
 * It exists so determinacy is DERIVED in exactly one place. Joy's progress
 * components take the size of an indeterminate indicator's moving segment from
 * the same `value` prop a determinate one uses for its position, so a value of
 * `0` alongside `determinate={false}` renders a zero-width segment -- an
 * indicator that animates nothing. Callers therefore never state determinacy;
 * they hand over a number or nothing, and this decides.
 */

/**
 * Returns the percentage to render, or `null` when the work is running with no
 * usable extent (absent, or a non-finite number from a bad division) and the
 * indicator should be indeterminate.
 *
 * Clamps to 0-100 because Joy renders the value straight into a CSS width: a
 * stale total or a server rounding to `100.4` would otherwise overflow the track.
 */
export function resolveProgressPercent(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, value))
}

/**
 * The narrowest an in-flight part is drawn, in percent of the track, so work
 * that has just started (0-1%, or still heating) does not read as nothing
 * happening.
 */
export const IN_FLIGHT_MIN_PERCENT = 4

/** How a determinate bar with an in-flight part is drawn; see `resolveInFlightFill`. */
export interface InFlightFill {
  /** Width of the whole fill, 0-100 of the track, widened to show the in-flight minimum. */
  fillPercent: number
  /** Share of the FILL (not the track) that is settled and drawn solid, 0-100. */
  settledShareOfFill: number
}

/**
 * Lays out a fill whose part from `from` up to `value` is still under way.
 *
 * The fill is widened so the in-flight part is at least `IN_FLIGHT_MIN_PERCENT`
 * wide; the reported value is the caller's to announce, not this width. Returns
 * null when there is nothing to draw in flight: no usable `value` (the bar is
 * indeterminate) or no usable `from`.
 */
export function resolveInFlightFill(
  value: number | null | undefined,
  from: number | null | undefined
): InFlightFill | null {
  const percent = resolveProgressPercent(value)
  const settled = resolveProgressPercent(from)
  if (percent == null || settled == null) return null

  const fillPercent = Math.max(percent, Math.min(100, settled + IN_FLIGHT_MIN_PERCENT))
  const settledShareOfFill = fillPercent > 0 ? Math.min(100, (settled / fillPercent) * 100) : 0
  return { fillPercent, settledShareOfFill }
}

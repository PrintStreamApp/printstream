/**
 * How the G-code preview writes a layer's time: the Layer time view's legend and the move readout.
 *
 * Finer than the durations elsewhere, which round to whole minutes past the first: neighbouring
 * steps of the legend's ramp are often seconds apart, and rounded they read as the same step twice.
 */
import { formatDurationSeconds, formatElapsedSeconds } from '../../../lib/time'

/** Under ten seconds with a tenth, then in minutes and seconds, and from an hour up in hours and minutes. */
export function formatLayerTime(seconds: number, locale: string): string {
  if (seconds < 10) return `${seconds.toFixed(1)} s`
  if (seconds < 3600) return formatElapsedSeconds(Math.round(seconds), locale)
  return formatDurationSeconds(seconds, locale)
}

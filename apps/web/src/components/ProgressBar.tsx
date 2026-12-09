/**
 * The app's linear progress indicator: the ONE way a surface shows "this is
 * running" and, when it can, how far along it is.
 *
 * Owns three things every caller used to hand-roll, two of which they got wrong:
 *
 * 1. **Determinacy.** A caller supplies `value` or it does not; there is no
 *    `determinate` prop to disagree with it. Joy sizes the moving segment of an
 *    indeterminate bar from `--LinearProgress-percent`, which it reads off the
 *    `value` prop (its default of `25` is a quarter-width segment, not a
 *    position). So the widespread `determinate={x != null} value={x ?? 0}` pair
 *    animated a ZERO-WIDTH segment across the track: the bar looked dead exactly
 *    when it needed to look busy. Passing `value` through only when it is a real
 *    number makes that combination unrepresentable.
 * 2. **Tweening.** Reported values arrive in discrete hops (a WS status frame, an
 *    upload chunk). The fill transitions between them so progress reads as motion.
 * 3. **`prefers-reduced-motion`.** The determinate tween is dropped outright. The
 *    indeterminate cycle is gentled, not removed: it is the only thing telling the
 *    user the work is alive, so removing it reproduces the dead-bar symptom above.
 *    WCAG 2.2.2 exempts loading indicators from pause/stop/hide for this reason.
 *
 * A determinate bar can also mark part of its fill as IN FLIGHT (`inFlight`): work
 * that is under way and still moving, such as a copy on a printer, drawn as
 * diagonal stripes that travel along the bar, after a solid settled part. The
 * stripes stop (but stay) when the work is paused and under reduced motion, since
 * the moving percentage already says the work is alive.
 *
 * Counterpart for busy states with no room for a bar: `ProgressSpinner`.
 */
import { LinearProgress } from '@mui/joy'
import type { LinearProgressProps } from '@mui/joy'
import { resolveInFlightFill, resolveProgressPercent } from '../lib/progressValue'

/**
 * Tween applied to the determinate fill. Long enough to read as movement between
 * two status frames, short enough that a fast upload's bar is not lagging behind
 * the percentage rendered beside it.
 */
const DETERMINATE_TWEEN_MS = 320

/**
 * Slower and linear rather than Joy's 2.5s ease-in-out, which reads as a swoosh.
 * Motion is kept under reduced-motion (see the module header) but loses its
 * acceleration, so it registers as "alive" without drawing the eye.
 */
const REDUCED_MOTION_CIRCULATION = '4s linear 0s infinite normal none running'

/** Side of one stripe tile, and how far the stripes travel per cycle. */
const IN_FLIGHT_STRIPE_TILE_PX = 12

/** One tile per second: noticeable motion that does not pull the eye off the rest of the page. */
const IN_FLIGHT_STRIPE_CYCLE = '1s'

/**
 * The light stripes laid over the fill colour: the palette's white, mostly
 * transparent, so they only lighten whatever accent the theme gives the fill.
 */
const IN_FLIGHT_STRIPE_COLOR = 'color-mix(in srgb, var(--joy-palette-common-white) 25%, transparent)'
const IN_FLIGHT_STRIPES = [
  'linear-gradient(45deg',
  `${IN_FLIGHT_STRIPE_COLOR} 25%`,
  'transparent 25%',
  'transparent 50%',
  `${IN_FLIGHT_STRIPE_COLOR} 50%`,
  `${IN_FLIGHT_STRIPE_COLOR} 75%`,
  'transparent 75%',
  'transparent)'
].join(', ')

/** The part of a determinate bar that is still under way; see the module header. */
export interface ProgressBarInFlight {
  /** Where the settled, solid part ends, 0-100 on the same scale as `value`. The stripes run from here to `value`. */
  from: number
  /** True to hold the stripes still, for work that is paused rather than moving. */
  paused?: boolean
}

export interface ProgressBarProps extends Omit<LinearProgressProps, 'determinate' | 'value'> {
  /**
   * Percentage 0-100, or `null`/`undefined` when the work is running but its
   * extent is unknown, which renders the indeterminate cycle. Never coerce an
   * unknown value to `0`: that is a claim the work has not started, and it is
   * what made these bars render empty.
   */
  value?: number | null
  /** Marks `inFlight.from` up to `value` as work under way. Ignored when the bar is indeterminate. */
  inFlight?: ProgressBarInFlight | null
}

/**
 * Styles that paint a determinate fill as a solid settled part followed by
 * travelling stripes, on the single `::before` Joy draws, so the fill keeps one
 * width and the tween applies to the whole of it.
 *
 * @param settledShareOfFill How much of the FILL is solid, 0-100 (`resolveInFlightFill`).
 */
function inFlightFillSx(settledShareOfFill: number, paused: boolean) {
  const tile = `${IN_FLIGHT_STRIPE_TILE_PX}px`

  return {
    '@keyframes printstream-progress-in-flight': {
      from: { backgroundPosition: `0 0, ${tile} 0` },
      to: { backgroundPosition: '0 0, 0 0' }
    },
    '&::before': {
      backgroundImage: `linear-gradient(currentColor, currentColor), ${IN_FLIGHT_STRIPES}`,
      backgroundSize: `${settledShareOfFill}% 100%, ${tile} ${tile}`,
      backgroundRepeat: 'no-repeat, repeat',
      backgroundPosition: '0 0, 0 0',
      animation: `printstream-progress-in-flight ${IN_FLIGHT_STRIPE_CYCLE} linear infinite`,
      animationPlayState: paused ? 'paused' : 'running',
      '@media (prefers-reduced-motion: reduce)': { animation: 'none' }
    }
  } as const
}

export function ProgressBar({ value, inFlight, sx, ...props }: ProgressBarProps) {
  const resolved = resolveProgressPercent(value)
  const determinate = resolved != null

  // An in-flight fill may be drawn wider than the value, so work at 0% still shows;
  // assistive tech is still told the real value.
  const inFlightFill = inFlight ? resolveInFlightFill(resolved, inFlight.from) : null
  const percent = inFlightFill ? inFlightFill.fillPercent : resolved

  return (
    <LinearProgress
      determinate={determinate}
      // Omitted entirely when indeterminate so Joy applies its own segment width.
      {...(percent != null ? { value: percent } : {})}
      {...(inFlightFill && resolved != null ? { 'aria-valuenow': Math.round(resolved) } : {})}
      sx={[
        determinate
          ? {
              '&::before': {
                transition: `inline-size ${DETERMINATE_TWEEN_MS}ms ease-out`,
                '@media (prefers-reduced-motion: reduce)': { transition: 'none' }
              }
            }
          : {
              '@media (prefers-reduced-motion: reduce)': {
                '--LinearProgress-circulation': REDUCED_MOTION_CIRCULATION
              }
            },
        inFlightFill ? inFlightFillSx(inFlightFill.settledShareOfFill, inFlight?.paused === true) : {},
        ...(Array.isArray(sx) ? sx : [sx])
      ]}
      {...props}
    />
  )
}

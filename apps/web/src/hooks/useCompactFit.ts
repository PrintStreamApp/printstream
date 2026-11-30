/**
 * Switches a row to its compact form only when its full form genuinely does not fit.
 *
 * The problem this solves is one a breakpoint cannot: whether a header's actions fit beside its
 * heading, or a toolbar button's label fits inside it, depends on the words, and the words depend
 * on the language. A media query tuned for English either compacts English where it fits, or lets
 * Japanese and German break a heading mid-word and truncate labels into half-words. So the row is
 * MEASURED: it tries its full form, and falls back to the compact one only when the full form
 * overflows.
 *
 * Both forms are measured inside one layout pass, before React re-renders, so the form that loses
 * never reaches the screen and there is no width to remember between renders (which is what makes
 * a "re-expand once there is room" rule flip-flop). That is why layout is driven by an ATTRIBUTE
 * this hook writes, not by the returned `compact` value: the caller styles its compact form with
 * the `whenCompact` selector and the full form with `whenFull`, and renders BOTH (the hidden one is
 * `display: none`, so it is out of the accessibility tree too). The returned `compact` is only for
 * what must change in what is rendered rather than how it looks, such as a tooltip naming an
 * action whose label is hidden.
 *
 * Each call scopes its selectors to its own element by id, so fit regions may nest or sit side by
 * side without one switching the other.
 *
 * The measuring, observing and font-reload machinery is `useFittedLevel`, shared with
 * `useFittedNavDensity` (the desktop tab row's longer ladder of density levels).
 */
import { useId } from 'react'
import { useFittedLevel } from './useFittedLevel'

/** The attribute naming the fit region, so its selectors cannot match another region's. */
const FIT_ID_ATTRIBUTE = 'data-compact-fit'
/**
 * The attribute this hook writes: `compact` while the compact form is shown, `stacked` while a
 * stackable row shows its full form wrapped (see `stackWhenCompactOverflows`), absent otherwise.
 */
const FIT_LEVEL_ATTRIBUTE = 'data-compact-fit-level'

/**
 * The default fit test: the element shows all of its content without horizontal overflow. Suits a
 * `nowrap` row whose children do not shrink, which is how a full form should be laid out so an
 * overflow shows up in `scrollWidth` instead of being absorbed by wrapping or squeezing.
 *
 * The +1 absorbs sub-pixel layout, which otherwise reports a row that fits exactly as overflowing.
 */
export function showsAllContent(element: HTMLElement): boolean {
  return element.scrollWidth <= element.clientWidth + 1
}

/**
 * Fit test for a row whose full form keeps its text in one truncating child: the row fits while
 * no element marked with `truncationProbeProps` is cutting its text short. Use it where the row
 * itself never overflows because the label shrinks first (a bounded toolbar button).
 */
export function hasNoTruncatedProbe(element: HTMLElement): boolean {
  const probes = element.querySelectorAll<HTMLElement>('[data-compact-fit-probe]')
  for (const probe of probes) {
    if (!showsAllContent(probe)) return false
  }
  return true
}

/** Marks a truncating text element for `hasNoTruncatedProbe`. */
export const truncationProbeProps = { 'data-compact-fit-probe': '' } as const

type CompactFitLevel = 'full' | 'compact' | 'stacked'

const COMPACT_LEVELS: readonly [CompactFitLevel, ...CompactFitLevel[]] = ['full', 'compact']
const STACKABLE_LEVELS: readonly [CompactFitLevel, ...CompactFitLevel[]] = ['full', 'compact', 'stacked']

/** Writes a level as the attribute the selectors below key off; `full` is the attribute's absence. */
function applyCompactFitLevel(element: HTMLElement, level: CompactFitLevel) {
  if (level === 'full') element.removeAttribute(FIT_LEVEL_ATTRIBUTE)
  else element.setAttribute(FIT_LEVEL_ATTRIBUTE, level)
}

/**
 * @param signature changes when the content does (a label, the language), forcing a re-fit: a
 *   resize is not the only thing that changes what has to fit.
 * @param options.fits decides whether a form fits, given the measured element while that form is
 *   applied. Defaults to `showsAllContent`.
 * @param options.stackWhenCompactOverflows for a row that can wrap (a page header): when even the
 *   compact form does not fit, show the FULL form wrapped instead (the `stacked` level, styled
 *   through `selfWhenStacked` / `whenStacked`). Compacting only earns its lost labels when it keeps
 *   the row on one line; once the row has to wrap anyway, the labels come back.
 * @param options.enabled false skips all measuring and observing (the full form stays).
 * @returns `ref` (a callback ref) and `fitProps` for the measured element, `element` once it is
 *   mounted, the selectors and `sx` fragments for styling, and `compact` for render-only decisions
 *   such as a tooltip naming a hidden label.
 */
export function useCompactFit<T extends HTMLElement>(
  signature: string,
  { fits = showsAllContent, stackWhenCompactOverflows = false, enabled = true }: {
    fits?: (element: T) => boolean
    stackWhenCompactOverflows?: boolean
    enabled?: boolean
  } = {}
) {
  const fitId = useId()
  const { ref, element, level } = useFittedLevel<T, CompactFitLevel>({
    levels: stackWhenCompactOverflows ? STACKABLE_LEVELS : COMPACT_LEVELS,
    signature: `${signature}|${stackWhenCompactOverflows}`,
    apply: applyCompactFitLevel,
    fits,
    observeContent: true,
    enabled
  })

  const region = `[${FIT_ID_ATTRIBUTE}="${fitId}"]`
  const compactRegion = `${region}[${FIT_LEVEL_ATTRIBUTE}="compact"]`
  const fullRegion = `${region}:not([${FIT_LEVEL_ATTRIBUTE}="compact"])`

  return {
    ref,
    element,
    compact: level === 'compact',
    fitProps: { [FIT_ID_ATTRIBUTE]: fitId },
    /** Selector for a DESCENDANT's styles while the compact form is shown: `{ [whenCompact]: {...} }`. */
    whenCompact: `${compactRegion} &`,
    /** Selector for a DESCENDANT's styles while the full labels are shown (on one line or stacked). */
    whenFull: `${fullRegion} &`,
    /** Selector for the measured element's OWN styles while the compact form is shown. */
    selfWhenCompact: `&[${FIT_LEVEL_ATTRIBUTE}="compact"]`,
    /** Selector for a DESCENDANT's styles while a stackable row wraps its full form. */
    whenStacked: `${region}[${FIT_LEVEL_ATTRIBUTE}="stacked"] &`,
    /** Selector for the measured element's OWN styles while it wraps its full form. */
    selfWhenStacked: `&[${FIT_LEVEL_ATTRIBUTE}="stacked"]`,
    /** `sx` for a label that disappears in the compact form (its control's aria-label must name it). */
    hiddenWhenCompactSx: { [`${compactRegion} &`]: { display: 'none' } },
    /** `sx` for a Joy button whose label hides in the compact form: drops the icon-to-label gap. */
    iconOnlyButtonWhenCompactSx: { [`${compactRegion} &`]: { '--Button-gap': '0px' } }
  }
}

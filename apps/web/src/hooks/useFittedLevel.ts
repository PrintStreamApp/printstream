/**
 * The shared machinery for fitting an element to the space it has by stepping through an ordered
 * ladder of layout levels, widest first, until one fits.
 *
 * Callers (`useFittedNavDensity` for the desktop tab row, `useCompactFit` for page headers and
 * toolbar controls) differ only in their levels, how a level is applied to the DOM, and what
 * "fits" means. What they share is subtle enough to need one copy:
 *
 * - Every level is written to the DOM and measured in the same pass, before React re-renders, so
 *   the levels that lose never reach the screen. The caller's styling must therefore follow what
 *   `apply` writes (an attribute), not the returned `level`, which is for render-only decisions
 *   such as a tooltip naming a hidden label.
 * - The element arrives through a callback ref held in state, so an element that mounts after the
 *   first commit (a header that waits for auth) is still fitted the moment it appears.
 * - Re-fit triggers: the signature (the words changed), a change in the WIDTH the parent gives the
 *   element (border box, so our own writes that change padding or height are not new information),
 *   and webfonts finishing loading, which re-measures every label while the element's own box
 *   stays put. `observeContent` adds the element's children and child list, for rows whose content
 *   can change without the row's width changing (a button that appears once permissions load).
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export interface FittedLevelOptions<T extends HTMLElement, L extends string> {
  /** Ordered widest-first; the last is used when none fits. */
  levels: readonly [L, ...L[]]
  /** Changes when the content does, forcing a re-fit. */
  signature: string
  /** Writes `level` to the element (an attribute its styles key off). */
  apply: (element: T, level: L) => void
  /** Whether the element's content fits with the level just applied. */
  fits: (element: T) => boolean
  /** Also re-fit when the element's children resize or change. */
  observeContent?: boolean
  /** When false, nothing is measured or observed and the level stays the first. */
  enabled?: boolean
}

/**
 * @returns `ref`, a callback ref for the fitted element; `element`, that element once mounted (for
 *   callers that measure it for their own reasons); and `level`, the level that fitted.
 */
export function useFittedLevel<T extends HTMLElement, L extends string>({
  levels,
  signature,
  apply,
  fits,
  observeContent = false,
  enabled = true
}: FittedLevelOptions<T, L>) {
  const [element, setElement] = useState<T | null>(null)
  const ref = useCallback((node: T | null) => setElement(node), [])
  const [level, setLevel] = useState<L>(levels[0])

  // The latest callbacks and ladder, read at fit time, so a caller's inline functions do not
  // re-run the effect (and re-subscribe every observer) on each render.
  const latest = useRef({ levels, apply, fits })
  latest.current = { levels, apply, fits }

  useLayoutEffect(() => {
    if (!element || !enabled) return

    const fit = () => {
      const { levels: ladder, apply: applyLevel, fits: levelFits } = latest.current
      // Starts at the last level so that "nothing fits" needs no special case.
      let fitted: L = ladder.at(-1) ?? ladder[0]
      for (const candidate of ladder) {
        applyLevel(element, candidate)
        if (levelFits(element)) {
          fitted = candidate
          break
        }
      }
      applyLevel(element, fitted)
      setLevel(fitted)
    }

    fit()

    let cancelled = false
    const refitAfterFonts = () => {
      if (!cancelled) fit()
    }
    void document.fonts?.ready.then(refitAfterFonts)
    document.fonts?.addEventListener?.('loadingdone', refitAfterFonts)
    const stopFonts = () => {
      cancelled = true
      document.fonts?.removeEventListener?.('loadingdone', refitAfterFonts)
    }

    if (typeof ResizeObserver === 'undefined') return stopFonts

    let lastWidth = element.offsetWidth
    const widthObserver = new ResizeObserver(() => {
      const width = element.offsetWidth
      if (Math.abs(width - lastWidth) < 1) return
      lastWidth = width
      fit()
    })
    widthObserver.observe(element)

    if (!observeContent) {
      return () => {
        stopFonts()
        widthObserver.disconnect()
      }
    }

    // A re-fit caused by our own switch is harmless: each fit measures the ladder from scratch, so
    // it reaches the same answer and the sizes settle. It waits a frame, because a fit that flips
    // levels inside this callback would resize the children again within the same delivery, which
    // browsers report as a "ResizeObserver loop" error.
    let frame = 0
    const contentObserver = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(fit)
    })
    const observeChildren = () => {
      contentObserver.disconnect()
      for (const child of Array.from(element.children)) contentObserver.observe(child)
    }
    observeChildren()
    const childListObserver = typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(() => {
          observeChildren()
          fit()
        })
    childListObserver?.observe(element, { childList: true })

    return () => {
      stopFonts()
      widthObserver.disconnect()
      contentObserver.disconnect()
      childListObserver?.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [element, signature, observeContent, enabled])

  return { ref, element, level }
}

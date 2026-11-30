/**
 * A fake layout for testing `useCompactFit` regions in jsdom, which has no layout of its own.
 *
 * Every element marked as a fit region (`data-compact-fit`) reports `clientWidth` as the space it
 * has and `scrollWidth` as what its content needs at the level currently written to it, which is
 * exactly what the hook reads right after writing each level. Other elements report 0, so the
 * placeholder and label measurements count as fitting.
 *
 * Call `installFakeFitLayout()` once after `installJsdomGlobals()`, then set `fakeFitLayout.current`
 * before each render.
 */
export interface FakeFitLayout {
  /** Width the region is given. */
  available: number
  /** Width the full form needs. */
  full: number
  /** Width the compact form needs. */
  compact: number
}

export const fakeFitLayout: { current: FakeFitLayout } = {
  current: { available: 400, full: 300, compact: 200 }
}

/** Installs the width getters on `HTMLElement.prototype` (idempotent per jsdom instance). */
export function installFakeFitLayout() {
  const isRegion = (element: HTMLElement) => element.hasAttribute('data-compact-fit')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return isRegion(this) ? fakeFitLayout.current.available : 0
    }
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      if (!isRegion(this)) return 0
      const level = this.getAttribute('data-compact-fit-level')
      return level === 'compact' ? fakeFitLayout.current.compact : fakeFitLayout.current.full
    }
  })
}

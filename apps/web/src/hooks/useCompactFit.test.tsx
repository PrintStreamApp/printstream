import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installJsdomGlobals } from '../test-utils/jsdom'
import { fakeFitLayout, installFakeFitLayout } from '../test-utils/fakeFitLayout'

installJsdomGlobals()
installFakeFitLayout()

const React = await import('react')
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { Box, Input } = await import('@mui/joy')
const { useCompactFit, hasNoTruncatedProbe } = await import('./useCompactFit')

type Fit = ReturnType<typeof useCompactFit<HTMLDivElement>>

/**
 * Mounts a fit region (optionally only after a later render, like a header that waits for auth)
 * with a label styled through the hook's selectors, and exposes what the hook returned.
 */
function mountRegion({ signature = 'a', stack = false, mountLate = false } = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const seen: { fit: Fit | null, show: (visible: boolean) => void } = { fit: null, show: () => {} }
  function Region({ currentSignature }: { currentSignature: string }) {
    const [visible, setVisible] = React.useState(!mountLate)
    seen.show = setVisible
    const fit = useCompactFit<HTMLDivElement>(currentSignature, { stackWhenCompactOverflows: stack })
    seen.fit = fit
    if (!visible) return null
    return React.createElement(Box, { ref: fit.ref, ...fit.fitProps },
      React.createElement(Box, { component: 'span', sx: fit.hiddenWhenCompactSx, className: 'fit-label' }, 'Label'))
  }
  const root = createRoot(container)
  act(() => { root.render(React.createElement(Region, { currentSignature: signature })) })
  return {
    seen,
    region: () => container.querySelector<HTMLElement>('[data-compact-fit]'),
    label: () => container.querySelector<HTMLElement>('.fit-label'),
    rerender: (next: string) => act(() => { root.render(React.createElement(Region, { currentSignature: next })) }),
    unmount: () => act(() => { root.unmount() })
  }
}

test('a full form that fits stays full and writes no level', () => {
  fakeFitLayout.current = { available: 400, full: 380, compact: 300 }
  const mounted = mountRegion()
  assert.equal(mounted.seen.fit?.compact, false)
  assert.equal(mounted.region()?.getAttribute('data-compact-fit-level'), null)
  mounted.unmount()
})

test('an overflowing full form switches to compact, and the selector hides the label', () => {
  fakeFitLayout.current = { available: 380, full: 446, compact: 346 }
  const mounted = mountRegion()
  assert.equal(mounted.seen.fit?.compact, true)
  const region = mounted.region()
  assert.equal(region?.getAttribute('data-compact-fit-level'), 'compact')
  // The rule is scoped to this region's id, so another region on the page cannot trigger it.
  assert.ok(mounted.seen.fit?.whenCompact.includes(`[data-compact-fit="${region?.getAttribute('data-compact-fit')}"]`))
  const label = mounted.label()
  assert.ok(label)
  assert.equal(getComputedStyle(label).display, 'none')
  mounted.unmount()
})

test('the label stays visible in the full form', () => {
  fakeFitLayout.current = { available: 400, full: 300, compact: 200 }
  const mounted = mountRegion()
  const label = mounted.label()
  assert.ok(label)
  assert.notEqual(getComputedStyle(label).display, 'none')
  mounted.unmount()
})

test('sub-pixel overflow is not treated as overflow', () => {
  fakeFitLayout.current = { available: 380, full: 380.6, compact: 300 }
  const mounted = mountRegion()
  assert.equal(mounted.seen.fit?.compact, false)
  mounted.unmount()
})

test('a new signature re-measures the full form first, so it can return from compact', () => {
  fakeFitLayout.current = { available: 380, full: 446, compact: 346 }
  const mounted = mountRegion()
  assert.equal(mounted.seen.fit?.compact, true)
  // Shorter wording (a language switch): the full form now fits and must be shown again.
  fakeFitLayout.current = { available: 380, full: 300, compact: 200 }
  mounted.rerender('b')
  assert.equal(mounted.seen.fit?.compact, false)
  assert.equal(mounted.region()?.getAttribute('data-compact-fit-level'), null)
  mounted.unmount()
})

test('a region that mounts after the first commit is still fitted', () => {
  fakeFitLayout.current = { available: 380, full: 446, compact: 346 }
  const mounted = mountRegion({ mountLate: true })
  assert.equal(mounted.region(), null)
  act(() => { mounted.seen.show(true) })
  assert.equal(mounted.region()?.getAttribute('data-compact-fit-level'), 'compact')
  assert.equal(mounted.seen.fit?.compact, true)
  mounted.unmount()
})

test('a stackable row that overflows even when compact shows its full form wrapped', () => {
  // Compact needs 350 of the 343 available: still too wide, so the labels come back.
  fakeFitLayout.current = { available: 343, full: 446, compact: 350 }
  const mounted = mountRegion({ stack: true })
  assert.equal(mounted.region()?.getAttribute('data-compact-fit-level'), 'stacked')
  assert.equal(mounted.seen.fit?.compact, false)
  const label = mounted.label()
  assert.ok(label)
  assert.notEqual(getComputedStyle(label).display, 'none')
  mounted.unmount()
})

test('on a Joy Input, the callback ref and the fit attribute land on the same root element', () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const seen: { fit: Fit | null } = { fit: null }
  function Field() {
    const fit = useCompactFit<HTMLDivElement>('input')
    seen.fit = fit
    return React.createElement(Input, { ref: fit.ref, ...fit.fitProps, placeholder: 'Search' })
  }
  const root = createRoot(container)
  act(() => { root.render(React.createElement(Field)) })
  const element = seen.fit?.element
  assert.ok(element)
  assert.ok(element.hasAttribute('data-compact-fit'))
  assert.ok(element.querySelector('input'))
  act(() => { root.unmount() })
})

test('a disabled fit measures nothing and writes no level', () => {
  fakeFitLayout.current = { available: 100, full: 446, compact: 346 }
  const container = document.createElement('div')
  document.body.appendChild(container)
  function Region() {
    const fit = useCompactFit<HTMLDivElement>('off', { enabled: false })
    return React.createElement('div', { ref: fit.ref, ...fit.fitProps })
  }
  const root = createRoot(container)
  act(() => { root.render(React.createElement(Region)) })
  assert.equal(container.querySelector('[data-compact-fit]')?.getAttribute('data-compact-fit-level'), null)
  act(() => { root.unmount() })
})

test('hasNoTruncatedProbe fails only while a marked label is cut short', () => {
  const row = document.createElement('div')
  const label = document.createElement('span')
  label.setAttribute('data-compact-fit-probe', '')
  row.appendChild(label)
  Object.defineProperty(label, 'clientWidth', { configurable: true, value: 100 })
  Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 100 })
  assert.equal(hasNoTruncatedProbe(row), true)
  Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 140 })
  assert.equal(hasNoTruncatedProbe(row), false)
})

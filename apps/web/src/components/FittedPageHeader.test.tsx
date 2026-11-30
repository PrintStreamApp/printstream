/**
 * The page header shared by Library and Filament: the shapes below mirror those two headers (a
 * primary action that keeps its label, a secondary one that goes icon-only), so a regression in
 * either page's fitting shows here without mounting the whole view.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installJsdomGlobals } from '../test-utils/jsdom'
import { fakeFitLayout, installFakeFitLayout } from '../test-utils/fakeFitLayout'

installJsdomGlobals()
installFakeFitLayout()

const React = await import('react')
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { Box, Button } = await import('@mui/joy')
const { FittedPageHeader } = await import('./FittedPageHeader')
type FittedPageHeaderFit = import('./FittedPageHeader').FittedPageHeaderFit

/** Renders a header with a Library-like or Filament-like pair of actions. */
function mountHeader({ primary, secondary }: { primary: string, secondary: string }) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const seen: { fit: FittedPageHeaderFit | null } = { fit: null }
  const root = createRoot(container)
  act(() => {
    root.render(React.createElement(FittedPageHeader, {
      icon: null,
      title: 'Title',
      signature: `Title|${primary}|${secondary}`,
      actions: (fit: FittedPageHeaderFit) => {
        seen.fit = fit
        return React.createElement(React.Fragment, null,
          React.createElement(Button, { size: 'sm', 'aria-label': primary }, primary),
          fit.withCompactTooltip(secondary, React.createElement(Button, {
            size: 'sm', 'aria-label': secondary, sx: fit.iconOnlyButtonWhenCompactSx
          }, React.createElement(Box, { component: 'span', sx: fit.hiddenWhenCompactSx, className: 'secondary-label' }, secondary))))
      }
    }))
  })
  const region = container.querySelector<HTMLElement>('[data-compact-fit]')
  const heading = container.querySelector<HTMLElement>('h3')
  const secondaryLabel = container.querySelector<HTMLElement>('.secondary-label')
  const secondaryButton = container.querySelector<HTMLElement>(`button[aria-label="${secondary}"]`)
  return { seen, region, heading, secondaryLabel, secondaryButton, unmount: () => act(() => { root.unmount() }) }
}

for (const [page, primary, secondary] of [['Library', 'New', 'Upload'], ['Filament', 'Add', 'Scan barcode']] as const) {
  test(`${page} header: everything fits, so both labels show on one row`, () => {
    fakeFitLayout.current = { available: 400, full: 315, compact: 260 }
    const header = mountHeader({ primary, secondary })
    assert.equal(header.region?.getAttribute('data-compact-fit-level'), null)
    assert.ok(header.secondaryLabel)
    assert.notEqual(getComputedStyle(header.secondaryLabel).display, 'none')
    assert.equal(header.seen.fit?.compact, false)
    header.unmount()
  })

  test(`${page} header: the secondary action goes icon-only, keeping its name, when that fits`, () => {
    fakeFitLayout.current = { available: 384, full: 418, compact: 361 }
    const header = mountHeader({ primary, secondary })
    assert.equal(header.region?.getAttribute('data-compact-fit-level'), 'compact')
    assert.ok(header.secondaryLabel)
    assert.equal(getComputedStyle(header.secondaryLabel).display, 'none')
    // Its accessible name survives, and the tooltip turns on while the label is hidden.
    assert.equal(header.secondaryButton?.getAttribute('aria-label'), secondary)
    assert.equal(header.seen.fit?.compact, true)
    header.unmount()
  })

  test(`${page} header: when even compact overflows, labels return and the row wraps`, () => {
    fakeFitLayout.current = { available: 343, full: 418, compact: 361 }
    const header = mountHeader({ primary, secondary })
    assert.ok(header.region)
    assert.equal(header.region.getAttribute('data-compact-fit-level'), 'stacked')
    assert.equal(getComputedStyle(header.region).flexWrap, 'wrap')
    assert.ok(header.secondaryLabel)
    assert.notEqual(getComputedStyle(header.secondaryLabel).display, 'none')
    header.unmount()
  })
}

test('the heading never breaks inside a word', () => {
  fakeFitLayout.current = { available: 400, full: 315, compact: 260 }
  const header = mountHeader({ primary: 'New', secondary: 'Upload' })
  assert.ok(header.heading)
  assert.equal(getComputedStyle(header.heading).wordBreak, 'keep-all')
  header.unmount()
})

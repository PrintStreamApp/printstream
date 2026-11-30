import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

installJsdomGlobals()

const React = await import('react')
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { SearchScopeToggle } = await import('./SearchScopeToggle')

const REGION = '[data-test-region="scope"]'
const fit = {
  whenCompact: `${REGION}[data-compact-fit-level="compact"] &`,
  whenFull: `${REGION}:not([data-compact-fit-level="compact"]) &`
}

/** Renders the toggle inside a fake fit region at the given level. */
function mountToggle({ compact, allFolders }: { compact: boolean, allFolders: boolean }) {
  const container = document.createElement('div')
  container.setAttribute('data-test-region', 'scope')
  if (compact) container.setAttribute('data-compact-fit-level', 'compact')
  document.body.appendChild(container)
  const changes: boolean[] = []
  const root = createRoot(container)
  act(() => {
    root.render(React.createElement(SearchScopeToggle, { allFolders, onChange: (next: boolean) => changes.push(next), fit }))
  })
  const [chips, dropdown] = Array.from(container.querySelectorAll<HTMLElement>('[role="group"]'))
  assert.ok(chips && dropdown, 'both forms render a named group')
  return { container, changes, chips, dropdown, unmount: () => act(() => { root.unmount() }) }
}

test('full form: two chips, the active one pressed, and the dropdown hidden', () => {
  const toggle = mountToggle({ compact: false, allFolders: true })
  const { chips, dropdown } = toggle
  assert.notEqual(getComputedStyle(chips).display, 'none')
  assert.equal(getComputedStyle(dropdown).display, 'none')
  const pressed = Array.from(chips.querySelectorAll('button')).map((button) => button.getAttribute('aria-pressed'))
  assert.deepEqual(pressed, ['true', 'false'])
  toggle.unmount()
})

test('compact form: one dropdown in a named group, its text the active scope', () => {
  const toggle = mountToggle({ compact: true, allFolders: false })
  const { chips, dropdown } = toggle
  assert.equal(getComputedStyle(chips).display, 'none')
  assert.notEqual(getComputedStyle(dropdown).display, 'none')
  // The group names the control; the button has no aria-label hiding its visible value.
  assert.ok(dropdown.getAttribute('aria-label'))
  const button = dropdown.querySelector('button')
  assert.ok(button)
  assert.equal(button.getAttribute('aria-label'), null)
  assert.equal(button.getAttribute('aria-haspopup'), 'menu')
  toggle.unmount()
})

test('compact form: the menu announces the selection as radio items and changes scope', () => {
  const toggle = mountToggle({ compact: true, allFolders: false })
  const button = toggle.dropdown.querySelector('button')
  assert.ok(button)
  act(() => { button.click() })
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
  assert.equal(items.length, 2)
  assert.deepEqual(items.map((item) => item.getAttribute('aria-checked')), ['false', 'true'])
  const allFoldersItem = items[0]
  assert.ok(allFoldersItem)
  act(() => { allFoldersItem.click() })
  assert.deepEqual(toggle.changes, [true])
  toggle.unmount()
})

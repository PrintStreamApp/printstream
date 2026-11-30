import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals({ url: 'http://localhost/workspaces/test/jobs' })
const React = (await import('react')).default
const { cleanup, render } = await import('@testing-library/react')
const { JobHistoryTagFilters } = await import('./JobHistoryTagFilters')

afterEach(() => cleanup())
after(() => dom.window.close())

test('each history tag filter that failed to load says so in its own sentence', () => {
  const failed = { tags: [], value: [], onChange: () => {}, isPending: false, isError: true }
  const view = render(<JobHistoryTagFilters onChange={() => {}} filters={[
    { kind: 'printer', label: 'Printer tags', filter: failed },
    { kind: 'file', label: 'File tags', filter: failed },
    { kind: 'spool', label: 'Spool tags', filter: { ...failed, isError: false } }
  ]} />)
  assert.ok(view.getByText('Could not load printer tags.'))
  assert.ok(view.getByText('Could not load file tags.'))
  assert.equal(view.queryByText('Could not load spool tags.'), null)
})

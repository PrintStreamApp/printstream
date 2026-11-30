import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { richTextParts } from './richTextParts'

const strong = { strong: (children: React.ReactNode) => <strong>{children}</strong> }

function render(template: string, values: Record<string, string | number>): string {
  return renderToStaticMarkup(<>{richTextParts(template, values, strong)}</>)
}

test('tagged runs render through the caller, around plain runs', () => {
  assert.equal(render('Uninstalling <strong>{{name}}</strong> removes it.', { name: 'Queue' }), 'Uninstalling <strong>Queue</strong> removes it.')
})

test('a value that looks like markup stays text', () => {
  assert.equal(render('Remove <strong>{{name}}</strong>?', { name: '<strong>x</strong> & <b>y</b>' }), 'Remove <strong>&lt;strong&gt;x&lt;/strong&gt; &amp; &lt;b&gt;y&lt;/b&gt;</strong>?')
})

test('a tag the caller did not supply shows its inner text, and a missing value stays visible', () => {
  assert.equal(render('<em>Note</em>: {{gap}}', {}), 'Note: {{gap}}')
})

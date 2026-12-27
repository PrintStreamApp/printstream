import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { takeFocusOnOpen } from './takeFocusOnOpen'

test('the opened dialog takes the keyboard from the page behind it, but not from its own field', () => {
  const { document } = new JSDOM('<button id="behind"></button><div id="dialog" tabindex="-1"><input id="field"></div>').window
  const dialog = document.getElementById('dialog')!
  document.getElementById('behind')!.focus()
  takeFocusOnOpen(dialog)
  assert.equal(document.activeElement, dialog)

  document.getElementById('field')!.focus()
  takeFocusOnOpen(dialog)
  assert.equal(document.activeElement?.id, 'field')
  takeFocusOnOpen(null)
})

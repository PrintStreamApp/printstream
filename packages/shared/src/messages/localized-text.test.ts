import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LocalizedError, installTextRenderer, text } from './localized-text.js'

class Refusal extends LocalizedError {}

test('an error built from catalog text keeps the text and renders its message on each read', () => {
  const error = new Refusal(text('test.refusal', { count: 3 }))
  assert.ok(error instanceof Refusal && error instanceof Error, 'callers classify by class')
  assert.deepEqual(error.text, { key: 'test.refusal', params: { count: 3 } })
  // Nothing installed (a worker, or a test that loads no host): the message is the key.
  assert.equal(error.message, 'test.refusal')

  let language = 'English'
  installTextRenderer((value) => `${language}: ${value.key}`)
  assert.equal(error.message, 'English: test.refusal')
  language = 'French'
  assert.equal(error.message, 'French: test.refusal', 'it follows the renderer, not the moment it was thrown')
})

test('an error built from a plain string has no text and keeps its message', () => {
  const error = new Refusal('Codec refused the file')
  assert.equal(error.text, null)
  assert.equal(error.message, 'Codec refused the file')
  assert.equal(new Refusal().message, '')
})

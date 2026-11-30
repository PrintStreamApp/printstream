import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractErrorMessage, isApiErrorCode } from './errors.js'
import { renderText } from './messages/catalogs.js'

test('extractErrorMessage prefers nested error and message fields', () => {
  assert.equal(extractErrorMessage({ error: 'Printer offline', message: 'ignored' }), 'Printer offline')
  assert.equal(extractErrorMessage({ message: 'Request failed' }), 'Request failed')
})

test('extractErrorMessage unwraps Error instances and falls back for empty strings', () => {
  assert.equal(extractErrorMessage(new Error('Boom')), 'Boom')
  assert.equal(extractErrorMessage('   ', 'fallback message'), 'fallback message')
})

test('extractErrorMessage extracts useful text from HTML error bodies', () => {
  assert.equal(
    extractErrorMessage('<html><head><title>502 Bad Gateway</title></head><body><h1>ignored</h1></body></html>'),
    '502 Bad Gateway'
  )
  assert.equal(
    extractErrorMessage('<html><body><h1>Access denied</h1><p>Printer unreachable</p></body></html>'),
    'Access denied'
  )
})
test('extractErrorMessage scans only the head of a huge HTML body', () => {
  const filler = '<p>x</p>'.repeat(64 * 1024)
  assert.equal(
    extractErrorMessage(`<html><head><title>502 Bad Gateway</title></head><body>${filler}</body></html>`),
    '502 Bad Gateway'
  )
  // A title buried past the scan window is not worth hunting for; the strip
  // fallback (bounded to the same window) answers instead.
  const late = extractErrorMessage(`<html>${filler}<title>late title</title></html>`)
  assert.ok(!late.includes('late title'))
  assert.ok(late.startsWith('x x'))
})

test('extractErrorMessage translates a known error code and keeps the English for an unknown one', () => {
  const frenchish = (value: { key: string }) => `translated:${renderText('en-US', value as never)}`
  assert.equal(
    extractErrorMessage({ error: 'Drying temperature must be between 45 and 65 °C on this AMS.', code: 'error.ams.drying-temperature-range', params: { min: 45, max: 65 } }, 'x', frenchish),
    'translated:Drying temperature must be between 45 and 65 °C on this AMS.'
  )
  assert.equal(extractErrorMessage({ error: 'Newer server text', code: 'error.from.a-newer-server' }, 'x', frenchish), 'Newer server text')
  assert.equal(extractErrorMessage({ error: 'No translator given', code: 'error.ams.drying-unsupported' }), 'No translator given')
})

test('extractErrorMessage keeps the English when a known code carries an unknown nested message', () => {
  const frenchish = (value: { key: string }) => `translated:${renderText('en-US', value as never)}`
  // A newer server's field label inside a template this build knows: rendering it would put the
  // raw key into the sentence, so the server's English is shown instead.
  const newer = { error: 'Spool nickname has an invalid value.', code: 'validation.invalid', params: { field: { key: 'validation.field.from-a-newer-server' } } }
  assert.equal(extractErrorMessage(newer, 'x', frenchish), 'Spool nickname has an invalid value.')
  const known = { error: 'Color has an invalid value.', code: 'validation.invalid', params: { field: { key: 'validation.field.color' } } }
  assert.equal(extractErrorMessage(known, 'x', frenchish), 'translated:Color has an invalid value.')
})

test('isApiErrorCode recognizes an API error by its code in any language, and an older server by its English', () => {
  const code = 'error.auth.recent-verification-required'
  const english = 'Verify your identity again to continue.'
  assert.equal(isApiErrorCode({ payload: { error: 'Vérifiez de nouveau votre identité.', code } }, code, english), true)
  assert.equal(isApiErrorCode({ error: english, code }, code), true)
  assert.equal(isApiErrorCode({ payload: { error: english } }, code, english), true)
  assert.equal(isApiErrorCode({ payload: { error: english, code: 'error.other' } }, code, english), false)
  assert.equal(isApiErrorCode({ payload: { error: 'Something else' } }, code, english), false)
  assert.equal(isApiErrorCode(new Error(english), code, english), false)
  assert.equal(isApiErrorCode(null, code, english), false)
})

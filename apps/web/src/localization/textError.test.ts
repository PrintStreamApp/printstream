import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerCatalog } from '@printstream/shared'
import { ModelImportError } from '@printstream/shared/three-mf'
import { i18n, refreshTranslations } from './i18n'
import { errorFromWire, errorText, errorWire, text, withText } from './textError'

class ArchiveRefusal extends Error {}

test('an error with catalog text keeps its class and shows the text on the page', async () => {
  registerCatalog('en-US', { 'test.text-error.too-large': 'This file is {{size}} MB.' })
  refreshTranslations('en-US')
  await i18n.changeLanguage('en-US')
  const error = withText(new ArchiveRefusal(), text('test.text-error.too-large', { size: 12 }))
  assert.ok(error instanceof ArchiveRefusal, 'callers classify failures by class')
  assert.equal(error.message, 'This file is 12 MB.')
  assert.deepEqual(errorText(error), { key: 'test.text-error.too-large', params: { size: 12 } })
})

test('catalog text survives the trip through postMessage and is rebuilt as the caller\'s class', () => {
  const sent = withText(new Error(), text('test.text-error.wire'))
  // A structured clone is what really crosses; it keeps plain fields only.
  const wire = structuredClone(errorWire(sent, 'unused'))
  assert.deepEqual(wire, { message: 'test.text-error.wire', text: { key: 'test.text-error.wire' } })
  const rebuilt = errorFromWire(wire, (message) => new ArchiveRefusal(message))
  assert.ok(rebuilt instanceof ArchiveRefusal)
  assert.deepEqual(errorText(rebuilt), { key: 'test.text-error.wire' })
})

test('an error without catalog text crosses as its own message', () => {
  assert.deepEqual(errorWire(new Error('codec said no'), 'unused'), { message: 'codec said no' })
  const rebuilt = errorFromWire({ message: 'codec said no' }, (message) => new ArchiveRefusal(message))
  assert.equal(rebuilt.message, 'codec said no')
  assert.equal(errorText(rebuilt), null)
})

test('a thrown non-error uses the fallback, as text or as a plain string', () => {
  assert.deepEqual(errorWire('boom', text('test.text-error.fallback')), {
    message: 'test.text-error.fallback',
    text: { key: 'test.text-error.fallback' }
  })
  assert.deepEqual(errorWire({ odd: true }, '[object Object]'), { message: '[object Object]' })
})

test('malformed text from a worker is ignored rather than trusted', () => {
  const rebuilt = errorFromWire(
    { message: 'plain', text: { key: '' } as never },
    (message) => new Error(message)
  )
  assert.equal(errorText(rebuilt), null)
  assert.equal(rebuilt.message, 'plain')
})

test('a shared parser refusal carries its text across postMessage too', async () => {
  registerCatalog('en-US', { 'test.text-error.parser': 'This model has no triangles.' })
  refreshTranslations('en-US')
  await i18n.changeLanguage('en-US')
  const refusal = new ModelImportError(text('test.text-error.parser'))
  assert.equal(refusal.message, 'This model has no triangles.', 'on the page its message renders the shown language')
  assert.deepEqual(errorText(refusal), { key: 'test.text-error.parser' })
  const wire = structuredClone(errorWire(refusal, 'unused'))
  assert.deepEqual(wire, { message: 'test.text-error.parser', text: { key: 'test.text-error.parser' } })
})

test('a shared refusal built from a plain string has no text and keeps its message', () => {
  const refusal = new ModelImportError('Codec refused the file')
  assert.equal(errorText(refusal), null)
  assert.deepEqual(errorWire(refusal, 'unused'), { message: 'Codec refused the file' })
})

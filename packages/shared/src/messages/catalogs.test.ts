import assert from 'node:assert/strict'
import { test } from 'node:test'
import { supportedLocales } from '../locales.js'
import { addCatalogSource, englishKeys, hasMessage, hasMessageText, isLocalizedText, loadCatalog, message, registerCatalog, renderText, text } from './catalogs.js'

test('a key renders its English text with named placeholders filled', () => {
  assert.equal(
    message('en-US', 'error.ams.drying-temperature-range', { min: 45, max: 65 }),
    'Drying temperature must be between 45 and 65 °C on this AMS.'
  )
})

test('every locale falls back to English per key, never to a blank or the key', async () => {
  // A key only English has (the translated catalogs are complete, so add one for the test).
  registerCatalog('en-US', { 'test.english-only-fallback': 'Only in English' })
  for (const locale of supportedLocales) {
    await loadCatalog(locale)
    assert.equal(message(locale, 'test.english-only-fallback'), 'Only in English', locale)
  }
})

test('each translated locale renders its own wording', async () => {
  for (const locale of supportedLocales) {
    await loadCatalog(locale)
    const rendered = message(locale, 'error.ams.drying-unsupported')
    assert.ok(rendered.length > 0 && rendered !== 'error.ams.drying-unsupported', locale)
    if (!locale.startsWith('en-')) assert.notEqual(rendered, 'This AMS does not support drying.', locale)
  }
})

test('an unknown key shows the key, and inherited object names are not keys', () => {
  assert.equal(message('fr-FR', 'no.such.key'), 'no.such.key')
  assert.equal(message('fr-FR', '__proto__'), '__proto__')
  assert.equal(message('en-US', 'constructor'), 'constructor')
})

test('inserted user text is never read again as a template or a key', () => {
  const label = text('ams.drying.risk-label', { slot: 'A1', filamentType: '{{maxTemperature}} error.ams.drying-unsupported', maxTemperature: 45 })
  assert.equal(renderText('en-US', label), 'Slot A1, {{maxTemperature}} error.ams.drying-unsupported: safe up to 45 °C')
})

test('nested messages and lists render in the same locale', () => {
  const risks = [
    text('ams.drying.risk-label', { slot: 'A1', filamentType: text('ams.drying.unidentified-filament'), maxTemperature: 45 }),
    text('ams.drying.risk-label', { slot: 'B2', filamentType: 'PLA', maxTemperature: 50 })
  ]
  const rendered = message('en-US', 'error.ams.drying-deforms-filament', { temperature: 65, risks })
  assert.match(rendered, /\(Slot A1, Unidentified filament: safe up to 45 °C and Slot B2, PLA: safe up to 50 °C\)/)
})

test('a missing placeholder value stays visible', () => {
  assert.equal(message('en-US', 'error.ams.drying-temperature-range', { min: 45 }), 'Drying temperature must be between 45 and {{max}} °C on this AMS.')
})

test('a private catalog adds keys, and a second owner for one key is refused', () => {
  registerCatalog('en-US', { 'test.private-only': 'Cloud wording' })
  assert.equal(message('en-CA', 'test.private-only'), 'Cloud wording')
  assert.ok(englishKeys().includes('test.private-only'))
  assert.throws(() => registerCatalog('en-US', { 'error.ams.drying-unsupported': 'Other' }), /already defines/)
})

test('isLocalizedText tells messages from plain values', () => {
  assert.equal(isLocalizedText(text('a.b')), true)
  assert.equal(isLocalizedText('a.b'), false)
  assert.equal(isLocalizedText(null), false)
  assert.equal(isLocalizedText({ key: 3 }), false)
})

test('a catalog source adds English now and its translations with the locale', async () => {
  addCatalogSource({
    english: { 'test.source-only': 'From a source' },
    load: async (wording) => (wording === 'de-DE' ? { 'test.source-only': 'Aus einer Quelle' } : {})
  })
  assert.equal(message('de-DE', 'test.source-only'), 'From a source')
  await loadCatalog('de-DE')
  assert.equal(message('de-DE', 'test.source-only'), 'Aus einer Quelle')
  assert.equal(message('ja-JP', 'test.source-only'), 'From a source')
})

test('a source added after a language loaded still brings that language its translations', async () => {
  await loadCatalog('fr-FR')
  await addCatalogSource({
    english: { 'test.late-source': 'From a late source' },
    load: async (wording) => (wording === 'fr-FR' ? { 'test.late-source': 'D’une source tardive' } : {})
  })
  assert.equal(message('fr-FR', 'test.late-source'), 'D’une source tardive')
})

test('a count picks each language its own plural form, falling back to English rules', async () => {
  registerCatalog('en-US', { 'test.plural.one': '{{count}} printer', 'test.plural.other': '{{count}} printers' })
  registerCatalog('fr-FR', { 'test.plural.one': '{{count}} imprimante', 'test.plural.other': '{{count}} imprimantes', 'test.plural.many': '{{count}} d’imprimantes' })
  assert.equal(message('en-US', 'test.plural', { count: 1 }), '1 printer')
  assert.equal(message('en-US', 'test.plural', { count: 0 }), '0 printers')
  assert.equal(message('fr-FR', 'test.plural', { count: 0 }), '0 imprimante')
  assert.equal(message('fr-FR', 'test.plural', { count: 1000000 }), '1000000 d’imprimantes')
  // Japanese has no catalog entry yet, so English supplies the form, by English's rules.
  assert.equal(message('ja-JP', 'test.plural', { count: 1 }), '1 printer')
  assert.equal(hasMessage('test.plural'), true)
})

test('a key only a loaded translation has is a known message', () => {
  // A source may register a translation without its English; text using its keys must still
  // render rather than fall back to the server's English.
  registerCatalog('de-DE', { 'test.translation-only': 'Nur übersetzt' })
  assert.equal(hasMessage('test.translation-only'), true)
  assert.equal(hasMessageText(text('test.translation-only')), true)
  assert.equal(hasMessage('test.nowhere'), false)
})

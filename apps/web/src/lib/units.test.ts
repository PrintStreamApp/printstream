import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatGigabytes, formatGrams, withSymbolUnit } from './units.js'

test('formatGrams keeps the English output the callers always wrote', () => {
  assert.equal(formatGrams(124.6, 'en-US'), '125 g')
  assert.equal(formatGrams(12.34, 'en-US', { fractionDigits: 1 }), '12.3 g')
  assert.equal(formatGrams(1234.5, 'en-US', { fractionDigits: 1 }), '1234.5 g')
  assert.equal(formatGrams(125, 'en-CA', { fractionDigits: 0 }), '125 g')
  assert.equal(formatGrams(7.26, 'en-US', { fractionDigits: 1 }), '7.3 g')
})

test('formatGrams writes one spacing rule per language, also where English is compact', () => {
  for (const locale of ['ja-JP', 'zh-CN', 'de-DE', 'es-ES', 'pt-BR']) {
    assert.equal(formatGrams(125, locale), '125 g')
    assert.equal(formatGrams(125, locale, {}), '125 g')
  }
  assert.equal(formatGrams(125, 'fr-FR'), '125\u00A0g')
  assert.equal(formatGrams(125, 'fr-CA', {}), '125\u00A0g')
})

test('withSymbolUnit applies the same rule to values the caller formats itself', () => {
  assert.equal(withSymbolUnit('31.65', 'kg', 'en-US'), '31.65 kg')
  assert.equal(withSymbolUnit('31,65', 'kg', 'de-DE'), '31,65 kg')
  assert.equal(withSymbolUnit('31,65', 'kg', 'fr-FR'), '31,65\u00A0kg')
  assert.equal(withSymbolUnit(1000, 'g', 'ja-JP'), '1000 g')
})

test('formatGigabytes writes decimal gigabytes with one decimal and the language\'s unit spacing', () => {
  // The number follows the browser region (English in the test runner), the spacing the language.
  assert.equal(formatGigabytes(1_700_000_000, 'en-US'), '1.7 GB')
  assert.equal(formatGigabytes(412_000_000, 'en-US'), '0.4 GB')
  assert.equal(formatGigabytes(1_234_600_000_000, 'en-US'), '1234.6 GB')
  assert.equal(formatGigabytes(1_700_000_000, 'fr-FR'), '1.7\u00A0GB')
  assert.equal(formatGigabytes(1_700_000_000, 'fr-CA'), '1.7\u00A0GB')
})

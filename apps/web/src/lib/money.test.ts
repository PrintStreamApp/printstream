/** The one money formatter: workspace currency, browser region, the currency's own decimals. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { currencyFractionDigits, currencySymbol, formatMoney } from './money'

test('an amount is formatted in the given currency with its own decimals', () => {
  assert.equal(formatMoney(25.99, 'USD', { locale: 'en-US' }), '$25.99')
  assert.equal(formatMoney(25.99, 'CAD', { locale: 'en-US' }), 'CA$25.99')
  // JPY has no minor unit, so the amount rounds to whole yen.
  assert.equal(formatMoney(2599.5, 'JPY', { locale: 'en-US' }), '¥2,600')
})

test('the browser region decides how a currency is written', () => {
  // An en-CA browser writes its own dollar plainly and marks the US one.
  assert.equal(formatMoney(25.99, 'CAD', { locale: 'en-CA' }), '$25.99')
  assert.equal(formatMoney(25.99, 'USD', { locale: 'en-CA' }), 'US$25.99')
})

test('the stock value rounds to whole units', () => {
  assert.equal(formatMoney(309.6, 'CAD', { locale: 'en-CA', wholeUnits: true }), '$310')
  assert.equal(formatMoney(309.6, 'EUR', { locale: 'de-DE', wholeUnits: true }).replace(/\s/g, ' '), '310 €')
})

test('a well-formed unknown code formats as the code, and a malformed one falls back', () => {
  assert.match(formatMoney(25.99, 'XYZ', { locale: 'en-US' }), /XYZ\s25\.99/)
  assert.equal(formatMoney(25.99, 'not-a-code', { locale: 'en-US' }), 'not-a-code 25.99')
})

test('the price field takes the currency symbol and decimals from the runtime', () => {
  assert.equal(currencySymbol('USD', 'en-US'), '$')
  assert.equal(currencySymbol('EUR', 'en-US'), '€')
  assert.equal(currencySymbol('bad code', 'en-US'), 'bad code')
  assert.equal(currencyFractionDigits('USD'), 2)
  assert.equal(currencyFractionDigits('JPY'), 0)
})

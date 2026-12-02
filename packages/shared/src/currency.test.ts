/** The workspace currency's shared rules: valid codes, the stored default, the sign-up seed. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { currencyCodeSchema, currencyForSignUpLanguage, DEFAULT_CURRENCY, isSupportedCurrencyCode, parseCurrencySetting } from './currency.js'
import { SPOOL_PRICE_MAX_CENTS, spoolCreateSchema, spoolUpdateSchema } from './filament.js'
import { updateGeneralSettingsSchema } from './settings.js'

test('a currency code is an uppercase ISO 4217 code the runtime knows', () => {
  assert.equal(isSupportedCurrencyCode('CAD'), true)
  assert.equal(isSupportedCurrencyCode('cad'), false)
  assert.equal(isSupportedCurrencyCode('ZZZ'), false)
  assert.equal(currencyCodeSchema.parse(' eur '), 'EUR')
  assert.equal(currencyCodeSchema.safeParse('DOLLARS').success, false)
})

test('an absent, empty or unknown stored currency reads as USD', () => {
  assert.equal(DEFAULT_CURRENCY, 'USD')
  assert.equal(parseCurrencySetting(undefined), 'USD')
  assert.equal(parseCurrencySetting(''), 'USD')
  assert.equal(parseCurrencySetting('ZZZ'), 'USD')
  assert.equal(parseCurrencySetting('JPY'), 'JPY')
})

test('a new hosted workspace guesses its currency from the sign-up language', () => {
  const expected: Record<string, string> = {
    'en-US': 'USD',
    'en-CA': 'CAD',
    'fr-CA': 'CAD',
    'fr-FR': 'EUR',
    'de-DE': 'EUR',
    'es-ES': 'EUR',
    'pt-BR': 'BRL',
    'ja-JP': 'JPY',
    'zh-CN': 'CNY'
  }
  for (const [tag, currency] of Object.entries(expected)) {
    assert.equal(currencyForSignUpLanguage(tag), currency, tag)
  }
  assert.equal(currencyForSignUpLanguage('EN-ca'), 'CAD', 'tags are matched case-insensitively')
  // Unmapped or missing languages leave the workspace on the default.
  // Japanese browsers often send a bare tag, and Japanese means yen; other bare tags are ambiguous.
  assert.equal(currencyForSignUpLanguage('ja'), 'JPY')
  assert.equal(currencyForSignUpLanguage('de-CH'), null)
  assert.equal(currencyForSignUpLanguage('en'), null)
  assert.equal(currencyForSignUpLanguage('fr'), null)
  assert.equal(currencyForSignUpLanguage(null), null)
})

test('settings and spool writes validate the currency code', () => {
  assert.equal(updateGeneralSettingsSchema.safeParse({ currency: 'CAD' }).success, true)
  assert.equal(updateGeneralSettingsSchema.safeParse({ currency: 'ZZZ' }).success, false)
  assert.equal(spoolCreateSchema.safeParse({ filamentType: 'PLA', costCents: 2599, currency: 'usd' }).success, true)
  assert.equal(spoolCreateSchema.safeParse({ filamentType: 'PLA', costCents: 2599, currency: 'ZZZ' }).success, false)
})

test('a spool price in a high-denomination currency fits under the cap', () => {
  // A 20 USD spool is roughly 1.8 million Lebanese pounds: 180,000,000 hundredths.
  assert.equal(spoolCreateSchema.safeParse({ filamentType: 'PLA', costCents: 180_000_000 }).success, true)
  assert.equal(spoolCreateSchema.safeParse({ filamentType: 'PLA', costCents: SPOOL_PRICE_MAX_CENTS }).success, true)
  assert.equal(spoolCreateSchema.safeParse({ filamentType: 'PLA', costCents: SPOOL_PRICE_MAX_CENTS + 1 }).success, false)
  assert.equal(spoolUpdateSchema.safeParse({ costCents: SPOOL_PRICE_MAX_CENTS + 1 }).success, false)
})

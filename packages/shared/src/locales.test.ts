import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_LOCALE,
  localeCatalogs,
  localeNames,
  normalizeLocale,
  parseAcceptLanguage,
  resolveLocale,
  resolveNativeLocale,
  supportedLocales,
  wordingCatalogs
} from './locales.js'

test('the nine identities are in the standard order and share seven catalogs', () => {
  assert.deepEqual([...supportedLocales], ['en-US', 'en-CA', 'es-ES', 'fr-FR', 'fr-CA', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP'])
  assert.deepEqual(new Set(Object.values(localeCatalogs)), new Set(wordingCatalogs))
  assert.equal(localeCatalogs['en-CA'], 'en-US')
  assert.equal(localeCatalogs['fr-CA'], 'fr-FR')
  assert.deepEqual(Object.keys(localeNames), [...supportedLocales])
})

test('an exact identity wins, then the same language family', () => {
  assert.equal(resolveLocale(['fr-CA']), 'fr-CA')
  assert.equal(resolveLocale(['fr-CH']), 'fr-FR')
  assert.equal(resolveLocale(['pt-PT']), 'pt-BR')
  assert.equal(resolveLocale(['en-GB']), 'en-US')
  assert.equal(resolveLocale(['de']), 'de-DE')
  assert.equal(resolveLocale(['ja']), 'ja-JP')
})

test('preferences are tried in order and unknown languages fall through to English', () => {
  assert.equal(resolveLocale(['ko-KR', 'es-MX']), 'es-ES')
  assert.equal(resolveLocale(['ko-KR']), DEFAULT_LOCALE)
  assert.equal(resolveLocale([]), DEFAULT_LOCALE)
  assert.equal(resolveLocale(['not a tag', '']), DEFAULT_LOCALE)
})

test('Traditional Chinese never gets the Simplified catalog', () => {
  for (const tag of ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-CN']) {
    assert.equal(resolveLocale([tag]), DEFAULT_LOCALE, tag)
  }
  assert.equal(resolveLocale(['zh-TW', 'ja-JP']), 'ja-JP')
  assert.equal(resolveLocale(['zh']), 'zh-CN')
  assert.equal(resolveLocale(['zh-Hans-SG']), 'zh-CN')
  assert.equal(resolveLocale(['zh-SG']), 'zh-CN')
  // Linux expands zh_TW to "zh_TW, zh"; a later generic zh or zh-Hans must not pick Simplified.
  assert.equal(resolveLocale(['zh-TW', 'zh']), DEFAULT_LOCALE)
  assert.equal(resolveLocale(['zh-Hant-TW', 'zh-Hans', 'ja-JP']), 'ja-JP')
  // A Simplified preference with a region is a deliberate choice and still counts.
  assert.equal(resolveLocale(['zh-TW', 'zh-CN']), 'zh-CN')
})

test('an explicit choice must be one of the nine and is never widened', () => {
  assert.equal(resolveLocale(['de-DE'], 'ja-jp'), 'ja-JP')
  assert.equal(resolveLocale(['de-DE'], 'fr-CH'), 'de-DE')
  assert.equal(resolveLocale(['de-DE'], 42), 'de-DE')
  assert.equal(normalizeLocale(' EN-ca '), 'en-CA')
  assert.equal(normalizeLocale('__proto__'), null)
})

test('Accept-Language is ordered by quality, keeping header order on ties', () => {
  assert.deepEqual(parseAcceptLanguage('fr-CH, fr;q=0.9, en;q=0.8, de;q=0.7, *;q=0.5'), ['fr-CH', 'fr', 'en', 'de'])
  assert.deepEqual(parseAcceptLanguage('de;q=0.5, ja'), ['ja', 'de'])
  assert.deepEqual(parseAcceptLanguage('en;q=0, es'), ['es'])
  assert.deepEqual(parseAcceptLanguage(undefined), [])
  // A generic zh after a Traditional preference is the same reader, not a Simplified one.
  assert.equal(resolveLocale(parseAcceptLanguage('zh-TW,zh;q=0.9')), DEFAULT_LOCALE)
})

test('a native host follows the web payload, and the device languages before it has one', () => {
  assert.equal(resolveNativeLocale({ version: 1, resolvedLocale: 'de-DE', workspaceLanguage: 'de-DE' }, ['fr-FR']), 'de-DE')
  assert.equal(resolveNativeLocale(null, ['fr-CA', 'en-US']), 'fr-CA')
  assert.equal(resolveNativeLocale({ version: 2, resolvedLocale: 'de-DE' }, ['ja-JP']), 'ja-JP')
  assert.equal(resolveNativeLocale({ version: 1, resolvedLocale: 'xx-XX', workspaceLanguage: null }, []), 'en-US')
})

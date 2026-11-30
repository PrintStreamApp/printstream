import assert from 'node:assert/strict'
import { test } from 'node:test'
import { message, registerCatalog, text } from '@printstream/shared'
import { applyLocale, i18n, joinClauses, refreshTranslations, trTextOr } from './i18n'

test('the web and the shared formatter pick the same plural form in every case', async () => {
  registerCatalog('en-US', { 'test.web-plural.one': '{{count}} printer', 'test.web-plural.other': '{{count}} printers' })
  registerCatalog('fr-FR', { 'test.web-plural.one': '{{count}} imprimante', 'test.web-plural.other': '{{count}} imprimantes', 'test.web-plural.many': '{{count}} d’imprimantes' })
  for (const locale of ['en-US', 'fr-FR', 'ja-JP'] as const) {
    refreshTranslations(locale)
    await i18n.changeLanguage(locale)
    for (const count of [0, 1, 2, 1000000]) {
      assert.equal(i18n.t('test.web-plural', { count }), message(locale, 'test.web-plural', { count }), `${locale} ${count}`)
    }
  }
})

test('inserted names reach React unescaped, so they are not shown as entities', async () => {
  registerCatalog('en-US', { 'test.web-open': 'Open {{name}}' })
  refreshTranslations('en-US')
  await i18n.changeLanguage('en-US')
  assert.equal(i18n.t('test.web-open', { name: "Ryan's X1 & <Co>" }), "Open Ryan's X1 & <Co>")
})

test('server text falls back to its English field when absent or unknown to this build', async () => {
  registerCatalog('en-US', { 'test.web-known': 'Known {{name}}' })
  refreshTranslations('en-US')
  await i18n.changeLanguage('en-US')
  assert.equal(trTextOr(text('test.web-known', { name: 'X1' }), 'English field'), 'Known X1')
  // A newer server's key this build lacks, at the top or nested in a value, shows the English.
  assert.equal(trTextOr(text('test.web-newer-key'), 'English field'), 'English field')
  assert.equal(trTextOr(text('test.web-known', { name: text('test.web-newer-key') }), 'English field'), 'English field')
  // An older server that sends no text.
  assert.equal(trTextOr(undefined, 'English field'), 'English field')
  assert.equal(trTextOr(null, null), null)
})


test('clauses join with the shown language\'s own separator, spaces included', async () => {
  try {
    await applyLocale('fr-FR')
    assert.equal(joinClauses(['un', 'deux']), 'un\u202f; deux')
    await applyLocale('zh-CN')
    assert.equal(joinClauses(['一', '二']), '一；二')
  } finally {
    await applyLocale('en-US')
  }
  assert.equal(joinClauses(['one', 'two']), 'one; two')
})

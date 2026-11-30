import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DEFAULT_LOCALE, LOCALE_ALIASES, LOCALE_IDENTITIES, TRANSLATED_CATALOGS, catalogFor } from './locales.mjs'

const sharedLocales = readFileSync(new URL('../../packages/shared/src/locales.ts', import.meta.url), 'utf8')

/** The quoted identities of one `export const <name> = [...]` list in `locales.ts`. */
function declaredList(name) {
  const list = sharedLocales.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))?.[1] ?? ''
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1])
}

test('the script copy of the identities matches the shared TypeScript list', () => {
  assert.deepEqual(LOCALE_IDENTITIES, declaredList('supportedLocales'))
  assert.deepEqual([DEFAULT_LOCALE, ...TRANSLATED_CATALOGS].sort(), declaredList('wordingCatalogs').sort())
})

test('the aliases match the shared catalog mapping', () => {
  const mapping = sharedLocales.match(/export const localeCatalogs = \{([^}]*)\}/)?.[1] ?? ''
  const pairs = Object.fromEntries([...mapping.matchAll(/'([^']+)': '([^']+)'/g)].map((match) => [match[1], match[2]]))
  for (const locale of LOCALE_IDENTITIES) assert.equal(catalogFor(locale), pairs[locale], locale)
  assert.deepEqual(LOCALE_ALIASES, { 'en-CA': 'en-US', 'fr-CA': 'fr-FR' })
})

test('catalogFor refuses a value that is not one of the nine', () => {
  assert.throws(() => catalogFor('it-IT'), /not one of the nine/)
})

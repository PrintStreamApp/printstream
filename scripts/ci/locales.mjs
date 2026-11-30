/**
 * The nine locale identities and the wording catalog each one reads, for the dependency-free
 * release and store scripts, which run from a bare checkout and cannot import the TypeScript list in
 * `packages/shared/src/locales.ts`. `locales.test.mjs` keeps this copy equal to that one.
 *
 * A locale identity (`fr-CA`) is what a user picks and what a store lists; a wording catalog
 * (`fr-FR`) is the text it reads. The two Canadian identities are aliases (app-standards LOC-5).
 */

/** The nine identities, in the standard's order. */
export const LOCALE_IDENTITIES = ['en-US', 'en-CA', 'es-ES', 'fr-FR', 'fr-CA', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP']

/** The default identity and the source wording: every other catalog is translated from it. */
export const DEFAULT_LOCALE = 'en-US'

/** Each alias identity and the wording catalog it reads. */
export const LOCALE_ALIASES = { 'en-CA': 'en-US', 'fr-CA': 'fr-FR' }

/** The six translated wording catalogs: every identity that is neither English nor an alias. */
export const TRANSLATED_CATALOGS = LOCALE_IDENTITIES.filter(
  (locale) => locale !== DEFAULT_LOCALE && !(locale in LOCALE_ALIASES),
)

/**
 * The wording catalog an identity reads.
 *
 * @param {string} locale one of the nine identities
 * @returns {string} the identity itself, or its alias target
 * @throws when the value is not one of the nine
 */
export function catalogFor(locale) {
  if (!LOCALE_IDENTITIES.includes(locale)) {
    throw new Error(`${locale} is not one of the nine locale identities (${LOCALE_IDENTITIES.join(', ')}).`)
  }
  return LOCALE_ALIASES[locale] ?? locale
}

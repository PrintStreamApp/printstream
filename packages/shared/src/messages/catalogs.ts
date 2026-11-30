/**
 * PrintStream's wording catalogs (app-standards LOC-6 to LOC-8) and the one formatter every client
 * uses: the web through i18next, the API for text it sends (errors, notifications, email), and
 * the native hosts directly.
 *
 * Keys are dotted ids, area first (`ams.drying.risk-label`), never English sentences (D-099).
 * Placeholders are `{{name}}`. Shared code that produces user-facing text returns a
 * {@link LocalizedText} (a key and its parameters) instead of an English string, so each client
 * renders it in its own user's language; nested `LocalizedText` parameters are rendered first.
 *
 * `en-US` is bundled with this module because it is the per-key fallback (LOC-4); the other six
 * wording catalogs load on demand through {@link loadCatalog}, so a browser downloads only the one
 * it shows. Cloud-only wording lives in a private catalog that the private module adds with
 * {@link registerCatalog}; the public build never sees it.
 */
import { localeCatalogs, type Locale, type WordingCatalog } from '../locales.js'
import enUS from './en-US.json' with { type: 'json' }
import { isLocalizedText, text, type LocalizedText, type MessageParam, type MessageParams } from './localized-text.js'

// The catalog-free half (the text type, `text()`, `LocalizedError`) lives in its own module so a
// Web Worker can use it without bundling the catalogs; re-exported so existing imports keep working.
export * from './localized-text.js'

type Catalog = Readonly<Record<string, string>>

const PLACEHOLDER = /{{\s*(\w+)\s*}}/g

/** The wording catalog every other one falls back to, key by key (LOC-4). */
const ENGLISH: WordingCatalog = 'en-US'

/** The loaded wording, once {@link loadedCatalogs} has created it. */
let loaded: Map<WordingCatalog, Record<string, string>> | undefined

/**
 * Loaded wording, per catalog; `en-US` is always present. Private catalogs are merged in, into a
 * copy, so the bundled JSON module is never mutated.
 *
 * Created on first use rather than when the module loads. A module-level copy of the English JSON is
 * a statement no bundler can drop (spreading an object may run getters), so it shipped the whole
 * English catalog in every bundle that imported anything from here, including Web Workers that only
 * use the catalog-free re-exports such as `text()`. Inside a function it ships only with code that
 * reads the catalogs.
 */
function loadedCatalogs(): Map<WordingCatalog, Record<string, string>> {
  loaded ??= new Map([['en-US', { ...enUS }]])
  return loaded
}

/**
 * Joins texts with a separator that is itself catalog text: `separatorKey` names a message with
 * `{{before}}` and `{{after}}` placeholders (such as `common.join.bar`, English "{{before}} | {{after}}"),
 * applied pairwise so the result stays one text rendered in one language. For lists of independent
 * facts that need a fixed separator; a list in running prose passes an array value instead, which
 * the locale's list formatting joins.
 */
export function chainTexts(separatorKey: string, [first, ...rest]: readonly [LocalizedText, ...LocalizedText[]]): LocalizedText {
  return rest.reduce<LocalizedText>((joined, part) => text(separatorKey, { before: joined, after: part }), first)
}

/**
 * Adds wording to a catalog, such as the private module's cloud-only strings. A key that already
 * exists is a programming error (two owners for one string), so it throws rather than overwrite.
 */
export function registerCatalog(wording: WordingCatalog, entries: Catalog): void {
  const target = loadedCatalogs().get(wording) ?? {}
  for (const [key, value] of Object.entries(entries)) {
    if (Object.hasOwn(target, key) && target[key] !== value) {
      throw new Error(`Catalog ${wording} already defines "${key}"`)
    }
    target[key] = value
  }
  loadedCatalogs().set(wording, target)
}

/** The bundled loaders for the six catalogs that are not shipped with this module. */
const catalogLoaders: Record<Exclude<WordingCatalog, 'en-US'>, () => Promise<{ default: Catalog }>> = {
  'es-ES': () => import('./es-ES.json', { with: { type: 'json' } }),
  'fr-FR': () => import('./fr-FR.json', { with: { type: 'json' } }),
  'de-DE': () => import('./de-DE.json', { with: { type: 'json' } }),
  'zh-CN': () => import('./zh-CN.json', { with: { type: 'json' } }),
  'pt-BR': () => import('./pt-BR.json', { with: { type: 'json' } }),
  'ja-JP': () => import('./ja-JP.json', { with: { type: 'json' } })
}

/**
 * Another set of catalogs merged into these, such as the hosted edition's cloud-only wording. Its
 * English is registered at once (it is the fallback); its translations load with the public ones.
 */
export interface CatalogSource {
  readonly english: Catalog
  /** Loads one translated wording catalog; may resolve to an empty catalog. */
  load(wording: Exclude<WordingCatalog, 'en-US'>): Promise<Catalog>
}

const extraSources: CatalogSource[] = []
/** Translated wordings whose public catalog has loaded, so a source added later can catch up. */
const loadedTranslations = new Set<Exclude<WordingCatalog, 'en-US'>>()

/**
 * Adds a {@link CatalogSource}. Its keys must not collide with any already registered; a collision
 * throws here, synchronously, as the programming error it is. Its English is available at once; for
 * a translated wording that has already loaded (the source arrived after the shown language did, as
 * a lazily loaded module does), its translations are loaded now, and the returned promise settles
 * once they are in, so a client that copies the catalogs (i18next) can copy them again. The promise
 * never rejects: a failed load leaves that wording on English, as {@link loadCatalog} does.
 */
export function addCatalogSource(source: CatalogSource): Promise<void> {
  registerCatalog(ENGLISH, source.english)
  extraSources.push(source)
  return catchUpLoadedTranslations(source)
}

/** Loads a newly added source's translations for every wording that has already loaded. */
async function catchUpLoadedTranslations(source: CatalogSource): Promise<void> {
  await Promise.all([...loadedTranslations].map(async (wording) => {
    try {
      registerCatalog(wording, await source.load(wording))
    } catch (error) {
      console.warn(`[l10n] could not load a ${wording} catalog source; showing English`, error)
    }
  }))
}

/**
 * Makes a locale's wording available to {@link message}. Resolves once the catalog is loaded; a
 * catalog that fails to load leaves that locale on the `en-US` fallback, so text never goes blank.
 */
export async function loadCatalog(locale: Locale): Promise<void> {
  const wording = localeCatalogs[locale]
  if (wording === 'en-US') return
  try {
    const module = await catalogLoaders[wording]()
    registerCatalog(wording, module.default)
    // Recorded before the sources load, so a source added meanwhile loads this wording itself. It
    // may then be registered twice, which is harmless because a source's `load` returns the same
    // catalog every time (a bundled JSON module).
    loadedTranslations.add(wording)
    for (const source of extraSources) registerCatalog(wording, await source.load(wording))
  } catch (error) {
    console.warn(`[l10n] could not load the ${wording} catalog; showing English`, error)
  }
}

/**
 * The plural categories a catalog may use as the last segment of a plural key, in the CLDR
 * vocabulary `Intl.PluralRules` returns: `printer.count.one`, `printer.count.other`.
 */
export const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const

/**
 * The entry a key has in one catalog. A key with a numeric `count` parameter and no plain entry is
 * a plural: the catalog's `<key>.<category>` for the count in that catalog's language, then its
 * `<key>.other`. This matches i18next with `pluralSeparator: '.'`, so the web and the API pick the
 * same form.
 */
function lookup(catalog: Readonly<Record<string, string>> | undefined, language: string, key: string, params: MessageParams): string | undefined {
  if (!catalog) return undefined
  if (Object.hasOwn(catalog, key)) return catalog[key]
  const count = params.count
  if (typeof count !== 'number') return undefined
  const category = new Intl.PluralRules(language).select(count)
  for (const candidate of [`${key}.${category}`, `${key}.other`]) {
    if (Object.hasOwn(catalog, candidate)) return catalog[candidate]
  }
  return undefined
}

/**
 * The text a key has in a locale's catalog, falling back to `en-US` (with English plural rules,
 * as i18next does), then to the key itself.
 */
function template(locale: Locale, key: string, params: MessageParams): string {
  return lookup(loadedCatalogs().get(localeCatalogs[locale]), locale, key, params)
    ?? lookup(loadedCatalogs().get(ENGLISH), ENGLISH, key, params)
    ?? key
}

/**
 * Renders one message. Inserted values are never re-read as templates or keys, so user content
 * such as a file name containing `{{x}}` is shown exactly as written. A placeholder with no value
 * is left visible so the gap is noticed rather than silently dropped. A numeric `count` value
 * also picks the plural form (see {@link lookup}).
 */
export function message(locale: Locale, key: string, params: MessageParams = {}): string {
  return template(locale, key, params).replace(PLACEHOLDER, (token, name: string) => {
    if (!Object.hasOwn(params, name)) return token
    return renderParam(locale, params[name] as MessageParam)
  })
}

/** One placeholder value as text in a locale. */
function renderParam(locale: Locale, value: MessageParam): string {
  if (Array.isArray(value)) {
    const items = (value as readonly LocalizedText[]).map((item) => renderText(locale, item))
    // One list rule app-wide (batch 1): joined with the locale's "and", as the web's formatList does.
    return new Intl.ListFormat(locale, { type: 'conjunction', style: 'long' }).format(items)
  }
  return isLocalizedText(value) ? renderText(locale, value) : String(value)
}

/** Renders a {@link LocalizedText} in a locale. */
export function renderText(locale: Locale, value: LocalizedText): string {
  return message(locale, value.key, value.params)
}

/**
 * A copy of one wording catalog as loaded so far (including registered private wording), for
 * clients such as i18next that keep their own copy. Empty until {@link loadCatalog} has run.
 */
export function catalogEntries(wording: WordingCatalog): Record<string, string> {
  return { ...(loadedCatalogs().get(wording) ?? {}) }
}

/**
 * Whether a key exists in any loaded catalog, as a plain entry or a plural one, so a client can
 * tell a known message code. Usually that is the `en-US` catalog, but a catalog source may register
 * a translation without its English, and its keys are still this build's: a translation never has
 * a key English lacks (`check:l10n`).
 */
export function hasMessage(key: string): boolean {
  for (const catalog of loadedCatalogs().values()) {
    if (Object.hasOwn(catalog, key) || Object.hasOwn(catalog, `${key}.other`)) return true
  }
  return false
}

/**
 * Whether this build's catalog knows a text's key and every key nested in its values, so text
 * received from another build (a newer server or service) is shown only when it can be rendered,
 * and its English is used otherwise.
 */
export function hasMessageText(value: LocalizedText): boolean {
  if (!hasMessage(value.key)) return false
  return Object.values(value.params ?? {}).every((param) => {
    if (Array.isArray(param)) return param.every((item) => !isLocalizedText(item) || hasMessageText(item))
    return !isLocalizedText(param) || hasMessageText(param)
  })
}

/** The `en-US` keys, for checks and tests. */
export function englishKeys(): string[] {
  return Object.keys(loadedCatalogs().get(ENGLISH) as Record<string, string>)
}

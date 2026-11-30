/**
 * The web app's translation runtime (app-standards LOC-4, LOC-6).
 *
 * Wording comes from the shared catalogs in `@printstream/shared` (the same text the API and the
 * native hosts use), loaded into i18next so React components re-render when the language changes.
 * Keys are dotted ids used as flat keys (`keySeparator: false`); placeholders are `{{name}}`.
 * Text that the API or shared code returns as a catalog key and values is rendered with the shared
 * formatter instead (`trText`), because its values can be nested messages or lists.
 *
 * The language is the workspace's language (`GeneralSettings.language`), otherwise the browser's
 * preferences ("Use system language"), resolved by the shared `resolveLocale`. Before the
 * workspace's settings arrive, the language this browser last saw for it is used (a cache). `en-US` ships in the main bundle and is the per-key fallback; another
 * catalog is fetched when first needed, and English shows until it arrives, never a blank.
 *
 * The choice changes wording only: dates, numbers and the clock follow the region setting.
 */
import { useCallback, useMemo } from 'react'
import i18next from 'i18next'
import { initReactI18next, useTranslation } from 'react-i18next'
import {
  catalogEntries,
  hasMessageText,
  loadCatalog,
  localeCatalogs,
  renderText,
  resolveLocale,
  supportedLocales,
  type Locale,
  type LocalizedText
} from '@printstream/shared'
import { workspaceLanguageCacheKey } from '../lib/storageKeys'
import { joinSentencesIn } from './sentences'
import { installTextErrorRenderer } from './textError'
import { readStoredValue, removeStoredValue, writeStoredValue } from '../lib/browserStorageKeys'

/** The browser's ordered language preferences, or none outside a browser. */
function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return []
  return navigator.languages?.length ? navigator.languages : [navigator.language].filter(Boolean)
}

/** The locale to show for a workspace language (`null`: the browser's preferences). */
export function resolveDisplayLocale(workspaceLanguage: string | null): Locale {
  return resolveLocale(browserLanguages(), workspaceLanguage)
}

/** The workspace language this browser last saw, or null for "Use system language". */
function cachedWorkspaceLanguage(): string | null {
  try {
    return readStoredValue(workspaceLanguageCacheKey)
  } catch {
    return null
  }
}

/**
 * Records the workspace's language and reports whether the shown language must change to match
 * it. The caller decides how (`WorkspaceLanguageSync` reloads the app, asking first when work
 * would be lost); the next start uses the recorded language, so the reload happens once.
 */
export function noteWorkspaceLanguage(workspaceLanguage: Locale | null): { changed: boolean; next: Locale; remembered: boolean } {
  let remembered = true
  try {
    if (workspaceLanguage) writeStoredValue(workspaceLanguageCacheKey, workspaceLanguage)
    else removeStoredValue(workspaceLanguageCacheKey)
    remembered = cachedWorkspaceLanguage() === workspaceLanguage
  } catch {
    // Storage blocked (private mode): a reload would start in the old language again, so the
    // caller switches in place instead.
    remembered = false
  }
  const next = resolveDisplayLocale(workspaceLanguage)
  return { changed: next !== currentLocale, next, remembered }
}

let currentLocale: Locale = resolveDisplayLocale(cachedWorkspaceLanguage())

export const i18n = i18next.createInstance()
void i18n.use(initReactI18next).init({
  resources: { 'en-US': { translation: catalogEntries('en-US') } },
  lng: currentLocale,
  supportedLngs: [...supportedLocales],
  fallbackLng: 'en-US',
  load: 'currentOnly',
  keySeparator: false,
  nsSeparator: false,
  // Plural forms are `<key>.<category>` (`printer.count.one`), the shape the shared formatter reads.
  pluralSeparator: '.',
  initAsync: false,
  interpolation: { escapeValue: false },
  // `bindI18nStore: 'added'` re-renders components when wording is copied in after they rendered
  // (a catalog source that loads after the shown language, see `refreshTranslations`).
  react: { useSuspense: false, bindI18nStore: 'added' }
})

/**
 * Translates an application-owned key in the current language. React escapes the result, so an
 * inserted value (a printer or file name) can never become markup.
 */
export function tr(key: string, params?: Record<string, string | number>): string {
  return i18n.t(key, params ?? {}) as string
}

/** Renders text the API or shared code returned as a catalog key and values. */
export function trText(value: LocalizedText): string {
  return renderText(currentLocale, value)
}

// Errors raised by code that also runs in a worker carry catalog text (`textError.ts`); on the page
// their message renders it in the shown language.
installTextErrorRenderer(trText)

/**
 * Renders catalog text the server sent beside its English field, falling back to that English
 * when the text is absent (an older server) or names a key this build does not know yet (a newer
 * server), so the reader sees a sentence rather than a raw key.
 */
export function trTextOr<Fallback extends string | null | undefined>(
  value: LocalizedText | null | undefined,
  english: Fallback
): string | Fallback {
  return value && hasMessageText(value) ? trText(value) : english
}

/**
 * The translators for a React component. Using the hook (rather than calling `tr` directly) makes
 * the component re-render when the language changes.
 */
export function useTr(): { tr: typeof tr; trText: typeof trText } {
  const { t } = useTranslation()
  // Stable while the language stays the same (i18next gives a new `t` when it changes), so a
  // memo or effect that lists `tr` recomputes on a language change and not on every render.
  const translate = useCallback<typeof tr>((key, params) => t(key, params ?? {}) as string, [t])
  return useMemo(() => ({ tr: translate, trText }), [translate])
}

/** The locale currently shown. */
export function currentDisplayLocale(): Locale {
  return currentLocale
}

/**
 * Joins whole translated sentences the way the shown language writes consecutive sentences: with a
 * space in English, with none in Chinese and Japanese. Empty parts are skipped.
 */
export function joinSentences(sentences: ReadonlyArray<string | null | undefined | false>): string {
  return joinSentencesIn(currentLocale, sentences)
}

/**
 * Joins clauses that each describe one problem, the way the shown language separates them (a
 * semicolon in English, one after a narrow no-break space in French, a full-width one in Chinese and a
 * full stop in Japanese). For clauses that are not
 * list items, where "and" would be wrong.
 */
export function joinClauses(clauses: readonly string[]): string {
  return clauses.join(tr('common.clause-separator'))
}

/**
 * Joins items the way the shown language writes a list, for values inserted into a sentence:
 * "A1, P1S, and X1C" in English, with the language's own separators and "and" elsewhere.
 */
export function formatList(items: readonly string[]): string {
  return new Intl.ListFormat(currentLocale, { type: 'conjunction', style: 'long' }).format(items)
}

/**
 * Copies a locale's loaded wording into i18next. Called after a catalog loads, and again by the
 * private module after it registers its cloud-only wording.
 */
export function refreshTranslations(locale: Locale = currentLocale): void {
  const wording = localeCatalogs[locale]
  i18n.addResourceBundle(locale, 'translation', catalogEntries(wording), true, true)
  if (locale !== 'en-US') i18n.addResourceBundle('en-US', 'translation', catalogEntries('en-US'), true, true)
}

/**
 * Switches the shown language in place, so open forms and queued work survive. Wording follows as
 * soon as the catalog has loaded, and `<html lang>` follows the choice (LOC-10).
 */
export async function applyLocale(locale: Locale): Promise<void> {
  currentLocale = locale
  if (typeof document !== 'undefined') document.documentElement.lang = locale
  await loadCatalog(locale)
  refreshTranslations(locale)
  await i18n.changeLanguage(locale)
}

/**
 * Settles once the first shown language's catalog has loaded (or failed to, leaving English), for
 * text set before React renders, such as the boot splash. Never rejects: `loadCatalog` logs and
 * keeps English on failure, and anything else that fails while applying it is logged here.
 */
export const localeReady: Promise<void> = applyLocale(currentLocale).catch((error: unknown) => {
  console.warn('[l10n] could not apply the shown language', error)
})

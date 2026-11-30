/**
 * The nine-locale set every PrintStream client speaks (app-standards LOC-1 to LOC-5), and the one
 * resolver that turns a user's language preferences into a locale identity.
 *
 * A locale identity (`fr-CA`) is what the user picks and what the OS and stores see; a wording
 * catalog (`fr-FR`) is the set of strings it reads. Nine identities share seven catalogs: the two
 * Canadian identities read the United States English and France French wording through
 * `localeCatalogs`, never through duplicated files.
 *
 * The choice of language changes wording only. Dates, numbers and the clock follow the user's
 * region setting, and user content (printer names, file names, job names) is never translated.
 */
import { z } from 'zod'

/** The nine identities, in the standard order the language picker and every declaration use. */
export const supportedLocales = [
  'en-US',
  'en-CA',
  'es-ES',
  'fr-FR',
  'fr-CA',
  'de-DE',
  'zh-CN',
  'pt-BR',
  'ja-JP'
] as const

export const localeSchema = z.enum(supportedLocales)
export type Locale = z.infer<typeof localeSchema>

/** The default identity, and the catalog every other catalog is checked against. */
export const DEFAULT_LOCALE: Locale = 'en-US'

/** The seven wording catalogs. */
export const wordingCatalogs = ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP'] as const
export type WordingCatalog = (typeof wordingCatalogs)[number]

/** Which wording catalog each identity reads (LOC-5): the regional identities survive as choices. */
export const localeCatalogs = {
  'en-US': 'en-US',
  'en-CA': 'en-US',
  'es-ES': 'es-ES',
  'fr-FR': 'fr-FR',
  'fr-CA': 'fr-FR',
  'de-DE': 'de-DE',
  'zh-CN': 'zh-CN',
  'pt-BR': 'pt-BR',
  'ja-JP': 'ja-JP'
} as const satisfies Record<Locale, WordingCatalog>

/** Each identity's name in its own language, as the language picker shows it. */
export const localeNames: Record<Locale, string> = {
  'en-US': 'English (United States)',
  'en-CA': 'English (Canada)',
  'es-ES': 'Español (España)',
  'fr-FR': 'Français (France)',
  'fr-CA': 'Français (Canada)',
  'de-DE': 'Deutsch (Deutschland)',
  'zh-CN': '简体中文（中国）',
  'pt-BR': 'Português (Brasil)',
  'ja-JP': '日本語（日本）'
}

/** Latin-script languages whose explicit `Latn` subtag means nothing for matching. */
const LATIN_LANGUAGES = new Set(['en', 'es', 'fr', 'de', 'pt'])

/** Regions whose plain `zh` means Traditional Chinese, which must never get the Simplified catalog. */
const TRADITIONAL_CHINESE_REGIONS = new Set(['TW', 'HK', 'MO'])

/** Canonical BCP 47 form of a tag, or null when it is not a valid tag. */
function canonicalTag(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 100) return null
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null
  } catch {
    return null
  }
}

/**
 * The supported identity a value names exactly (case-insensitive), or null.
 *
 * Used for stored or explicit choices, which must be one of the nine and are never widened to a
 * relative the way device preferences are.
 */
export function normalizeLocale(value: unknown): Locale | null {
  if (typeof value !== 'string') return null
  const wanted = value.trim().toLowerCase()
  return supportedLocales.find((locale) => locale.toLowerCase() === wanted) ?? null
}

/**
 * The language and script family a tag belongs to, used to match a preference to a relative
 * (`fr-CH` to `fr-FR`). Chinese is split by script so Traditional and Simplified never meet.
 */
function languageFamily(tag: string): string {
  const { language, script, region } = new Intl.Locale(tag)
  if (language === 'zh') {
    if (script) return `zh-${script}`
    return region && TRADITIONAL_CHINESE_REGIONS.has(region) ? 'zh-Hant' : 'zh-Hans'
  }
  if (script && !(script === 'Latn' && LATIN_LANGUAGES.has(language))) return `${language}-${script}`
  return language
}

/**
 * Picks the locale identity to show (LOC-4).
 *
 * An explicit choice that names one of the nine wins. Otherwise each preference is tried in order:
 * an exact identity match first, then the first supported identity of the same language and script
 * family (`fr-CH` gets `fr-FR`, `pt-PT` gets `pt-BR`). Traditional Chinese never matches the
 * Simplified catalog; it falls through to the next preference, skipping a later generic `zh` or
 * `zh-Hans` (a Simplified preference with a region, such as `zh-CN`, still counts). With nothing
 * matched, `en-US`.
 *
 * @param preferences The user's ordered language preferences, such as `navigator.languages` or the
 *   tags of an `Accept-Language` header. Invalid tags are skipped.
 * @param override A stored or explicit choice; ignored unless it is one of the nine identities.
 */
export function resolveLocale(preferences: readonly string[], override?: unknown): Locale {
  const explicit = normalizeLocale(override)
  if (explicit) return explicit

  // A reader who asked for Traditional Chinese first must not get the Simplified catalog through
  // a later generic `zh` or `zh-Hans` (Linux expands zh_TW to "zh_TW, zh"; browsers add "zh").
  let wantsTraditionalChinese = false
  for (const preference of preferences) {
    const canonical = canonicalTag(preference)
    if (!canonical) continue

    const parsed = new Intl.Locale(canonical)
    if (parsed.language === 'zh') {
      if (languageFamily(canonical) === 'zh-Hant') wantsTraditionalChinese = true
      else if (wantsTraditionalChinese && !parsed.region) continue
    }
    const script = parsed.script === 'Latn' && LATIN_LANGUAGES.has(parsed.language) ? undefined : parsed.script
    const exact = normalizeLocale([parsed.language, script, parsed.region].filter(Boolean).join('-'))
    if (exact) return exact

    const family = languageFamily(canonical)
    const relative = supportedLocales.find((locale) => languageFamily(locale) === family)
    if (relative) return relative
  }

  return DEFAULT_LOCALE
}

/**
 * The language tags of an `Accept-Language` header, highest quality first. Malformed entries are
 * dropped; `*` is ignored because it names no language.
 */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return []
  return header
    .split(',')
    .map((part, index) => {
      const [tag = '', ...parameters] = part.trim().split(';')
      const qualityParameter = parameters.find((parameter) => parameter.trim().startsWith('q='))
      const quality = qualityParameter ? Number(qualityParameter.trim().slice(2)) : 1
      return { tag: tag.trim(), quality: Number.isFinite(quality) ? quality : 0, index }
    })
    .filter((entry) => entry.tag && entry.tag !== '*' && entry.quality > 0)
    .sort((left, right) => right.quality - left.quality || left.index - right.index)
    .map((entry) => entry.tag)
}

/**
 * What the web app tells a native host (the desktop app, the Android app) about the language it
 * shows, so the host's own text (tray and app menus, native dialogs, notification channels, the
 * local shell's pages) matches it. The host keeps the last payload for offline, background and
 * restart use; before it has one, it resolves from the device's languages with `resolveLocale`.
 *
 * `resolvedLocale` is the language the web is showing. `workspaceLanguage` is the workspace's
 * chosen language, or null when it follows each device ("Use system language"), so a host can tell
 * a deliberate choice from a device default. Additive: a host ignores fields it does not know.
 */
export const nativeLocaleSchema = z.object({
  version: z.literal(1),
  resolvedLocale: localeSchema,
  workspaceLanguage: localeSchema.nullable()
})
export type NativeLocale = z.infer<typeof nativeLocaleSchema>

/**
 * The locale a native host shows its own text in: the web's last payload when it has one, else the
 * device's language preferences.
 *
 * @param stored The last payload the web sent, as stored (unvalidated); anything invalid is ignored.
 * @param deviceLanguages The OS's ordered language preferences.
 */
export function resolveNativeLocale(stored: unknown, deviceLanguages: readonly string[]): Locale {
  const parsed = nativeLocaleSchema.safeParse(stored)
  if (parsed.success) return parsed.data.resolvedLocale
  return resolveLocale(deviceLanguages)
}

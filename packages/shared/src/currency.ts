/**
 * The workspace currency: the ISO 4217 code spool prices and cost estimates are shown in.
 *
 * One workspace, one currency. Spool prices are recorded money (`costCents` plus a `currency`
 * the server stamps from this setting), while slice estimates come from BambuStudio's unit-less
 * "money/kg" and can only ever be labelled with it. PrintStream never converts: changing the
 * workspace currency relabels every priced spool in the workspace, amounts unchanged.
 *
 * Hosted billing has its own, unrelated currency (`private/regional-pricing.ts`); neither reads
 * the other.
 */
import { z } from 'zod'

/** The currency a workspace uses until someone chooses one: existing and self-hosted workspaces read it. */
export const DEFAULT_CURRENCY = 'USD'

/** Codes accepted where `Intl.supportedValuesOf` is unavailable (older WebViews): any well-formed code. */
const WELL_FORMED_CURRENCY_CODE = /^[A-Z]{3}$/

let supportedCurrencyCodes: ReadonlySet<string> | null | undefined

/**
 * The runtime's ISO 4217 list, or null when the runtime cannot list currencies. Cached, since
 * the list cannot change while the process runs.
 */
function runtimeCurrencyCodes(): ReadonlySet<string> | null {
  if (supportedCurrencyCodes !== undefined) return supportedCurrencyCodes
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: 'currency') => string[] }
  try {
    supportedCurrencyCodes = typeof intl.supportedValuesOf === 'function'
      ? new Set(intl.supportedValuesOf('currency'))
      : null
  } catch {
    supportedCurrencyCodes = null
  }
  return supportedCurrencyCodes
}

/**
 * Whether `code` is an uppercase ISO 4217 code this runtime knows. The list differs slightly
 * between Node and browsers, so the server's answer is the authoritative one; a runtime that
 * cannot list currencies accepts any well-formed code.
 */
export function isSupportedCurrencyCode(code: string): boolean {
  if (!WELL_FORMED_CURRENCY_CODE.test(code)) return false
  const known = runtimeCurrencyCodes()
  return known ? known.has(code) : true
}

/**
 * The ISO 4217 codes this runtime can name, sorted. Empty when the runtime cannot list them;
 * a picker then offers only the current and default codes.
 */
export function listSupportedCurrencyCodes(): string[] {
  const known = runtimeCurrencyCodes()
  return known ? [...known].sort() : []
}

/** An ISO 4217 currency code, trimmed and uppercased before it is checked. */
export const currencyCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine(isSupportedCurrencyCode)

/**
 * A stored currency setting, or the default for an absent, empty or unknown value. Never throws:
 * a bad row must not break every screen that shows money.
 */
export function parseCurrencySetting(value: string | null | undefined): string {
  const parsed = currencyCodeSchema.safeParse(value ?? '')
  return parsed.success ? parsed.data : DEFAULT_CURRENCY
}

/**
 * `GET /api/settings/currency-usage`: how many recorded prices (today, spool prices) a change of
 * the workspace currency would relabel. The Currency card confirms first only when this is above 0.
 */
export const currencyUsageSchema = z.object({
  pricedRecordCount: z.number().int().nonnegative()
})

export type CurrencyUsage = z.infer<typeof currencyUsageSchema>

/**
 * The first currency a new hosted workspace gets, guessed from the browser language its creator
 * signed up with (the Accept-Language tag, not an app locale: en-CA and fr-CA are regions the
 * app has no catalog for). The language names a country only loosely, so this is a starting
 * point the person can change. Keyed by lowercase tag. A bare language tag names no country, so
 * only Japanese (spoken in one currency area) maps without one.
 */
const SIGN_UP_LANGUAGE_CURRENCIES: Readonly<Record<string, string>> = {
  'en-us': 'USD',
  'en-ca': 'CAD',
  'fr-ca': 'CAD',
  'fr-fr': 'EUR',
  'de-de': 'EUR',
  'es-es': 'EUR',
  'pt-br': 'BRL',
  'ja-jp': 'JPY',
  ja: 'JPY',
  'zh-cn': 'CNY'
}

/**
 * The currency to seed for a workspace created from a browser whose first language is `tag`
 * (for example "fr-CA"), or null when the tag is missing or not one of the mapped ones, which
 * leaves the workspace on the default.
 */
export function currencyForSignUpLanguage(tag: string | null | undefined): string | null {
  if (!tag) return null
  return SIGN_UP_LANGUAGE_CURRENCIES[tag.trim().toLowerCase()] ?? null
}

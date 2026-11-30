/**
 * Number-and-symbol-unit formatting for the web app ("125 g"), one spacing rule per wording
 * language. Durations live in `time.ts`; this module covers symbol units such as g, kg and GB, whose
 * spacing the language decides, not the unit.
 *
 * Rules (from each language's translation glossary, the same rule its catalog sentences use, as
 * in "~{{grams}} g"):
 * - English, German, Spanish, Portuguese, Japanese and Chinese: a plain space ("125 g").
 * - French: a no-break space U+00A0 between the two.
 */
import { localeCatalogs, type Locale } from '@printstream/shared'

/** The separator each wording language writes between a number and a symbol unit, when not a plain space. */
const SYMBOL_UNIT_SEPARATORS: Readonly<Record<string, string>> = {
  fr: '\u00A0'
}

/**
 * The separator between a number and a symbol unit in the shown `locale`. Spacing is wording, so
 * it follows the catalog the locale reads (fr-CA reads fr-FR), as the duration units in `time.ts` do.
 */
function symbolUnitSeparator(locale: string): string {
  const wording: string = Object.hasOwn(localeCatalogs, locale) ? localeCatalogs[locale as Locale] : locale
  const language = wording.split('-')[0]?.toLowerCase() ?? ''
  return SYMBOL_UNIT_SEPARATORS[language] ?? ' '
}

/**
 * An already formatted number followed by a symbol unit ("31.65 kg", "1000 g"), with the shown
 * `locale`'s separator. For values whose digits the caller formats itself; grams go through
 * {@link formatGrams}.
 */
export function withSymbolUnit(value: string | number, unit: string, locale: string): string {
  return `${value}${symbolUnitSeparator(locale)}${unit}`
}

/**
 * A size in gigabytes (decimal, 10^9 bytes) with one decimal, in the reader's number format (the
 * browser region, as other numbers) and the shown `locale`'s unit spacing: "1.7 GB", "1,7 GB".
 */
export function formatGigabytes(bytes: number, locale: string): string {
  const value = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }).format(bytes / 1_000_000_000)
  return withSymbolUnit(value, 'GB', locale)
}

/** How {@link formatGrams} writes a weight. */
export interface FormatGramsOptions {
  /** Digits after the decimal point, written with `toFixed`; when omitted, rounds to whole grams. */
  fractionDigits?: number
}

/**
 * A weight in grams as shown in `locale`: "125 g" in English, with a no-break space in French.
 * The number keeps the fixed-point digits the callers have always written (no grouping).
 */
export function formatGrams(grams: number, locale: string, options: FormatGramsOptions = {}): string {
  const value = options.fractionDigits == null ? String(Math.round(grams)) : grams.toFixed(options.fractionDigits)
  return withSymbolUnit(value, 'g', locale)
}

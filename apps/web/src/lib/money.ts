/**
 * Rendering money in the workspace currency: the one place amounts become text.
 *
 * Every cost surface (the slice estimates panel, the slicing-job status line, the editor's
 * all-plates statistics, the filament manager's stock value and spool price field) formats
 * through here, with the workspace currency from `useWorkspaceCurrency` and the browser's own
 * region, as `docs/localization.md` requires for numbers. So an en-CA browser shows a CAD amount
 * as "$25.99" and a USD one as "US$25.99", and JPY shows no decimals. No catalog string or
 * component places a currency symbol by hand.
 *
 * Neither estimate source carries a currency: BambuStudio's `filament_cost` is "money/kg" with
 * no unit, so estimates can only be labelled with the workspace currency, never converted.
 */

/** How to format an amount. */
export interface MoneyFormatOptions {
  /** Round to whole units, as the approximate stock value does. */
  wholeUnits?: boolean
  /** A BCP 47 locale; the browser's own when omitted. Tests pass one for stable output. */
  locale?: string
}

/**
 * The `Intl` formatter for a currency, or null when the runtime rejects the code (a malformed
 * stored value; well-formed unknown codes format as the code itself).
 */
function currencyFormatter(currency: string, options: MoneyFormatOptions): Intl.NumberFormat | null {
  try {
    return new Intl.NumberFormat(options.locale, {
      style: 'currency',
      currency,
      // Both bounds, because some engines throw when only the maximum drops below the
      // currency's default minimum.
      ...(options.wholeUnits ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {})
    })
  } catch {
    return null
  }
}

/**
 * An amount in major units (25.99, not 2599) as display text in `currency`, rounded to that
 * currency's own decimals. Falls back to "CODE 25.99" if the runtime cannot format the code.
 */
export function formatMoney(amount: number, currency: string, options: MoneyFormatOptions = {}): string {
  const formatter = currencyFormatter(currency, options)
  if (formatter) return formatter.format(amount)
  return `${currency} ${amount.toFixed(options.wholeUnits ? 0 : 2)}`
}

/**
 * The symbol the browser shows for `currency` (for example "$", "CA$", "€"), for an input's
 * decorator. Falls back to the code itself.
 */
export function currencySymbol(currency: string, locale?: string): string {
  const formatter = currencyFormatter(currency, { locale })
  const symbol = formatter?.formatToParts(0).find((part) => part.type === 'currency')?.value
  return symbol ?? currency
}

/** How many decimals `currency` uses (2 for USD, 0 for JPY); 2 when the runtime cannot tell. */
export function currencyFractionDigits(currency: string): number {
  return currencyFormatter(currency, {})?.resolvedOptions().maximumFractionDigits ?? 2
}

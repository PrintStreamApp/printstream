import { currentDisplayLocale } from '../localization/i18n'

/**
 * A date-only editorial value (an announcement's date), written the way the shown language writes
 * dates. The calendar day is Toronto's, where the announcement was dated, so a reader in another
 * time zone never sees it shifted to the day before or after.
 */
export function formatDateOnly(value: string): string {
  return new Intl.DateTimeFormat(currentDisplayLocale(), {
    timeZone: 'America/Toronto',
    dateStyle: 'long'
  }).format(new Date(`${value}T12:00:00Z`))
}

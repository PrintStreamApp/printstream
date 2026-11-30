/**
 * Locale-aware time formatting helpers for the web app.
 *
 * Rules:
 * - same-day timestamps show only the time, e.g. `3:42 PM`
 * - same-year timestamps show month, day, and time, e.g. `Apr 27, 3:42 PM`
 * - older timestamps also include the year, e.g. `Apr 27, 2025, 3:42 PM`
 * - ETAs reuse the same clock format with a leading `~`
 * - next-day morning ETAs shown from the prior afternoon/evening stay time-only
 * - durations use compact narrow units in the shown language (`2h 15m` in en-US), through
 *   `formatElapsedMinutes` and `formatDurationSeconds`; Japanese and Chinese attach their units
 *   with no space (`3時間5分`, `31分钟`)
 */
import { localeCatalogs, type Locale } from '@printstream/shared'

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit'
})

const monthDayTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
})

const monthDayYearTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
})

function normalizeDate(value: Date | string | number): Date | null {
  const date = value instanceof Date ? new Date(value) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function getBrowserTimeZone(): string | undefined {
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone?.trim()
  return timeZone || undefined
}

function isSameDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
}

function isNextDay(left: Date, right: Date): boolean {
  const nextDay = new Date(right)
  nextDay.setHours(0, 0, 0, 0)
  nextDay.setDate(nextDay.getDate() + 1)

  return left.getFullYear() === nextDay.getFullYear()
    && left.getMonth() === nextDay.getMonth()
    && left.getDate() === nextDay.getDate()
}

export function formatClockTime(value: Date | string | number): string {
  const date = normalizeDate(value)
  return date ? timeFormatter.format(date) : ''
}

export function formatDateTime(value: Date | string | number, referenceDate: Date = new Date()): string {
  const date = normalizeDate(value)
  if (!date) return ''
  if (isSameDay(date, referenceDate)) return timeFormatter.format(date)
  if (date.getFullYear() === referenceDate.getFullYear()) return monthDayTimeFormatter.format(date)
  return monthDayYearTimeFormatter.format(date)
}

export function formatEtaFromNow(minutes: number, referenceDate: Date = new Date()): string {
  const completion = new Date(referenceDate.getTime() + minutes * 60_000)
  const shouldUseClockOnly = isSameDay(completion, referenceDate)
    || (isNextDay(completion, referenceDate) && referenceDate.getHours() >= 12 && completion.getHours() < 12)

  return `~${shouldUseClockOnly ? formatClockTime(completion) : formatDateTime(completion, referenceDate)}`
}

/**
 * Languages whose CLDR "narrow" duration units are Latin letters the language does not write:
 * Japanese narrow units read "31m" and "3h", so it takes the short form, which writes the kanji
 * units; {@link attachCjkUnits} then removes CLDR's spaces around them.
 */
const SHORT_DURATION_UNIT_LANGUAGES = new Set(['ja'])

/**
 * Whitespace between a digit and a Chinese or Japanese unit character, in either order. Japanese
 * and Chinese write a duration with no space between the number and its unit ("31分", "3時間5分",
 * "3小时5分钟"), but CLDR's Japanese short units put one in ("31 分"). Latin units never match, so
 * every other language's output passes through unchanged.
 */
const CJK_UNIT_SPACING = /(?<=\d)\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])|(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\s+(?=\d)/gu

/**
 * A formatted duration with the shown language's spacing rule applied: CJK units attach to their
 * number and to each other. Every duration this module returns goes through here, so the rule
 * lives in one place.
 */
function attachCjkUnits(duration: string): string {
  return duration.replace(CJK_UNIT_SPACING, '')
}

/**
 * How to write duration units for the shown `locale`. The units are words, so they follow the
 * wording catalog the locale reads (`localeCatalogs`), not its region: en-CA reads en-US and keeps
 * "31m" rather than CLDR's Canadian "31min", as fr-CA keeps fr-FR's units.
 */
function durationFormat(locale: string): { locale: string; unitDisplay: 'narrow' | 'short'; listStyle: 'narrow' | 'short' } {
  const wording: string = Object.hasOwn(localeCatalogs, locale) ? localeCatalogs[locale as Locale] : locale
  const language = wording.split('-')[0]?.toLowerCase() ?? ''
  const short = SHORT_DURATION_UNIT_LANGUAGES.has(language)
  return { locale: wording, unitDisplay: short ? 'short' : 'narrow', listStyle: short ? 'short' : 'narrow' }
}

/**
 * An elapsed time in whole seconds with the unit words of `locale` ("8m 20s" in en-US, "8 min 20 s"
 * in pt-BR), in minutes and seconds like the API's English label. Unlike the date and clock helpers
 * here it takes the shown language, not the browser's region: the units are words, and a German
 * workspace should not read English ones. For running clocks such as a slice's elapsed time;
 * estimates use {@link formatDurationSeconds}.
 */
export function formatElapsedSeconds(totalSeconds: number, locale: string): string {
  const whole = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(whole / 60)
  const seconds = whole % 60
  const format = durationFormat(locale)
  const unit = (value: number, name: 'minute' | 'second') =>
    new Intl.NumberFormat(format.locale, { style: 'unit', unit: name, unitDisplay: format.unitDisplay }).format(value)

  if (minutes <= 0) return attachCjkUnits(unit(seconds, 'second'))
  if (seconds === 0) return attachCjkUnits(unit(minutes, 'minute'))
  return attachCjkUnits(new Intl.ListFormat(format.locale, { type: 'unit', style: format.listStyle }).format([unit(minutes, 'minute'), unit(seconds, 'second')]))
}

/**
 * A duration in whole minutes with the unit words of `locale`, rolled up to the two most
 * significant units ("45m", "3h 5m", "2d 6h" in en-US; "3 h 5 min" in French). Like
 * {@link formatElapsedSeconds} it takes the shown language, because the units are words: for a
 * print's remaining time and for durations inserted into a sentence, such as "2d 6h ago".
 */
export function formatElapsedMinutes(totalMinutes: number, locale: string): string {
  const whole = Math.max(0, Math.round(totalMinutes))
  // No digit grouping, so a long gap reads "1234d" as the English helper has always written it.
  const format = durationFormat(locale)
  const unit = (value: number, name: 'day' | 'hour' | 'minute') =>
    attachCjkUnits(new Intl.NumberFormat(format.locale, { style: 'unit', unit: name, unitDisplay: format.unitDisplay, useGrouping: false }).format(value))
  const pair = (first: string, second: string) =>
    attachCjkUnits(new Intl.ListFormat(format.locale, { type: 'unit', style: format.listStyle }).format([first, second]))

  if (whole < 60) return unit(whole, 'minute')
  const hours = Math.floor(whole / 60)
  const remainderMinutes = whole % 60
  if (hours < 24) {
    return remainderMinutes === 0 ? unit(hours, 'hour') : pair(unit(hours, 'hour'), unit(remainderMinutes, 'minute'))
  }
  const days = Math.floor(hours / 24)
  const remainderHours = hours % 24
  return remainderHours === 0 ? unit(days, 'day') : pair(unit(days, 'day'), unit(remainderHours, 'hour'))
}

/**
 * A full observation timestamp (date with year, and time) in the viewer's own time zone and
 * region format, for records whose exact moment matters, such as printer fault observations.
 */
export function formatObservedDateTime(value: Date | string | number): string {
  const date = normalizeDate(value)
  return date ? monthDayYearTimeFormatter.format(date) : ''
}

/**
 * An estimated duration given in seconds, in the unit words of `locale`: seconds alone under a
 * minute ("45s" in en-US), otherwise rounded to whole minutes and rolled up as
 * {@link formatElapsedMinutes} does ("2m", "1d 6h"). For slicer estimates and finished job
 * durations, where seconds past the first minute are noise.
 */
export function formatDurationSeconds(totalSeconds: number, locale: string): string {
  if (totalSeconds < 60) {
    const format = durationFormat(locale)
    return attachCjkUnits(new Intl.NumberFormat(format.locale, { style: 'unit', unit: 'second', unitDisplay: format.unitDisplay, useGrouping: false }).format(Math.max(0, totalSeconds)))
  }
  return formatElapsedMinutes(totalSeconds / 60, locale)
}
